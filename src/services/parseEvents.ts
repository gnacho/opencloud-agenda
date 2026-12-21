// Reading events out of ICS, including expanding a recurrence into the
// occurrences a calendar view draws. Expansion is bounded, because a malformed
// or hostile RRULE can otherwise spin until the tab dies.

// Expansion window for recurring events (years back and forward from now)

import ICAL from 'ical.js'
import { parseAttendees, parseOrganizer } from './attendees'
import type { CalendarEvent } from './calendarTypes'
import { safeColor } from './icsEscape'
import { readReminder } from './reminder'

const EXPAND_YEARS = 2

// ---------- editing an existing object without losing foreign data ----------

// Everything a stored .ics file may carry that this app has no field for:
// VALARM (the alarms other clients rely on), ATTENDEE, ORGANIZER, STATUS,
// TRANSP, SEQUENCE, CREATED, LAST-MODIFIED, CATEGORIES, URL, GEO, EXDATE and
// any X-*. Rewriting the object from the model dropped all of it, so an edit
// made here silently removed reminders and invitations set on the phone.
// mergeIcs() patches only the properties the model owns and leaves the rest.

// Limits for recurrence expansion. One ical.js iterator step costs roughly
// 5–10 µs, so the per-event cap alone still let a feed with many
// FREQ=MINUTELY events from 1900 freeze the tab for minutes. The budget is
// shared across everything parsed for one feed or one calendar fetch.
const MAX_STEPS_PER_EVENT = 50_000
const MAX_OCCURRENCES_PER_EVENT = 500

// The longest a single step of each frequency can be, rounded up where the
// period is not fixed: a day across a DST change is 25 hours and a month can be
// 31 days. Rounding up keeps the count below a lower bound on the steps a walk
// would really take, so the shortcut can only ever skip a series that truly
// cannot arrive.
const LONGEST_STEP_SECONDS: Record<string, number> = {
  SECONDLY: 1,
  MINUTELY: 60,
  HOURLY: 3600,
  DAILY: 25 * 3600,
  WEEKLY: 7 * 25 * 3600,
  MONTHLY: 31 * 24 * 3600,
  YEARLY: 366 * 24 * 3600
}

/**
 * How many steps the iterator must take before it first reaches `from`, when
 * that can be counted instead of walked, and `null` when it cannot.
 *
 * Only a plain FREQ/INTERVAL rule can be counted: with no BY* parts it repeats
 * on a fixed period, so the answer is arithmetic. A BY* part adds or removes
 * occurrences within each period, and a second RRULE puts dates in the series
 * that have nothing to do with this rule, so those are walked.
 *
 * RDATEs are deliberately NOT disqualifying here. They are not produced by the
 * rule, so they do not change how far the rule is from the window: the count
 * answers about the rule alone, and the caller deals with the dates listed by
 * hand separately (#112).
 */
function stepsBefore(vevent: ICAL.Component, from: ICAL.Time): number | null {
  const rrules = vevent.getAllProperties('rrule')
  if (rrules.length !== 1) return null

  const rule: any = rrules[0].getFirstValue()
  if (!rule?.freq || (rule.parts && Object.keys(rule.parts).length > 0)) return null

  const seconds = LONGEST_STEP_SECONDS[rule.freq]
  if (!seconds) return null

  const dtstart = vevent.getFirstPropertyValue('dtstart')
  if (!(dtstart instanceof ICAL.Time)) return null

  const gap = from.toUnixTime() - dtstart.toUnixTime()
  if (gap <= 0) return 0
  return Math.floor(gap / (seconds * Math.max(1, rule.interval || 1)))
}

/**
 * The dates an RDATE puts inside the window, in order, minus the ones an EXDATE
 * takes back out.
 *
 * Used when the rule of the series cannot reach the window (#112): the iterator
 * merges rule dates and RDATEs in time order, so it would spend every step it
 * is allowed on the rule and never arrive at a date listed by hand. Reading
 * them straight off the component skips the walk entirely.
 *
 * The EXDATE filter has to be done here, since ical.js only applies it from
 * inside the iterator that is being bypassed. Without it, deleting one
 * hand-listed occurrence would bring it back.
 */
