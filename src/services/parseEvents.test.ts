// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { parseEvents, newExpansionBudget } from './parseEvents'

const href = 'https://cal.example.com/events/feed.ics'

/** A UTC stamp in the form an ICS file carries. */
const stamp = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000)

function vevent(uid: string, dtstart: string, extra = ''): string {
  return `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:${dtstart}\r\nDTEND:${dtstart}\r\nSUMMARY:${uid}\r\n${extra}END:VEVENT`
}
const calendar = (...events: string[]) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('\r\n')}\r\nEND:VCALENDAR\r\n`

/** `count` identical recurring events, by default starting far enough back to be pathological. */
function feed(count: number, rrule: string, dtstart = '19000101T000000Z'): string {
  return calendar(
    ...Array.from({ length: count }, (_, i) => vevent(`e${i}`, dtstart, `RRULE:${rrule}\r\n`))
  )
}

// Expanding a recurrence is the only unbounded work this app does: a malformed
// or hostile RRULE walks the iterator until the tab dies. Every limit below is
// therefore load-bearing, and each test pins the actual figure rather than
// "some limit applies", because a cap that silently grows is no cap.
describe('the expansion budget', () => {
  // Regression: the step limit applied per event only, so a feed full of
  // FREQ=MINUTELY events starting in 1900 froze the tab for minutes.
  it('stops expanding once the shared step budget is spent', () => {
    const budget = newExpansionBudget()
    const started = performance.now()
    parseEvents(feed(50, 'FREQ=MINUTELY'), href, undefined, budget)

    expect(budget.steps).toBe(0)
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('shares the budget between calls', () => {
    const budget = { steps: 10, results: 100 }
    parseEvents(feed(1, 'FREQ=MINUTELY'), href, undefined, budget)

    expect(budget.steps).toBe(0)
    // One CalDAV fetch parses one object per call, so a budget that reset per
    // call would not bound the fetch at all.
    expect(parseEvents(feed(1, 'FREQ=DAILY', '20260101T090000Z'), href, undefined, budget)).toEqual(
      []
    )
  })

  it('caps the number of returned events', () => {
    const budget = { steps: 100_000, results: 3 }
    const events = parseEvents(
      feed(1, 'FREQ=DAILY;COUNT=10', '20260101T090000Z'),
      href,
      undefined,
      budget
    )

    expect(events).toHaveLength(3)
    expect(budget.results).toBe(0)
  })

  // The guard at the top of the loop, which nothing reached before: the three
  // tests above all use recurring events, where the guard inside the expansion
  // breaks first. For plain events this one is the entire cap, because the
  // non-recurring branch decrements the budget and pushes without ever
  // checking it.
  it('stops reading events at all once the result budget is spent', () => {
    const budget = { steps: 100_000, results: 3 }
    const twenty = calendar(
      ...Array.from({ length: 20 }, (_, i) => vevent(`e${i}`, `2026030${(i % 9) + 1}T090000Z`))
    )

    expect(parseEvents(twenty, href, undefined, budget)).toHaveLength(3)
    expect(budget.results).toBe(0)
  })

  it('returns at most 500 occurrences of any one series', () => {
    // Daily for a year back and two years forward is around 1,100 in range, so
    // the per-event cap is what stops it and not the window.
    const budget = { steps: 10_000_000, results: 20_000 }
    const events = parseEvents(
      calendar(vevent('daily', stamp(daysAgo(365)), 'RRULE:FREQ=DAILY\r\n')),
      href,
      undefined,
      budget
    )

    expect(events).toHaveLength(500)
    // Charged to the shared budget too, or one series would be capped while
    // still starving the rest of the calendar.
    expect(budget.results).toBe(19_500)
  })

  it('spends at most 50,000 steps on any one series, so the next one still runs', () => {
    // Two series that never reach the window - FREQ=HOURLY from 2000 - and an
    // ordinary weekly meeting after them.
    const budget = { steps: 10_000_000, results: 20_000 }
    const events = parseEvents(
      calendar(
        vevent('noise1', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n'),
        vevent('noise2', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n'),
        vevent('weekly', stamp(daysAgo(7)), 'RRULE:FREQ=WEEKLY\r\n')
      ),
      href,
      undefined,
      budget
    )

    // 50,000 each and nothing to show for it, which is the point of the
    // per-event cap: without it the first series alone walks forever.
    expect(10_000_000 - budget.steps).toBeGreaterThanOrEqual(100_000)
    expect(10_000_000 - budget.steps).toBeLessThan(101_000)
    // And the meeting survives - with the default 100,000 shared budget it does
    // not, which is #109 and is deliberately not asserted here.
    expect([...new Set(events.map((e) => e.title))]).toEqual(['weekly'])
  })
})

describe('what it refuses to turn into an event', () => {
  it('reads nothing out of text that is not iCal', () => {
    // Returned empty rather than thrown, so one bad object does not take the
    // whole load down: fetchEvents parses every object of a calendar in one
    // loop. Callers that need to tell "empty" from "not a calendar" check for
    // BEGIN:VCALENDAR themselves before calling.
    expect(parseEvents('not an ics file at all', href)).toEqual([])
    // The empty string is the one ical.js parses *successfully*, into `[]`, so
    // the catch used to be skipped and the component crashed on a body that was
    // not there (#110). It is the input the promise above actually missed.
    expect(parseEvents('', href)).toEqual([])
    expect(parseEvents('   ', href)).toEqual([])
  })

  it('skips a VEVENT it cannot read and keeps the rest of the file', () => {
    // Measured: a VEVENT with no DTSTART throws inside ICAL.Event, so the catch
    // in the loop is load-bearing - without it this file returns nothing at all
    // and the healthy event disappears with the broken one.
    const broken = 'BEGIN:VEVENT\r\nUID:broken\r\nSUMMARY:broken\r\nEND:VEVENT'
    const events = parseEvents(calendar(broken, vevent('good', '20260302T090000Z')), href)

    expect(events.map((e) => e.title)).toEqual(['good'])
  })

  it('skips an exception that has no series to belong to', () => {
    // A VEVENT carrying RECURRENCE-ID is one occurrence of a series, and the
    // series iterator already applies it. Rendering it here as well shows the
    // same occurrence twice.
    const orphan = vevent('orphan', '20260302T090000Z', 'RECURRENCE-ID:20260302T090000Z\r\n')

    expect(parseEvents(calendar(orphan), href)).toEqual([])
  })

  it('does not show an edited occurrence twice', () => {
    const master = vevent('series', '20260302T090000Z', 'RRULE:FREQ=WEEKLY;COUNT=3\r\n')
    const edited =
      'BEGIN:VEVENT\r\nUID:series\r\nRECURRENCE-ID:20260309T090000Z\r\n' +
      'DTSTART:20260309T110000Z\r\nDTEND:20260309T120000Z\r\nSUMMARY:moved\r\nEND:VEVENT'
    const events = parseEvents(calendar(master, edited), href)

    // Three occurrences, one of which is the edited one carrying its own
    // summary - not four, and not three plus a stray.
    expect(events).toHaveLength(3)
    expect(events.filter((e) => e.title === 'moved')).toHaveLength(1)
  })
})
