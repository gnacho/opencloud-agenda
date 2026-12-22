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
// 5-10 µs, so the per-event cap alone still let a feed with many
// FREQ=MINUTELY events from 1900 freeze the tab for minutes. The budget is
// shared across everything parsed for one feed or one calendar fetch.
const MAX_STEPS_PER_EVENT = 50_000
const MAX_OCCURRENCES_PER_EVENT = 500

// Frequencies ordered from the coarsest to the finest, so a BY* part can be
// told apart from the FREQ it qualifies: a part is restricting only when it
// names a unit coarser than the frequency's own step.
const FREQ_RANK: Record<string, number> = {
  YEARLY: 0,
  MONTHLY: 1,
  WEEKLY: 2,
  DAILY: 3,
  HOURLY: 4,
  MINUTELY: 5,
  SECONDLY: 6
}

// For each part, the unit it names and how many values that unit can hold, with
// the universe rounded so the share it keeps is never overstated: a listed month
// is at least 28 days out of a 366-day year, hence 366/28 rather than 12.
const RESTRICTING_PARTS: Record<string, { rank: number; universe: number }> = {
  BYMONTH: { rank: 0, universe: 366 / 28 },
  BYWEEKNO: { rank: 0, universe: 53 },
  BYYEARDAY: { rank: 0, universe: 366 },
  BYMONTHDAY: { rank: 1, universe: 31 },
  BYDAY: { rank: 2, universe: 7 },
  BYHOUR: { rank: 3, universe: 24 },
  BYMINUTE: { rank: 4, universe: 60 },
  BYSECOND: { rank: 5, universe: 60 }
}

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
 * How much of a plain FREQ/INTERVAL walk a rule's BY* parts leave behind, as a
 * fraction that is never larger than the truth, and `null` when no honest
 * fraction can be given.
 *
 * The count above exists to refuse a series that cannot reach the window, so
 * everything here leans the same way it does: a figure that is too small makes
 * the series look nearer and gets it walked, which is only slow. A figure that
 * is too large would make a series that does arrive look unreachable and delete
 * it from the calendar, so no part is given a factor unless its floor is known.
 *
 * Restricting parts keep a share of the periods and are bounded by the smallest
 * share they can keep - a listed month is at least 28 days of a 366-day year.
 * Expanding parts, which is any BY* naming a unit larger than FREQ, only add
 * steps, so they count as 1. A part this table does not name answers `null` and
 * the series is walked exactly as before, which is why BYSETPOS - a filter that
 * can cut a period down to a single occurrence, with no floor worth trusting -
 * is deliberately absent.
 */
function thinningFactor(rule: { freq: string; parts?: Record<string, unknown[]> }): number | null {
  const parts = rule.parts ?? {}
  const names = Object.keys(parts)
  if (!names.length) return 1

  // How fine the frequency is, so that a part can be told from the FREQ it sits
  // under: BYDAY restricts an hourly rule and expands a weekly one.
  // Unreachable for the same reason the frequency table's own guard is, and
  // measured the same way: ical.js refuses the body outright for a FREQ outside
  // the seven - including a lower-case `daily` - so nothing else reaches here.
  // Kept as this function's precondition, since a rank of `undefined` would
  // compare false against every part and quietly treat them all as expanding.
  const rank = FREQ_RANK[rule.freq]
  if (rank === undefined) return null

  let factor = 1
  for (const name of names) {
    const values = parts[name]
    // The empty half is unreachable, measured: `BYMONTH=` throws out of ical.js
    // with 'Could not extract integer from ""' and `BYDAY=` with 'invalid BYDAY
    // value', so a part that exists has at least one value. It stays because a
    // zero-length list would make the share zero, and a share of zero bounds
    // every series at no steps at all - the one direction this function must
    // never take, since it would walk everything instead of refusing anything.
    if (!Array.isArray(values) || !values.length) return null
    const part = RESTRICTING_PARTS[name]
    if (!part) return null
    // Named a unit no finer than the frequency itself: it expands the period
    // instead of restricting it, and expansion only ever adds steps.
    if (rank <= part.rank) continue
    factor *= Math.min(1, values.length / part.universe)
  }
  return factor
}

