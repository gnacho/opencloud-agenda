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

export interface ExpansionBudget {
  steps: number // recurrence iterator steps left
  results: number // events/occurrences left to return
}

export function newExpansionBudget(): ExpansionBudget {
  return { steps: 100_000, results: 20_000 }
}

export function parseEvents(
  icsText: string,
  calendarHref: string,
  etag?: string,
  budget: ExpansionBudget = newExpansionBudget()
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
        const now = Date.now()
        const rangeStart = ICAL.Time.fromJSDate(
          new Date(now - EXPAND_YEARS * 365 * 24 * 3600 * 1000),
          true
        )
        const rangeEnd = ICAL.Time.fromJSDate(
          new Date(now + EXPAND_YEARS * 365 * 24 * 3600 * 1000),
          true
        )
        const rruleStr = vevent.getFirstProperty('rrule')?.getFirstValue()?.toString() ?? undefined
        const reminder = readReminder(vevent)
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