function windowRdates(vevent: ICAL.Component, from: ICAL.Time, to: ICAL.Time): ICAL.Time[] {
  const times = (name: 'rdate' | 'exdate'): ICAL.Time[] => {
    const out: ICAL.Time[] = []
    for (const property of vevent.getAllProperties(name)) {
      for (const value of property.getValues()) {
        // An RDATE may carry a PERIOD (start plus duration or end); the
        // occurrence starts at its start. EXDATE is DATE-TIME or DATE only.
        const time = value instanceof ICAL.Time ? value : ((value as any)?.start ?? null)
        if (time instanceof ICAL.Time) out.push(time)
      }
    }
    return out
  }

  const excluded = new Set(times('exdate').map((t) => t.toUnixTime()))
  const seen = new Set<number>()
  return times('rdate')
    .filter((time) => {
      if (time.compare(from) < 0 || time.compare(to) > 0) return false
      const key = time.toUnixTime()
      // A date listed twice is still one occurrence.
      if (excluded.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.compare(b))
}

export interface ExpansionBudget {
  steps: number // recurrence iterator steps left
  results: number // events/occurrences left to return
}

/** The dates a caller wants occurrences for. `to` is inclusive of its instant. */
export interface ExpansionWindow {
  from: Date
  to: Date
}

export function newExpansionBudget(): ExpansionBudget {
  return { steps: 100_000, results: 20_000 }
}

/**
 * The window to expand recurrences into when the caller does not name one:
 * two years either side of today. Used by the paths that have no range to ask
 * for - the search, which is looking for an event at an unknown date, and a
 * subscription, which is parsed once rather than per navigation.
 */
export function defaultExpansionWindow(): ExpansionWindow {
  const now = Date.now()
  const span = EXPAND_YEARS * 365 * 24 * 3600 * 1000
  return { from: new Date(now - span), to: new Date(now + span) }
}

export function parseEvents(
  icsText: string,
  calendarHref: string,
  etag?: string,
  budget: ExpansionBudget = newExpansionBudget(),
  // The dates the occurrences are wanted for. This matters because
  // MAX_OCCURRENCES_PER_EVENT is spent from the oldest end forward: expanding a
  // wider window than the caller asked for does not return extra events, it
  // returns the WRONG ones. A daily series older than about 500 days filled the
  // cap before reaching today and was not drawn at all (#115).
  window: ExpansionWindow = defaultExpansionWindow()
): CalendarEvent[] {
  // The construction belongs inside the try, not after it: an empty string
  // parses successfully into `[]`, so the catch never runs and the component
  // has no jCal body to read - a TypeError out of a function whose catch
  // promises `[]` (#110). One throw here rejects a whole calendar fetch, since
  // fetchEvents parses every object of the collection in one loop.
  let vevents: ICAL.Component[]
  try {
    vevents = new ICAL.Component(ICAL.parse(icsText)).getAllSubcomponents('vevent')
  } catch {
    return []
  }
  const results: CalendarEvent[] = []

  for (const vevent of vevents) {
    if (budget.results <= 0) break
    try {
      // A VEVENT carrying RECURRENCE-ID is an exception of a series, not an
      // event of its own: the series iterator applies it (ical.js relates the
      // exceptions of a component automatically). Rendering it here as well
      // would show the same occurrence twice, once with the master's fields.
      if (vevent.getFirstPropertyValue('recurrence-id')) continue
      const ev = new ICAL.Event(vevent)
      const color = safeColor(vevent.getFirstPropertyValue('color'))

      if (ev.isRecurring()) {
        const rangeStart = ICAL.Time.fromJSDate(window.from, true)
        const rangeEnd = ICAL.Time.fromJSDate(window.to, true)
        // A series whose first occurrence inside the window is further away than
        // one event is allowed to walk produces nothing either way - the cap
        // stops it before it arrives. Counting those steps instead of taking
        // them is what keeps it from spending a budget that is shared with
        // every other event of the calendar: two FREQ=HOURLY events from 2000
        // used to spend all 100,000 shared steps and the ordinary weekly
        // meeting after them vanished from the view (#109).
        const skipped = stepsBefore(vevent, rangeStart)
        const ruleCannotArrive = skipped !== null && skipped > MAX_STEPS_PER_EVENT

        const rruleStr = vevent.getFirstProperty('rrule')?.getFirstValue()?.toString() ?? undefined
        const reminder = readReminder(vevent)

        const pushOccurrence = (next: ICAL.Time) => {
          const occurrence = ev.getOccurrenceDetails(next)
          const allDay = occurrence.startDate.isDate
          // An edited occurrence keeps its own SUMMARY, DESCRIPTION and
          // LOCATION, so read them from the occurrence details rather than
          // from the series master.
          const item = occurrence.item ?? ev
          results.push({
            uid: `${ev.uid}_${next.toUnixTime()}`,
            seriesUid: ev.uid,
            title: item.summary || '(no title)',
            start: occurrence.startDate.toJSDate(),
            end: occurrence.endDate.toJSDate(),
            allDay,
            description: item.description || undefined,
            location: item.location || undefined,
            color: safeColor(item.component.getFirstPropertyValue('color')) ?? color,
            rrule: rruleStr,
            calendarHref,
            etag,
            recurrenceId: next.toJSDate(),
            ...reminder,
            organizer: parseOrganizer(item.component),
            attendees: parseAttendees(item.component)
          })
        }

        // A rule that cannot reach the window is not the whole series: an RDATE
        // puts dates in it that the rule never produces, and the walk spent its
        // steps on the rule without ever reaching them, so an extra session
        // someone added by hand disappeared (#112, hole 3). Those dates are
        // read directly, which also stops a hopeless rule from draining the
        // shared budget on the way.
        if (ruleCannotArrive) {
          for (const next of windowRdates(vevent, rangeStart, rangeEnd)) {
            if (budget.results <= 0) break
            budget.results--
            pushOccurrence(next)
          }
          continue
        }

        const iterator = ev.iterator()
        let next: ICAL.Time | null
        let inRange = 0
        let total = 0
        while (total < MAX_STEPS_PER_EVENT && budget.steps > 0 && (next = iterator.next())) {
          total++
          budget.steps--
          if (next.compare(rangeEnd) > 0) break
          if (next.compare(rangeStart) < 0) continue
          if (inRange++ >= MAX_OCCURRENCES_PER_EVENT || budget.results <= 0) break
          budget.results--
          pushOccurrence(next)
        }
      } else {
        const dtstart = ev.startDate
        const dtend = ev.endDate
        const allDay = dtstart.isDate
        budget.results--
        results.push({
          uid: ev.uid,
          title: ev.summary || '(no title)',
          start: dtstart.toJSDate(),
          end: dtend.toJSDate(),
          allDay,
          description: ev.description || undefined,
          location: ev.location || undefined,
          color,
          rrule: vevent.getFirstProperty('rrule')?.getFirstValue()?.toString(),
          calendarHref,
          etag,
          ...readReminder(vevent),
          organizer: parseOrganizer(vevent),
          attendees: parseAttendees(vevent)
        })
      }
    } catch {
      // skip malformed events
    }
  }

  return results
}

// ---------- tasks (VTODO, RFC 5545 §3.6.2) ----------