/**
 * How many steps the iterator must take before it first reaches `from`, when
 * that can be counted instead of walked, and `null` when it cannot.
 *
 * Only a plain FREQ/INTERVAL rule can be counted: with no BY* parts it repeats
 * on a fixed period, so the answer is arithmetic. A BY* part adds or removes
 * occurrences within each period and a second RRULE is a second series, so
 * those are walked. An RDATE does not stop the count any more: the dates it
 * names are emitted before the walk is even considered (#124), so what is left
 * to decide here is only whether the rule itself can arrive.
 */
function stepsBefore(vevent: ICAL.Component, from: ICAL.Time): number | null {
  const rrules = vevent.getAllProperties('rrule')
  if (rrules.length !== 1) return null

  const rule: any = rrules[0].getFirstValue()
  if (!rule?.freq) return null
  const thinning = thinningFactor(rule)
  if (thinning === null) return null

  const seconds = LONGEST_STEP_SECONDS[rule.freq]
  // Unreachable, measured for #268: ical.js refuses the body outright for any
  // FREQ outside the seven the table lists - 'invalid frequency "FORTNIGHTLY"
  // expected: SECONDLY, MINUTELY, ...' - and our parse is inside a catch that
  // returns [], so a rule with a frequency this table lacks never gets here. A
  // rule with no FREQ at all is stopped by the check above. Kept because the
  // table is a local constant and the next frequency added to the RFC would
  // reach this before anyone remembered to extend it.
  if (!seconds) return null

  const dtstart = vevent.getFirstPropertyValue('dtstart')
  // Reachable until #268 and no longer: a `DTSTART;VALUE=DURATION:PT1H` does
  // parse, into an ICAL.Duration, and used to arrive here and be answered with
  // `null` - which meant walk, and walking it cost the whole step cap for
  // nothing. The caller now skips such a series before asking, so this is the
  // only guard of the three in this function that something really did take.
  if (!(dtstart instanceof ICAL.Time)) return null

  const gap = from.toUnixTime() - dtstart.toUnixTime()
  if (gap <= 0) return 0
  // The `|| 1` and the `Math.max` are both unreachable, measured rather than
  // argued (#268): ical.js answers `interval = 1` for a rule that states none
  // *and* for `INTERVAL=0`, so the value is always 1 or more. They stay as the
  // arithmetic's own precondition - dividing by zero here would make every
  // series look infinitely far away and silently vanish from the grid.
  return Math.floor((gap / (seconds * Math.max(1, rule.interval || 1))) * thinning)
}

/**
 * Whether the series goes on for ever, which is what makes skipping it a loss.
 * A rule with COUNT or UNTIL may well have ended before the window asked for,
 * and reporting those as missing would put a notice on calendars that are
 * complete - at which point the notice is worth nothing.
 */
function endsNever(vevent: ICAL.Component): boolean {
  const rule = vevent.getFirstPropertyValue('rrule') as { count?: number; until?: unknown } | null
  return rule !== null && !rule.count && !rule.until
}

export interface ExpansionBudget {
  steps: number // recurrence iterator steps left
  results: number // events/occurrences left to return
  // Set when a guard dropped occurrences that belong in the window. Read after
  // the parse, it is the only way to tell a day that is empty from a day that
  // was cut short: without it the view draws the part it managed and says
  // nothing (#118).
  truncated: boolean
  // VEVENTs dropped because reading them threw. Separate from `truncated`
  // because the cause is different and so is the honest wording: nothing was
  // too big to expand, an event on the server could not be read at all. Shares
  // the reason for existing, which is that both end as an event that is on the
  // server and not on the screen, and until #118 neither said so (#112).
  unreadable: number
}

/** The dates a caller wants occurrences for. `to` is inclusive of its instant. */
export interface ExpansionWindow {
  from: Date
  to: Date
  /**
   * The part of the window the user is actually looking at, when the caller
   * asked for more than that. A calendar is fetched for a month either side of
   * the days on screen so arrow navigation hits the cache, and the per-series
   * cap used to be spent from the oldest end of that: an hourly series starting
   * in the padding filled all 500 of its occurrences three weeks before the
   * month on screen and put nothing at all on it (#122). Named, the padding
   * before it is what gets given up when the cap runs out.
   */
  focus?: { from: Date; to: Date }
}

export function newExpansionBudget(): ExpansionBudget {
  return { steps: 100_000, results: 20_000, truncated: false, unreadable: 0 }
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

/**
 * The UID a VEVENT gives, or `null` when it gives none that can be used.
 *
 * A blank one counts as none, measured rather than assumed: `UID:` parses to
 * the empty string and `UID: ` to a single space, and the empty string was the
 * very key the bodies with no UID at all grouped under - so a feed mixing the
 * two forms leaked between them as well (#305).
 *
 * The value comes back untrimmed, because two bodies spelling their UID
 * differently are two UIDs: trimming here would attach an exception to a master
 * that does not claim it.
 */
function uidOf(vevent: ICAL.Component): string | null {
  // UID is TEXT (RFC 5545 3.8.4.7), but a parameter makes ical.js answer with
  // something else entirely: measured, `UID;VALUE=DATE:20250101` comes back as
  // an ICAL.Time, VALUE=INTEGER as a number and VALUE=BOOLEAN as a boolean.
  // Nonsense as a UID and yet coherent inside one file - a master and its
  // exception carry the same nonsense - so it is stringified rather than
  // refused, which is the only way the exception stays with the series that
  // claims it. Refusing it would take a series' exception away and report it as
  // unreadable. The `?? ''` then covers both an absent property, which ical.js
  // answers with null, and the blank forms below, in the one expression: a
  // separate check for each would have a half nothing can reach.
  const uid = String(vevent.getFirstPropertyValue('uid') ?? '')
  return uid.trim() ? uid : null
}

/**
 * The id given to a VEVENT that carries no usable UID, by its position in the
 * file. Two of them are then two events rather than one: the grid and the
 * search list key their rows by this id, and `${null}` is the string "null" for
 * every single one of them (#305).
 */
const idOfUnnamed = (index: number) => `no-uid-${index}`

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

  // The exceptions of this feed, grouped by the series each one belongs to.
  // Collected here once rather than left to ical.js, which answers
  // `new ICAL.Event(vevent)` by walking the whole parent component looking for
  // VEVENTs that carry a RECURRENCE-ID - once per master event, so a feed of n
  // events costs n² to parse. Measured for #289: 6,400 VEVENTs took 7.6 s,
  // sixteen times the input of 400 for ninety-eight times the time, and the
  // expansion budget of #109 never sees it (84,000 of its 100,000 steps were
  // still unspent when it finished) because the cost is in the constructor and
  // not in the iterator the budget counts.
  //
  // Grouping by UID is also what keeps an exception inside its own series.
  // ical.js indexes the exceptions it relates by the instant of their
  // RECURRENCE-ID alone, so an override handed to every master applied to
  // whichever series had an occurrence at that same instant: two daily series
  // at 09:00 in one file, with one exception moving the 7th of January of the
  // first to 18:00, gave BOTH series "MOVED A" at 18:00 carrying the other
  // one's LOCATION. The probe that first looked for this leak gave each series
  // a different hour and found nothing - the instants have to collide.
  const overrides = new Map<string, ICAL.Component[]>()
  for (const vevent of vevents) {
    if (!vevent.getFirstPropertyValue('recurrence-id')) continue
    const uid = uidOf(vevent)
    // An exception that names no series is not attached to anything: there is
    // nothing to attach it to, and the file order is no evidence of whose it
    // is. It used to land under the empty key and so was handed to every
    // UID-less master in the file, which with two of them demonstrably gave
    // both the exception of neither (#305). Counted rather than dropped in
    // silence, the same as any other body this parser cannot use.
    if (uid === null) {
      budget.unreadable++
      continue
    }
    const group = overrides.get(uid)
    if (group) group.push(vevent)
    else overrides.set(uid, [vevent])
  }

  for (const [index, vevent] of vevents.entries()) {
    if (budget.results <= 0) {
      budget.truncated = true
      break
    }
    try {
      // A VEVENT carrying RECURRENCE-ID is an exception of a series, not an
      // event of its own: the series iterator applies it, from the group handed
      // to it below. Rendering it here as well would show the same occurrence
      // twice, once with the master's fields.
      if (vevent.getFirstPropertyValue('recurrence-id')) continue
      // FREQ is required in a RECUR value (RFC 5545 §3.3.10), but ical.js takes
      // a rule without one and parses it into `freq: null` rather than refusing
      // it. `isRecurring()` then answers true, because the property is there,
      // and building the iterator throws a TypeError - which the catch below
      // swallows, so the whole event disappeared from the calendar instead of
      // just the repetition it never really had (#112). Dropping the rule is
      // the answer the write path has always given: safeRrule() discards a
      // FREQ-less rule too, so saving an edit already removed it.
      // Removing while iterating is safe here, measured rather than argued:
      // getAllProperties() builds a fresh array on every call, so this is not
      // the component's own list. A `.slice()` guarding against that was an
      // equivalent mutant - two FREQ-less rules on one VEVENT are both removed
      // with it and without it.
      for (const property of vevent.getAllProperties('rrule')) {
        if (!(property.getFirstValue() as any)?.freq) vevent.removeProperty(property)
      }
      // An empty list still counts as given. ical.js only falls back to walking
      // the parent when the `exceptions` option is absent, so handing it `[]`
      // is precisely what spares a series with no exceptions that search.
      const uid = uidOf(vevent)
      const id = uid ?? idOfUnnamed(index)
      const ev = new ICAL.Event(vevent, {
        // No key exists for a body with no UID, since an exception with no UID
        // is never grouped. This and the `continue` above are one guarantee
        // written twice, and no test can break either on its own - with the
        // grouping skipped the lookup finds nothing, and with the lookup
        // unguarded the map holds no key to find. Both stay because the type
        // demands them: removing either one is
        // `error TS2345: Argument of type 'string | null' is not assignable to
        // parameter of type 'string'`, measured on `pnpm type-check` for #305.
        exceptions: (uid === null ? undefined : overrides.get(uid)) ?? []
      })
      const color = safeColor(vevent.getFirstPropertyValue('color'))

      if (ev.isRecurring()) {
        // A series whose DTSTART is not a time at all cannot be expanded, and
        // walking it is pure cost: measured for #268, a
        // `DTSTART;VALUE=DURATION:PT1H` with an RRULE spent the whole 50,000
        // step cap and 5.1 seconds of it before returning nothing, which is the
        // #109 defect by another route - that work comes out of a budget shared
        // with every other calendar of the fetch. Not reported as truncated:
        // there are no occurrences to be missing, the body simply says nothing.
        if (!(vevent.getFirstPropertyValue('dtstart') instanceof ICAL.Time)) continue
        const rangeStart = ICAL.Time.fromJSDate(window.from, true)
        const rangeEnd = ICAL.Time.fromJSDate(window.to, true)
        // Without a focus the whole window is wanted equally, and nothing counts
        // as padding that could be given up.
        const focusStart = ICAL.Time.fromJSDate(window.focus?.from ?? window.from, true)
        // A series whose first occurrence inside the window is further away than
        // one event is allowed to walk produces nothing either way - the cap
        // stops it before it arrives. Counting those steps instead of taking
        // them is what keeps it from spending a budget that is shared with
        // every other event of the calendar: two FREQ=HOURLY events from 2000
        // used to spend all 100,000 shared steps and the ordinary weekly
        // meeting after them vanished from the view (#109).
        const rruleStr = vevent.getFirstProperty('rrule')?.getFirstValue()?.toString() ?? undefined
        const reminder = readReminder(vevent)

        /** One occurrence of this series, at the instant given. */
        const occurrenceAt = (time: ICAL.Time, end?: ICAL.Time): CalendarEvent => {
          const occurrence = ev.getOccurrenceDetails(time)
          // An edited occurrence keeps its own SUMMARY, DESCRIPTION and
          // LOCATION, so read them from the occurrence details rather than
          // from the series master.
          // The fallback is unreachable, measured for #268: ical.js fills
          // `item` with the series Event itself when the occurrence has no
          // override of its own, so it is never nullish. Kept because reading
          // the fields off `ev` is exactly what it would mean.
          const item = occurrence.item ?? ev
          return {
            uid: `${id}_${time.toUnixTime()}`,
            seriesUid: id,
            title: item.summary || '(no title)',
            start: occurrence.startDate.toJSDate(),
            end: (end ?? occurrence.endDate).toJSDate(),
            allDay: occurrence.startDate.isDate,
            description: item.description || undefined,
            location: item.location || undefined,
            color: safeColor(item.component.getFirstPropertyValue('color')) ?? color,
            rrule: rruleStr,
            calendarHref,
            etag,
            recurrenceId: time.toJSDate(),
            ...reminder,
            organizer: parseOrganizer(item.component),
            attendees: parseAttendees(item.component)
          }
        }

        // The dates written into the event by hand, taken straight off the
        // component instead of waiting for the walk to reach them. ical.js
        // merges RDATEs into the series iterator, so a rule the walk cannot
        // finish used to take them down with it: an hourly series from 1900
        // with an RDATE last week returned nothing at all (#124).
        const excluded = new Set(
          vevent
            .getAllProperties('exdate')
            .flatMap((prop) => prop.getValues() as ICAL.Time[])
            .map((time) => time.toUnixTime())
        )
        // What has been emitted for this series already, so the walk does not
        // draw an RDATE a second time. RFC 5545 makes the recurrence set the
        // union of the rule and the RDATEs, and a date in both appeared twice,
        // with the same UID, one on top of the other.
        const emitted = new Set<number>()
        // The occurrence the DTSTART itself defines, when the series is listed
        // as RDATEs with no rule at all. Measured for #264 on ical.js directly,
        // not on this walk: with RDATEs and no RRULE its iterator takes the
        // first RDATE as the start of the expansion, so the DTSTART's own date
        // never comes out of it and a date the user sees in another client was
        // simply absent here. With an RRULE present the iterator does emit it,
        // which is why this is conditional rather than unconditional. Seeded by
        // the same route as the RDATEs below, so an EXDATE still cancels it and
        // it still counts against the budget.
        const masterTime = vevent.getFirstProperty('dtstart')?.getFirstValue() as
          ICAL.Time | undefined
        if (masterTime && !vevent.getFirstProperty('rrule')) {
          const instant = masterTime.toUnixTime()
          const inWindow = masterTime.compare(rangeStart) >= 0 && masterTime.compare(rangeEnd) <= 0
          if (inWindow && !excluded.has(instant)) {
            // Unreachable, measured for #268: the loop over the VEVENTs breaks on an
            // empty result budget before an event is entered, and nothing inside the
            // event runs before this seed, so the budget is always positive here. Kept
            // as the same shape of check the listed dates below have.
            if (budget.results <= 0) {
              budget.truncated = true
            } else {
              budget.results--
              emitted.add(instant)
              results.push(occurrenceAt(masterTime))
            }
          }
        }
        for (const value of vevent
          .getAllProperties('rdate')
          .flatMap((prop) => prop.getValues() as (ICAL.Time | ICAL.Period)[])) {
          // VALUE=PERIOD names its own end; anything else takes the master's
          // duration, which is what getOccurrenceDetails works out.
          const period = value instanceof ICAL.Period ? value : null
          const time = period ? period.start : (value as ICAL.Time)
          if (time.compare(rangeStart) < 0 || time.compare(rangeEnd) > 0) continue
          const instant = time.toUnixTime()
          // An EXDATE cancels an RDATE, as it cancels anything else in the set.
          if (excluded.has(instant) || emitted.has(instant)) continue
          if (budget.results <= 0) {
            budget.truncated = true
            break
          }
          budget.results--
          emitted.add(instant)
          // Pushed out immediately rather than held back with the walked
          // occurrences: a date somebody typed is not the thing to give up when
          // a dense rule fills the cap, and it is bounded by the size of the
          // file rather than generated.
          results.push(occurrenceAt(time, period?.getEnd()))
        }

        const skipped = stepsBefore(vevent, rangeStart)
        if (skipped !== null && skipped > MAX_STEPS_PER_EVENT) {
          // Skipped or walked, this series shows nothing. It is a loss worth
          // reporting only when the rule never ends, because then it certainly
          // does have occurrences in the window that the walk would not reach.
          if (endsNever(vevent)) budget.truncated = true
          continue
        }

        const iterator = ev.iterator()
        let next: ICAL.Time | null
        let total = 0
        let pastWindow = false
        // This series' occurrences, held back rather than pushed straight out,
        // so that one of them can still be given up after the fact. `head` is
        // how many have been given up from the front, which is O(1) per drop
        // where splicing the shared array would be a copy each time.
        const mine: CalendarEvent[] = []
        let head = 0
        // Of those collected, how many fall in the padding before the focus.
        // The walk runs oldest first, so they are exactly the front of `mine`
        // and `head` never has to reach past them.
        let leading = 0
        while (total < MAX_STEPS_PER_EVENT && budget.steps > 0 && (next = iterator.next())) {
          total++
          budget.steps--
          if (next.compare(rangeEnd) > 0) {
            pastWindow = true
            break
          }
          if (next.compare(rangeStart) < 0) continue
          // Already emitted as an RDATE: the recurrence set is the union of the
          // two, not the concatenation (#124).
          if (emitted.has(next.toUnixTime())) continue
          if (budget.results <= 0) {
            budget.truncated = true
            break
          }
          // Kept, not collected: `head` of them have been given back. Counting
          // the collected ones instead reaches the same steady state - one
          // given up for each one taken - and is equivalent in outcome, so no
          // test separates the two. This is the one that says what the cap
          // means.
          if (mine.length - head >= MAX_OCCURRENCES_PER_EVENT) {
            // The cap is full. An occurrence sitting in the padding before the
            // days being looked at can be given up to make room for one that is
            // not padding (#122); with none left to give, this is as far as the
            // series goes. Either way something that belongs in the window is
            // missing - the padded month is cached as covered, so navigating
            // back to it will be short - and that is worth reporting even
            // though the visible days came out whole.
            budget.truncated = true
            if (head >= leading) break
            head++
            // Handed back with the occurrence it paid for. Spending it twice
            // would let one dense series eat a budget that is shared with every
            // other calendar of the fetch, which is the defect of #109.
            budget.results++
          }
          budget.results--
          if (next.compare(focusStart) < 0) leading++
          mine.push(occurrenceAt(next))
        }
        for (let i = head; i < mine.length; i++) results.push(mine[i])
        // Stopped at a cap rather than at the end of the window or the end of
        // the series. A walk that ends on its last allowed step may also have
        // been a series that happened to finish there, and the two cannot be
        // told apart from here: reporting is the right way to be wrong, since
        // the alternative leaves the user trusting a day that was cut short.
        if (!pastWindow && (total >= MAX_STEPS_PER_EVENT || budget.steps <= 0)) {
          budget.truncated = true
        }
      } else {
        const dtstart = ev.startDate
        const dtend = ev.endDate
        const allDay = dtstart.isDate
        budget.results--
        results.push({
          uid: id,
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
      // Malformed: skipped so one bad object cannot reject the whole fetch
      // (#110), and counted so the skip is not silent (#112). The catch cannot
      // tell which event it was - that is why it fired - so there is nothing
      // more honest to say than how many there were.
      //
      // Counting here does not put a notice on a healthy calendar: everything
      // this loop skips on purpose, an exception of a series or a series whose
      // DTSTART is not a time, leaves by `continue` and never reaches this.
      budget.unreadable++
    }
  }

  return results
}

// ---------- tasks (VTODO, RFC 5545 §3.6.2) ----------
