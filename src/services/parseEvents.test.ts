// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import ICAL from 'ical.js'
import {
  parseEvents,
  newExpansionBudget,
  defaultExpansionWindow,
  type ExpansionWindow
} from './parseEvents'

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

// A rule dense enough to be hopeless and one the arithmetic refuses to bound,
// so the tests that have to make a walk actually happen use this. BYSETPOS is
// what keeps it unbounded: it can cut a period down to a single occurrence, so
// there is no floor on what the rule emits and no honest figure to compare
// against the cap (#112). A plain FREQ=MINUTELY, and since #112 a BY* rule with
// a floor, are both refused without walking at all.
const UNWALKABLE = 'FREQ=MINUTELY;BYDAY=MO;BYSETPOS=1'

/** Hopeless in the same way, but with parts the arithmetic can bound from
 *  below, so it is refused before the iterator is touched. */
const UNREACHABLE = 'FREQ=MINUTELY;BYMONTH=1'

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
    parseEvents(feed(50, UNWALKABLE), href, undefined, budget)

    // This is the guarantee: the shared budget is spent and the work stops.
    // It does not depend on the machine.
    expect(budget.steps).toBe(0)
    // What actually keeps the cap from growing in silence is the figure itself,
    // asserted below, not a stopwatch. The clock is left as a coarse net
    // against a freeze of the #109 kind - a tab stuck for minutes - and nothing
    // finer, because it cannot be: measured (#278), spending the whole budget
    // costs 1.0 s of CPU plain and 2.6 to 5.0 s under v8 coverage
    // instrumentation, while a budget ten times larger takes 11.3 s. There is
    // no threshold between those two that a loaded machine will not cross.
    //
    // The bound used to be 5000 ms, which is also vitest's default per-test
    // timeout, so this sat at 1.9x of headroom against *two* limits at once and
    // went red about one run in five under coverage. Raising the assertion
    // alone would have changed nothing - the runner killed the test at 5 s
    // before any assertion ran - hence the explicit timeout as well.
    expect(performance.now() - started).toBeLessThan(30_000)
  }, 60_000)

  it('pins the figures the budget starts with', () => {
    // Issue #278: the header above says every limit is pinned because a cap
    // that silently grows is no cap, and the per-event one is - but the shared
    // figures were asserted nowhere. Tests read them back from
    // `newExpansionBudget()`, so raising them ten-fold changed nothing except
    // how long the suite took, which is the one signal a busy machine eats.
    //
    // Measured, 100,000 steps is about a second of CPU in the worst case. That
    // is the trade: large enough that an ordinary year of a weekly series
    // expands, small enough that a hostile feed cannot hold the tab.
    expect(newExpansionBudget()).toEqual({
      steps: 100_000,
      results: 20_000,
      truncated: false,
      unreadable: 0
    })
  })

  it('shares the budget between calls', () => {
    const budget = { steps: 10, results: 100, truncated: false, unreadable: 0 }
    parseEvents(feed(1, UNWALKABLE), href, undefined, budget)

    expect(budget.steps).toBe(0)
    // One CalDAV fetch parses one object per call, so a budget that reset per
    // call would not bound the fetch at all.
    expect(parseEvents(feed(1, 'FREQ=DAILY', '20260101T090000Z'), href, undefined, budget)).toEqual(
      []
    )
  })

  it('caps the number of returned events', () => {
    const budget = { steps: 100_000, results: 3, truncated: false, unreadable: 0 }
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
    const budget = { steps: 100_000, results: 3, truncated: false, unreadable: 0 }
    const twenty = calendar(
      ...Array.from({ length: 20 }, (_, i) => vevent(`e${i}`, `2026030${(i % 9) + 1}T090000Z`))
    )

    expect(parseEvents(twenty, href, undefined, budget)).toHaveLength(3)
    expect(budget.results).toBe(0)
  })

  it('returns at most 500 occurrences of any one series', () => {
    // Daily for a year back and two years forward is around 1,100 in range, so
    // the per-event cap is what stops it and not the window.
    const budget = { steps: 10_000_000, results: 20_000, truncated: false, unreadable: 0 }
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

  /**
   * #112: two series the shortcut could not count emptied the shared budget
   * between them, and every recurring event parsed after them vanished. The
   * arithmetic now bounds a BY* rule from below, so a rule that provably cannot
   * reach the window is refused without a step being spent on it.
   */
  it('does not let unreachable BY* series starve the rest of the calendar', () => {
    const budget = newExpansionBudget()
    const weekly = vevent('weekly', stamp(daysAgo(30)), 'RRULE:FREQ=WEEKLY\r\n')
    const events = parseEvents(
      calendar(
        vevent('h0', '19000101T000000Z', `RRULE:${UNREACHABLE}\r\n`),
        vevent('h1', '19000101T000000Z', `RRULE:${UNREACHABLE}\r\n`),
        weekly
      ),
      href,
      undefined,
      budget
    )

    expect(events.some((e) => e.uid.startsWith('weekly'))).toBe(true)
    // And the two that could not arrive are still reported as a loss, since
    // they never end: the notice is what tells the day apart from an empty one.
    expect(budget.truncated).toBe(true)
  })

  it('refuses an unreachable BY* series without spending a step', () => {
    const budget = newExpansionBudget()
    parseEvents(feed(1, UNREACHABLE), href, undefined, budget)

    // Was 50,000 - the whole per-event cap, walked to find nothing.
    expect(newExpansionBudget().steps - budget.steps).toBe(0)
  })

  /**
   * The bound only ever refuses, so the risk it carries is refusing a series
   * that does arrive - which would delete events from the calendar rather than
   * slow it down. These are real rules, with the steps each needs to reach the
   * window measured on ical.js itself: every one of them must still be
   * expanded. The hourly-on-Mondays rule is the close one at 33,769 steps.
   */
  it.each([
    ['clocks change', '19901028T030000Z', 'FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU'],
    ['last Friday of the month', '19900126T090000Z', 'FREQ=MONTHLY;BYDAY=-1FR'],
    ['first of the month', '19900101T090000Z', 'FREQ=MONTHLY;BYMONTHDAY=1'],
    ['every day in January', '19900101T090000Z', 'FREQ=DAILY;BYMONTH=1'],
    ['weekdays since 1970', '19700105T090000Z', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    ['hourly on Mondays', '20000103T000000Z', 'FREQ=HOURLY;BYDAY=MO'],
    ['every Monday', '20000103T090000Z', 'FREQ=WEEKLY;BYDAY=MO'],
    ['the 100th day of the year', '20000410T090000Z', 'FREQ=YEARLY;BYYEARDAY=100'],
    ['two hours a day', '20000103T090000Z', 'FREQ=MINUTELY;BYHOUR=9,10;BYMINUTE=0']
  ])('still expands a BY* rule that does reach the window (%s)', (_name, dtstart, rrule) => {
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(vevent('u', dtstart, `RRULE:${rrule}\r\n`)),
      href,
      undefined,
      budget
    )

    expect(events.length).toBeGreaterThan(0)
  })

  it('draws nothing for BYWEEKNO, which ical.js does not expand', () => {
    // Not caused by the bound and not cured by it: measured on the raw ical.js
    // iterator, a FREQ=YEARLY;BYWEEKNO=20 rule yields no occurrence at all. The
    // bound leaves such a rule alone - BYWEEKNO names a unit no finer than
    // YEARLY, so it counts as expanding - and the emptiness comes from the
    // library. Pinned so that the day ical.js implements it, this test is what
    // says so.
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(vevent('u', '20000103T090000Z', 'RRULE:FREQ=YEARLY;BYWEEKNO=20\r\n')),
      href,
      undefined,
      budget
    )

    expect(events).toEqual([])
  })

  /**
   * The three margins of the bound, each measured rather than argued, and each
   * written because a mutant that got the margin wrong survived the tests
   * above. Dates are relative to the current year so the figures do not drift
   * out from under the assertions as time passes.
   */
  describe('the margins of the BY* bound', () => {
    /** 1 February, `years` ago. February is the point: it is the short month. */
    const febYearsAgo = (years: number) => `${new Date().getUTCFullYear() - years}0201T000000Z`
    const janYearsAgo = (years: number) => `${new Date().getUTCFullYear() - years}0101T090000Z`

    it('bounds a listed month by its shortest length, not by a twelfth', () => {
      // An hourly rule confined to February, old enough to sit in the gap
      // between the two figures: a twelfth of the periods would bound it at
      // ~51,100 and refuse it, while 28 days of 366 bounds it at ~46,900 and
      // walks it. Measured, the walk arrives - 500 occurrences for 47,301 steps
      // - so the coarser figure would have deleted a series that is there.
      const budget = newExpansionBudget()
      const events = parseEvents(
        calendar(vevent('u', febYearsAgo(70), 'RRULE:FREQ=HOURLY;BYMONTH=2\r\n')),
        href,
        undefined,
        budget
      )

      expect(events.length).toBeGreaterThan(0)
    })

    it('treats a part as expanding when it names the frequency own unit', () => {
      // BYHOUR under DAILY adds occurrences inside each day, so it cannot thin
      // the walk and counts as 1. Read the other way round - as one hour in
      // twenty-four - this rule bounds at ~2,100 instead of ~51,500 and gets
      // walked for nothing: measured, it needs 53,676 steps and never arrives.
      const budget = newExpansionBudget()
      parseEvents(
        calendar(vevent('u', janYearsAgo(146), 'RRULE:FREQ=DAILY;BYHOUR=9\r\n')),
        href,
        undefined,
        budget
      )

      expect(newExpansionBudget().steps - budget.steps).toBe(0)
    })

    it('never lets a part count for more than the whole', () => {
      // BYMONTHDAY holds 62 values for 31 slots, because a day can be counted
      // from either end. Without the cap at 1 the share comes out as two
      // periods for every one, which doubles the bound and refuses this series
      // at ~64,500 - and measured, it arrives in 33,365 steps.
      const everyDayFromBothEnds = Array.from({ length: 31 }, (_, i) => i + 1)
        .concat(Array.from({ length: 31 }, (_, i) => -(i + 1)))
        .join(',')
      const budget = newExpansionBudget()
      const events = parseEvents(
        calendar(
          vevent('u', janYearsAgo(91), `RRULE:FREQ=DAILY;BYMONTHDAY=${everyDayFromBothEnds}\r\n`)
        ),
        href,
        undefined,
        budget
      )

      expect(events.length).toBeGreaterThan(0)
    })
  })

  it('spends at most 50,000 steps on any one series', () => {
    const budget = { steps: 10_000_000, results: 20_000, truncated: false, unreadable: 0 }
    const events = parseEvents(feed(1, UNWALKABLE), href, undefined, budget)

    // 50,000 and nothing to show for it, which is the point of the per-event
    // cap: without it this series alone walks for the rest of the budget.
    expect(10_000_000 - budget.steps).toBe(50_000)
    expect(events).toEqual([])
  })
})

// A series whose first occurrence inside the window is further away than one
// event is allowed to walk returns nothing either way: the per-event cap stops
// it before it arrives. Counting those steps instead of taking them is what
// stops it spending a budget shared with every other event of the calendar.
// The occurrence cap is spent from the oldest end of the window forward, which
// makes the window more than a filter: ask for the wrong dates and the cap goes
// on occurrences nobody can see. Expansion used to run two years back from today
// whatever the caller wanted, so a daily series older than about 500 days filled
// its 500 before reaching the present and was drawn nowhere at all (#115).
describe('the window the caller asks for', () => {
  // Every date here hangs off one whole-second instant rather than off
  // `Date.now()` read again in each helper. An ICS stamp carries no
  // milliseconds, so a DTSTART derived from a fractional instant lands just
  // before the window that a later call derives from the same offset, and the
  // first occurrence falls outside by microseconds - measured, as a day
  // missing from the count.
  const base = Math.floor(Date.now() / 1000) * 1000
  const at = (daysAgo: number) => new Date(base - daysAgo * 86_400_000)
  const inDays = (t: number) => Math.round((base - t) / 86_400_000)

  /** Old enough to fill the 500-occurrence cap, which is what exposes this. */
  const standup = calendar(vevent('standup', stamp(at(800)), 'RRULE:FREQ=DAILY\r\n'))

  /** How many occurrences came back and where the outermost two sit. */
  function spanOf(ics: string, window?: ExpansionWindow) {
    const events = parseEvents(ics, href, undefined, newExpansionBudget(), window)
    const starts = events.map((e) => e.start.getTime()).sort((a, b) => a - b)
    return {
      count: events.length,
      firstDaysAgo: inDays(starts[0]),
      lastDaysAgo: inDays(starts[starts.length - 1])
    }
  }

  it('spends the occurrence cap on the dates it was asked for', () => {
    // A fortnight either side of today: 31 days and all 31 drawn. The same
    // series answered the same question with 500 occurrences, the newest of
    // them 231 days old, and the calendar drew none of them.
    expect(spanOf(standup, { from: at(15), to: at(-15) })).toEqual({
      count: 31,
      firstDaysAgo: 15,
      lastDaysAgo: -15
    })
  })

  it('includes both ends of the window', () => {
    const events = parseEvents(
      calendar(vevent('edge', stamp(at(10)), 'RRULE:FREQ=DAILY;COUNT=3\r\n')),
      href,
      undefined,
      newExpansionBudget(),
      { from: at(10), to: at(8) }
    )

    // All three: the one starting exactly at `from` and the one at `to`, since
    // dropping either end would hide the first or the last day of a month view.
    expect(events.map((e) => inDays(e.start.getTime()))).toEqual([10, 9, 8])
  })

  it('answers for a window that is entirely in the past', () => {
    // Navigating back a year is an ordinary thing to do, and the answer has to
    // be the occurrences of that month rather than the ones nearest today.
    expect(spanOf(standup, { from: at(400), to: at(380) })).toEqual({
      count: 21,
      firstDaysAgo: 400,
      lastDaysAgo: 380
    })
  })

  it('falls back to two years either side when no window is named', () => {
    const window = defaultExpansionWindow()

    expect(Math.round((base - window.from.getTime()) / 86_400_000)).toBe(730)
    expect(Math.round((window.to.getTime() - base) / 86_400_000)).toBe(730)

    // Which is what the search and a subscription get: neither has a range to
    // ask for. There the cap still truncates a dense series from the oldest
    // end, leaving a daily standup last drawn about eight months ago, and that
    // is recorded on #112 rather than papered over with a window they do not
    // have. The exact day depends on where in the day the clock is, since the
    // default window starts from the real `now` and not from `base`.
    const span = spanOf(standup)
    expect(span.count).toBe(500)
    expect(span.lastDaysAgo).toBeGreaterThanOrEqual(230)
    expect(span.lastDaysAgo).toBeLessThanOrEqual(231)
  })
})

describe('a series that cannot reach the window', () => {
  /** Steps charged to a generous budget, which is how a walk is observed. */
  function cost(ics: string) {
    const budget = { steps: 10_000_000, results: 20_000, truncated: false, unreadable: 0 }
    const events = parseEvents(ics, href, undefined, budget)
    return { spent: 10_000_000 - budget.steps, events }
  }

  it('does not take the budget of the events after it', () => {
    // #109, with the default budget and not a generous one: two FREQ=HOURLY
    // series from 2000 spent all 100,000 shared steps between them, and the
    // ordinary weekly meeting after them disappeared from the calendar.
    const budget = newExpansionBudget()
    const started = performance.now()
    const events = parseEvents(
      calendar(
        vevent('noise1', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n'),
        vevent('noise2', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n'),
        vevent('standup', stamp(daysAgo(7)), 'RRULE:FREQ=WEEKLY\r\n'),
        vevent('plain', stamp(daysAgo(3)))
      ),
      href,
      undefined,
      budget
    )

    expect([...new Set(events.map((e) => e.title))].sort()).toEqual(['plain', 'standup'])
    // The two hopeless series cost nothing at all now, where they used to cost
    // everything: 531 ms and the whole budget, measured.
    expect(budget.steps).toBeGreaterThan(99_000)
    expect(performance.now() - started).toBeLessThan(200)
  })

  it('counts the steps instead of walking them', () => {
    expect(cost(calendar(vevent('h', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n')))).toEqual({
      spent: 0,
      events: []
    })
  })

  it('reads INTERVAL, so a sparse series is not mistaken for a dense one', () => {
    // Hourly every 24 hours is one a day: around 9,500 steps to reach the
    // window, well inside the cap, and the series does arrive. Ignoring
    // INTERVAL makes that 227,000 and deletes the event from the calendar.
    const out = cost(calendar(vevent('d', '20000101T000000Z', 'RRULE:FREQ=HOURLY;INTERVAL=24\r\n')))

    expect(out.events).toHaveLength(500)
    expect(out.spent).toBeGreaterThan(9000)
  })

  it('walks a series whose second rule the arithmetic cannot see', () => {
    // A second RRULE is a second series, and the shortcut can only count one,
    // so it stands down and the walk happens - at the full cost of the cap.
    const extra = 'RRULE:FREQ=HOURLY\r\nRRULE:FREQ=WEEKLY\r\n'

    expect(cost(calendar(vevent('mixed', '20000101T000000Z', extra))).spent).toBe(50_000)
  })

  it('no longer stands down for a date listed by hand', () => {
    // It used to: an RDATE put a date in the series the arithmetic could not
    // see, so the shortcut refused and the walk went ahead - spending the whole
    // 50,000 on the rule and never reaching the RDATE anyway. Since #124 the
    // listed dates are emitted before the walk is considered at all, so the
    // only question left here is whether the rule can arrive, and it cannot.
    const out = cost(
      calendar(
        vevent('mixed', '20000101T000000Z', `RRULE:FREQ=HOURLY\r\nRDATE:${stamp(daysAgo(2))}\r\n`)
      )
    )

    expect(out.spent).toBe(0)
    expect(out.events).toHaveLength(1)
  })
})

// Every guard in here drops occurrences without a word, so the view drew the
// part it managed and a day with events in it looked exactly like an empty one.
// `budget.truncated` is the trace they now leave (#118). What makes it worth
// anything is that it stays false on a calendar that is complete: a notice that
// appears on healthy calendars teaches the user to ignore it.
// A calendar is fetched a month wider on each side than the days on screen, so
// that arrow navigation finds the next month already in hand. The occurrence cap
// used to be spent from the oldest end of that: a series of more than about four
// events a day filled all 500 inside the padding and put none at all on the days
// being looked at (#122). Naming the focus is what lets the padding be given up.
describe('the interval of a rule, which decides whether it is walked', () => {
  // Issue #268: the shortcut counts how many steps a series needs to reach the
  // window - `gap / (seconds * interval)` - and had only ever been measured
  // with an interval of 1. Dividing by the wrong figure either walks a series
  // that did not need it or, worse, declares one unreachable when it has
  // occurrences the user is looking at.
  const view = {
    from: new Date(Date.now() - 15 * 86_400_000),
    to: new Date(Date.now() + 15 * 86_400_000)
  }

  it('reaches a series only an interval makes reachable', () => {
    // Every four hours since 3000 days ago: 72,000 hours of gap, which is
    // 18,000 steps at this interval and above the 50,000 cap without it. The
    // figures are chosen so the two answers fall on opposite sides of the cap:
    // counted properly the series is walked and drawn, counted as if the
    // interval were 1 it is skipped and reported as truncated.
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(vevent('every4h', stamp(daysAgo(3000)), 'RRULE:FREQ=HOURLY;INTERVAL=4\r\n')),
      href,
      undefined,
      budget,
      view
    )

    expect(events.length).toBeGreaterThan(0)
    expect(budget.truncated).toBe(false)
    // Four hours apart, as asked, rather than every hour.
    const when = events.map((e) => e.start.getTime()).sort((a, b) => a - b)
    expect(when[1] - when[0]).toBe(4 * 3_600_000)
  })

  it('still skips the same series when the interval does not save it', () => {
    // The control on the other side of the cap: hourly from the same start is
    // 72,000 steps however it is counted, so it is skipped and said to be.
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(vevent('hourly', stamp(daysAgo(3000)), 'RRULE:FREQ=HOURLY\r\n')),
      href,
      undefined,
      budget,
      view
    )

    expect(events).toEqual([])
    expect(budget.truncated).toBe(true)
    expect(budget.steps).toBe(newExpansionBudget().steps)
  })
})

describe('which part of the window the cap is spent on', () => {
  // The grid a December month view reports, and the range actually fetched for
  // it: a month either side.
  const grid = { from: new Date(Date.UTC(2026, 11, 28)), to: new Date(Date.UTC(2027, 1, 8)) }
  const padded = { from: new Date(Date.UTC(2026, 10, 1)), to: new Date(Date.UTC(2027, 2, 1)) }
  const focused: ExpansionWindow = { ...padded, focus: grid }

  /** A series of `rrule` beginning at the oldest edge of what is fetched. */
  const dense = (rrule: string) =>
    calendar(vevent('busy', stamp(padded.from), `RRULE:${rrule}\r\n`))

  function run(ics: string, window: ExpansionWindow) {
    const budget = newExpansionBudget()
    const events = parseEvents(ics, href, undefined, budget, window)
    const onScreen = events.filter((e) => e.start >= grid.from && e.start <= grid.to)
    return {
      total: events.length,
      onScreen: onScreen.length,
      oldest: events[0]?.start,
      budget
    }
  }

  it('fills the days on screen rather than the padding before them', () => {
    const { total, onScreen, oldest } = run(dense('FREQ=HOURLY'), focused)

    // The cap is still 500 - this is not about expanding more - but every one
    // of them now lands on a day the user can see, starting at the first of
    // them. Measured before the fix: 500 occurrences, all of them in November,
    // and not one on the month being drawn.
    expect(total).toBe(500)
    expect(onScreen).toBe(500)
    expect(oldest?.getTime()).toBe(grid.from.getTime())
  })

  it('does the same for a series far denser than that', () => {
    // Every ten minutes: the 500 cover three days of the visible grid instead
    // of three days of padding four weeks before it.
    const { onScreen, oldest } = run(dense('FREQ=MINUTELY;INTERVAL=10'), focused)

    expect(onScreen).toBe(500)
    expect(oldest?.getTime()).toBe(grid.from.getTime())
  })

  it('says so, even though the visible days came out whole', () => {
    // The padded month is cached as covered, so navigating back to it will show
    // a month that is short. Preferring the visible days does not make that
    // loss go away, it chooses where to take it.
    const { budget } = run(dense('FREQ=HOURLY'), focused)

    expect(budget.truncated).toBe(true)
  })

  it('hands the result budget back with each occurrence it gives up', () => {
    // 500 occurrences kept, so 500 spent - not one for every occurrence walked
    // past. Spending twice would let one dense series starve the calendars
    // parsed after it, which is the defect of #109.
    const { budget } = run(dense('FREQ=HOURLY'), focused)

    expect(budget.results).toBe(newExpansionBudget().results - 500)
  })

  it('keeps the padding of a series that fits inside the cap', () => {
    // The padding is still wanted - it is the whole point of fetching it - and
    // nothing is given up while there is room. A daily series over these four
    // months is 121 occurrences, well inside the 500.
    const { total, oldest, budget } = run(dense('FREQ=DAILY'), focused)

    expect(total).toBe(121)
    expect(oldest?.getTime()).toBe(padded.from.getTime())
    expect(budget.truncated).toBe(false)
  })

  it('treats the whole window as wanted when no focus is named', () => {
    // The search and a feed with no view behind it ask for a window without a
    // focus, and nothing in it counts as padding to be given up. This is also
    // the measurement of the defect itself: the same series, the same window,
    // and nothing on screen.
    const { total, onScreen, oldest } = run(dense('FREQ=HOURLY'), padded)

    expect(total).toBe(500)
    expect(onScreen).toBe(0)
    expect(oldest?.getTime()).toBe(padded.from.getTime())
  })
})

// An RDATE is a date somebody wrote into the event by hand. ical.js merges them
// into the series iterator, which made each of them depend on a walk arriving:
// a rule the walk could not finish took its RDATEs down with it, and a date the
// rule also produced was drawn twice. Issue #124.
describe('the dates listed by hand', () => {
  const base = Math.floor(Date.now() / 1000) * 1000
  const at = (daysAgo: number) => new Date(base - daysAgo * 86_400_000)
  const view = { from: at(15), to: at(-15) }

  function run(extra: string, dtstart = '20000101T000000Z', window: ExpansionWindow = view) {
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(vevent('u', dtstart, extra)),
      href,
      undefined,
      budget,
      window
    )
    return {
      when: events.map((e) => e.start.getTime()),
      events,
      spent: newExpansionBudget().steps - budget.steps,
      truncated: budget.truncated
    }
  }

  it('keeps an RDATE a hopeless rule would never have reached', () => {
    // Measured before: nothing at all came back, after 50,000 steps spent on
    // the rule. The date is in the file in plain text and had to be walked to.
    const { when, spent } = run(`RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(2))}\r\n`)

    expect(when).toEqual([at(2).getTime()])
    expect(spent).toBe(0)
  })

  it('still reports that the rule itself could not be reached', () => {
    // The RDATE arriving does not make the series complete: an unbounded hourly
    // rule from 2000 has occurrences in this window that nothing will walk to.
    expect(run(`RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(2))}\r\n`).truncated).toBe(true)
  })

  it('draws the occurrence the DTSTART defines when there is no rule', () => {
    // Issue #264: a series listed as RDATEs with no RRULE lost its first
    // occurrence - the one the DTSTART is. Measured on ical.js directly: with
    // RDATEs and no rule its iterator takes the first RDATE as the start of the
    // expansion and the DTSTART never comes out. A date the user can see in
    // another client was simply absent from the grid, with nothing said.
    const { when } = run(`RDATE:${stamp(at(2))}\r\nRDATE:${stamp(at(-2))}\r\n`, stamp(at(6)))

    expect(when).toEqual([at(6).getTime(), at(2).getTime(), at(-2).getTime()])
  })

  it('cancels that occurrence with an EXDATE like any other', () => {
    // Seeded by the same route as the listed dates, so the exclusion set still
    // applies to it: an RDATE-only series whose first date was cancelled must
    // not have it brought back by the fix.
    const { when } = run(`RDATE:${stamp(at(2))}\r\nEXDATE:${stamp(at(6))}\r\n`, stamp(at(6)))

    expect(when).toEqual([at(2).getTime()])
  })

  it('draws a DTSTART that is also listed as an RDATE exactly once', () => {
    // Generators that list every date, the first one included, are the reason
    // the seed goes through the same `emitted` set as the listed dates: without
    // it the first date of such a feed appeared twice, with the same UID, one
    // drawn on top of the other.
    const { when } = run(`RDATE:${stamp(at(6))}\r\nRDATE:${stamp(at(2))}\r\n`, stamp(at(6)))

    expect(when).toEqual([at(6).getTime(), at(2).getTime()])
    expect(when.filter((t) => t === at(6).getTime())).toHaveLength(1)
  })

  it('leaves it to the walk when the series does have a rule', () => {
    // The condition is what keeps the seed from doubling an occurrence the
    // iterator already emits: with an RRULE present ical.js does yield the
    // DTSTART, and drawing it twice with the same UID is the fault #124 fixed.
    const { when } = run(`RRULE:FREQ=DAILY\r\nRDATE:${stamp(at(2))}\r\n`, stamp(at(6)))

    expect(when.filter((t) => t === at(6).getTime())).toHaveLength(1)
    expect(new Set(when).size).toBe(when.length)
  })

  it('does not reach back for a DTSTART outside the window', () => {
    // A committee that has met since 2000 and meets again next week: the old
    // first date is not an occurrence of this month and must stay out, which is
    // the window check the listed dates get too.
    const { when } = run(`RDATE:${stamp(at(2))}\r\n`)

    expect(when).toEqual([at(2).getTime()])
  })

  it('draws a date the rule also produces exactly once', () => {
    // RFC 5545 makes the recurrence set the union of the rule and the listed
    // dates. This used to return both, with the same UID, one drawn on top of
    // the other.
    const { when } = run(`RRULE:FREQ=DAILY\r\nRDATE:${stamp(at(5))}\r\n`, stamp(at(10)))

    expect(when.filter((t) => t === at(5).getTime())).toHaveLength(1)
    // 26 days from ten days ago to the end of the window, each of them once.
    expect(new Set(when).size).toBe(when.length)
    expect(when).toHaveLength(26)
  })

  it('lets an EXDATE cancel one, as it cancels anything else', () => {
    const { when } = run(
      `RRULE:FREQ=WEEKLY;COUNT=2\r\nRDATE:${stamp(at(5))}\r\nEXDATE:${stamp(at(5))}\r\n`,
      stamp(at(10))
    )

    expect(when).toEqual([at(10).getTime(), at(3).getTime()])
  })

  it('takes the end of a VALUE=PERIOD from the period itself', () => {
    // The only shape that carries its own duration rather than borrowing the
    // master's. Three hours here, against the zero-length master.
    const { events } = run(`RRULE:FREQ=HOURLY\r\nRDATE;VALUE=PERIOD:${stamp(at(2))}/PT3H\r\n`)

    expect(events).toHaveLength(1)
    expect(events[0].end.getTime() - events[0].start.getTime()).toBe(3 * 3600_000)
  })

  it('ignores one on either side of the window', () => {
    // Both ends, because a listed date is checked by hand here rather than
    // arriving through an iterator that stops at the end of the range.
    expect(run(`RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(900))}\r\n`).when).toEqual([])
    expect(run(`RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(-900))}\r\n`).when).toEqual([])
  })

  it('draws one listed twice once', () => {
    // A file is free to repeat itself, in one property or in two, and the set
    // it describes is the same either way.
    const twice = `RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(2))}\r\nRDATE:${stamp(at(2))}\r\n`
    const inOneProperty = `RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(2))},${stamp(at(2))}\r\n`

    expect(run(twice).when).toEqual([at(2).getTime()])
    expect(run(inOneProperty).when).toEqual([at(2).getTime()])
  })

  it('does not give one up to a dense rule filling the cap', () => {
    // #122 gives up the padding before the focus when a series fills its cap.
    // A date written by hand is not padding to be given up: it is far likelier
    // to be the one that matters than the thousandth hour of a rule.
    const padded = { from: at(45), to: at(-45) }
    const { when } = run(`RRULE:FREQ=HOURLY\r\nRDATE:${stamp(at(40))}\r\n`, stamp(at(45)), {
      ...padded,
      focus: view
    })

    expect(when).toContain(at(40).getTime())
  })
})

describe('saying that something was dropped', () => {
  const base = Math.floor(Date.now() / 1000) * 1000
  const at = (daysAgo: number) => new Date(base - daysAgo * 86_400_000)
  const view = { from: at(45), to: at(-45) }

  /** Occurrences returned, and whether anything was reported missing. */
  function run(ics: string) {
    const budget = newExpansionBudget()
    const events = parseEvents(ics, href, undefined, budget, view)
    return { count: events.length, truncated: budget.truncated }
  }

  it('says nothing about an ordinary calendar', () => {
    expect(
      run(
        calendar(
          vevent('lunch', stamp(at(2))),
          vevent('standup', stamp(at(7)), 'RRULE:FREQ=WEEKLY\r\n'),
          vevent('payday', stamp(at(30)), 'RRULE:FREQ=MONTHLY\r\n')
        )
      )
    ).toEqual({ count: 12, truncated: false })
  })

  it('says nothing about a long daily series that fits the window', () => {
    // 800 days old, 91 occurrences in the three months asked for, all of them
    // returned. This is the series #115 was about, and nothing is missing now.
    expect(run(calendar(vevent('standup', stamp(at(800)), 'RRULE:FREQ=DAILY\r\n')))).toEqual({
      count: 91,
      truncated: false
    })
  })

  it('reports a series dense enough to fill the occurrence cap', () => {
    expect(run(calendar(vevent('hourly', stamp(at(40)), 'RRULE:FREQ=HOURLY\r\n')))).toEqual({
      count: 500,
      truncated: true
    })
  })

  it('reports a series it had to stop walking', () => {
    // A BY* part the arithmetic cannot count, so it is walked to the 50,000
    // step cap and gives up without arriving.
    expect(run(calendar(vevent('u', '19000101T000000Z', `RRULE:${UNWALKABLE}\r\n`)))).toEqual({
      count: 0,
      truncated: true
    })
  })

  it('reports a never-ending series it refused to walk', () => {
    // Skipped by the arithmetic rather than walked, but the user is missing the
    // same occurrences either way, and a rule with no COUNT and no UNTIL
    // certainly has some inside the window.
    expect(run(calendar(vevent('h', '20000101T000000Z', 'RRULE:FREQ=HOURLY\r\n')))).toEqual({
      count: 0,
      truncated: true
    })
  })

  it('says nothing about a series that ended before the window', () => {
    // COUNT and UNTIL are the difference between "could not reach it" and
    // "there is nothing there". Both of these finished in 2000 and 2001, so the
    // empty answer is the whole truth and a notice would be crying wolf.
    for (const rule of ['FREQ=HOURLY;COUNT=5', 'FREQ=HOURLY;UNTIL=20010101T000000Z']) {
      expect(run(calendar(vevent('done', '20000101T000000Z', `RRULE:${rule}\r\n`)))).toEqual({
        count: 0,
        truncated: false
      })
    }
  })

  it('says nothing when the budget ran out on the step that left the window', () => {
    // The exact boundary, and the only thing that tells the two apart: a walk
    // that sees one occurrence beyond the window has proved it returned all of
    // them, even if that was its last allowed step. Three days are in the
    // window and the fourth step is the one that looks past it.
    const budget = { steps: 4, results: 100, truncated: false, unreadable: 0 }
    const events = parseEvents(
      calendar(vevent('d', stamp(at(10)), 'RRULE:FREQ=DAILY\r\n')),
      href,
      undefined,
      budget,
      { from: at(10), to: at(8) }
    )

    expect(events).toHaveLength(3)
    expect(budget.steps).toBe(0)
    expect(budget.truncated).toBe(false)
  })

  it('reports it when the budget ran out one step earlier than that', () => {
    // Same three days returned, but the walk never got to look beyond the
    // window, so whether a fourth was waiting is unknown - and unknown is
    // reported, because the alternative is a day the user trusts wrongly.
    const budget = { steps: 3, results: 100, truncated: false, unreadable: 0 }
    const events = parseEvents(
      calendar(vevent('d', stamp(at(10)), 'RRULE:FREQ=DAILY\r\n')),
      href,
      undefined,
      budget,
      { from: at(10), to: at(8) }
    )

    expect(events).toHaveLength(3)
    expect(budget.truncated).toBe(true)
  })

  it('reports the cap running out on a hand-listed date', () => {
    // Issue #268: the listed dates are emitted before the walk is considered,
    // and the arm that gives up on one had never run. A date typed into the
    // file is the kind a user remembers putting there, so the notice is the
    // only sign that it is missing.
    //
    // Five measurements shaped this fixture, each of them killing a version of
    // the test that passed against a mutant silencing the arm:
    //
    // - the budget has to run out *inside* the event, since an empty one on
    //   arrival breaks the loop over the VEVENTs before this is read;
    // - the DTSTART has to be outside the window, or the occurrence seeded from
    //   it takes the last result before any listed date is reached;
    // - and the dates have to be periods. Plain RDATEs are merged into ical.js's
    //   iterator, so the one this arm could not emit is found again by the walk,
    //   which reports the same truncation from its own arm - instrumented with
    //   both present, L262 and L309 each fired once. VALUE=PERIOD dates are not
    //   in the iterator, which leaves this arm as the only thing that can speak.
    //
    // Reaching it at all is therefore narrow, and the reason to keep the arm is
    // that narrowness: it is the only report for a shape of date that nothing
    // else walks.
    const budget = { steps: 100_000, results: 1, truncated: false, unreadable: 0 }
    const events = parseEvents(
      calendar(
        vevent(
          'listed',
          stamp(at(60)),
          `RDATE;VALUE=PERIOD:${stamp(at(3))}/PT1H\r\nRDATE;VALUE=PERIOD:${stamp(at(1))}/PT1H\r\n`
        )
      ),
      href,
      undefined,
      budget,
      view
    )

    expect(events).toHaveLength(1)
    expect(budget.results).toBe(0)
    expect(budget.truncated).toBe(true)
  })

  it('reports events it never even read', () => {
    // The result budget runs out mid-file and the remaining VEVENTs are not
    // looked at: the loudest case of all, since whole events are missing.
    const budget = { steps: 100_000, results: 1, truncated: false, unreadable: 0 }
    const events = parseEvents(
      calendar(vevent('a', stamp(at(2))), vevent('b', stamp(at(3))), vevent('c', stamp(at(4)))),
      href,
      undefined,
      budget,
      view
    )

    expect(events).toHaveLength(1)
    expect(budget.truncated).toBe(true)
  })
})

describe('an occurrence with nothing written in its SUMMARY', () => {
  // Issue #268: `item.summary || '(no title)'`. Feeds do carry events with no
  // summary, and a recurring one draws a row per occurrence - all of them blank
  // and unclickable-looking without the fallback.
  const view = {
    from: new Date(Date.now() - 15 * 86_400_000),
    to: new Date(Date.now() + 15 * 86_400_000)
  }

  function titles(extra: string) {
    const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:n\r\nDTSTART:${stamp(
      daysAgo(3)
    )}\r\nDTEND:${stamp(daysAgo(3))}\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`
    return [
      ...new Set(parseEvents(ics, href, undefined, newExpansionBudget(), view).map((e) => e.title))
    ]
  }

  it('calls every occurrence of a series with no SUMMARY untitled', () => {
    expect(titles('RRULE:FREQ=DAILY\r\n')).toEqual(['(no title)'])
  })

  it('does the same for a SUMMARY that is present but empty', () => {
    // Not the same input: the property exists and its value is the empty
    // string, which is what `||` catches and `??` would not.
    expect(titles('SUMMARY:\r\nRRULE:FREQ=DAILY\r\n')).toEqual(['(no title)'])
  })

  it('leaves a series that does have one alone', () => {
    expect(titles('SUMMARY:Revision\r\nRRULE:FREQ=DAILY\r\n')).toEqual(['Revision'])
  })
})

// ical.js answers `new ICAL.Event(vevent)` by walking the whole parent
// component for VEVENTs carrying a RECURRENCE-ID, and it indexes what it finds
// by the instant alone. Both halves of that bit: the search is per master
// event, so a feed costs n² to parse, and the index does not check the UID, so
// an exception reached a stranger's series.
describe('the exceptions of a series', () => {
  // Regression (#289). The first probe for this gave each series a different
  // hour and found nothing: the exception is looked up by the instant of its
  // RECURRENCE-ID, so the leak only shows when two series occur at the same
  // moment - exactly what a feed of weekly meetings on the hour looks like.
  it('keeps a moved occurrence inside its own series', () => {
    const at9 = (uid: string, summary: string) =>
      `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
      `RRULE:FREQ=DAILY;COUNT=10\r\nSUMMARY:${summary}\r\nEND:VEVENT`
    const ics = calendar(
      at9('a@example.com', 'Series A'),
      at9('b@example.com', 'Series B'),
      // A's occurrence of the 7th moves to 18:00, is renamed and gains a place.
      `BEGIN:VEVENT\r\nUID:a@example.com\r\nRECURRENCE-ID:20260107T090000Z\r\n` +
        `DTSTART:20260107T180000Z\r\nDTEND:20260107T183000Z\r\nSUMMARY:Moved A\r\n` +
        `LOCATION:Elsewhere\r\nEND:VEVENT`
    )
    const window: ExpansionWindow = {
      from: new Date(Date.UTC(2026, 0, 1)),
      to: new Date(Date.UTC(2026, 0, 20))
    }
    const events = parseEvents(ics, href, undefined, newExpansionBudget(), window)
    const seventh = events.filter((e) => e.start.toISOString().startsWith('2026-01-07'))

    // A's own occurrence carries the exception.
    expect(seventh).toContainEqual(
      expect.objectContaining({
        title: 'Moved A',
        location: 'Elsewhere',
        start: new Date(Date.UTC(2026, 0, 7, 18, 0))
      })
    )
    // B's is untouched: still 09:00, still its own title, still no location.
    expect(seventh).toContainEqual(
      expect.objectContaining({
        title: 'Series B',
        location: undefined,
        start: new Date(Date.UTC(2026, 0, 7, 9, 0))
      })
    )
    expect(seventh.filter((e) => e.title === 'Moved A')).toHaveLength(1)
  })

  /**
   * #305, the same leak as above for a feed that gives no UID at all. UID is
   * REQUIRED by RFC 5545 3.3.6, so this is a broken exporter - but a
   * subscription points at a feed nobody here controls, and what the user was
   * shown was an event that is not in their calendar.
   */
  describe('a feed that gives no UID', () => {
    const daily = (summary: string, location: string) =>
      `BEGIN:VEVENT\r\nDTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
      `RRULE:FREQ=DAILY;COUNT=10\r\nSUMMARY:${summary}\r\nLOCATION:${location}\r\nEND:VEVENT`
    const movedSeventh =
      `BEGIN:VEVENT\r\nRECURRENCE-ID:20260107T090000Z\r\nDTSTART:20260107T180000Z\r\n` +
      `DTEND:20260107T183000Z\r\nSUMMARY:Moved\r\nLOCATION:Elsewhere\r\nEND:VEVENT`
    const window: ExpansionWindow = {
      from: new Date(Date.UTC(2026, 0, 1)),
      to: new Date(Date.UTC(2026, 0, 20))
    }

    it('does not put one series exception into another', () => {
      const budget = newExpansionBudget()
      const events = parseEvents(
        calendar(daily('Series A', 'Office A'), daily('Series B', 'Office B'), movedSeventh),
        href,
        undefined,
        budget,
        window
      )
      const seventh = events.filter((e) => e.start.toISOString().startsWith('2026-01-07'))

      // Measured on the old code: both series lost their 09:00 occurrence of the
      // 7th and showed "Moved"/"Elsewhere" at 18:00 instead, twice over, because
      // an exception with no UID grouped under the same empty key as every
      // UID-less master in the file.
      expect(seventh.map((e) => e.title).sort()).toEqual(['Series A', 'Series B'])
      expect(seventh.every((e) => e.start.getUTCHours() === 9)).toBe(true)
    })

    it('counts an exception it cannot attach to anything', () => {
      const budget = newExpansionBudget()
      parseEvents(
        calendar(daily('Series A', 'Office A'), movedSeventh),
        href,
        undefined,
        budget,
        window
      )

      // There is nothing to attach it to and no honest guess to make, so it is
      // dropped - but the drop is reported, the same as any other body this
      // parser cannot use (#112, #301). It used to vanish with unreadable at 0.
      expect(budget.unreadable).toBe(1)
    })

    it('tells two events of its own apart', () => {
      const plain = (summary: string) =>
        `BEGIN:VEVENT\r\nDTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
        `SUMMARY:${summary}\r\nEND:VEVENT`
      const events = parseEvents(
        calendar(plain('First'), plain('Second')),
        href,
        undefined,
        newExpansionBudget(),
        window
      )

      // Both used to come out as `uid: null`, and the id is what the grid and
      // the search list key their rows by.
      expect(events).toHaveLength(2)
      expect(events[0].uid).not.toBe(events[1].uid)
      expect(events.map((e) => e.uid)).not.toContain(null)
    })

    // Measured: `UID:` parses to the empty string rather than to nothing and
    // `UID: ` to a single space, and the empty string was the very key the
    // bodies with no UID at all grouped under - so a feed mixing the forms
    // leaked between them as well. A UID of whitespace names nothing either.
    it.each([
      ['empty', 'UID:\r\n'],
      ['blank', 'UID: \r\n']
    ])('treats a %s UID as no UID', (_name, uidLine) => {
      const withBlankUid = (summary: string) =>
        `BEGIN:VEVENT\r\n${uidLine}DTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
        `RRULE:FREQ=DAILY;COUNT=10\r\nSUMMARY:${summary}\r\nEND:VEVENT`
      // The exception carries the same blank UID as the masters: an exception
      // with no UID line at all is refused one step earlier, which would leave
      // what the masters did with theirs unobserved.
      const blankException =
        `BEGIN:VEVENT\r\n${uidLine}RECURRENCE-ID:20260107T090000Z\r\n` +
        `DTSTART:20260107T180000Z\r\nDTEND:20260107T183000Z\r\nSUMMARY:Moved\r\n` +
        `LOCATION:Elsewhere\r\nEND:VEVENT`
      const events = parseEvents(
        calendar(withBlankUid('Series A'), withBlankUid('Series B'), blankException),
        href,
        undefined,
        newExpansionBudget(),
        window
      )
      const seventh = events.filter((e) => e.start.toISOString().startsWith('2026-01-07'))

      expect(seventh.map((e) => e.title).sort()).toEqual(['Series A', 'Series B'])
    })

    it('tells two series of its own apart, occurrence by occurrence', () => {
      const events = parseEvents(
        calendar(daily('Series A', 'Office A'), daily('Series B', 'Office B')),
        href,
        undefined,
        newExpansionBudget(),
        window
      )
      const a = events.filter((e) => e.title === 'Series A')
      const b = events.filter((e) => e.title === 'Series B')

      // Every occurrence used to be `null_<instant>`, so the two series shared
      // an id for each day they both fell on, and every one of them claimed to
      // belong to the series named `null`.
      expect(a.length).toBeGreaterThan(1)
      expect(b.length).toBeGreaterThan(1)
      expect(new Set(events.map((e) => e.uid)).size).toBe(events.length)
      expect(new Set(a.map((e) => e.seriesUid)).size).toBe(1)
      expect(a[0].seriesUid).not.toBe(b[0].seriesUid)
      expect(events.map((e) => e.seriesUid)).not.toContain(null)
    })

    it('keeps a UID that is not text at all with the series that claims it', () => {
      // Measured: a VALUE parameter makes ical.js answer with something that is
      // not a string - `UID;VALUE=DATE:20250101` is an ICAL.Time, VALUE=INTEGER
      // a number. Nonsense as a UID, but the master and its exception carry the
      // same nonsense, so the two still belong together. Refusing such a value
      // instead of stringifying it would take this series' exception away and
      // report it as unreadable.
      const typed = (extra: string) =>
        `BEGIN:VEVENT\r\nUID;VALUE=DATE:20250101\r\n${extra}END:VEVENT`
      const budget = newExpansionBudget()
      const events = parseEvents(
        calendar(
          typed(
            `DTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
              `RRULE:FREQ=DAILY;COUNT=10\r\nSUMMARY:Typed\r\n`
          ),
          typed(
            `RECURRENCE-ID:20260107T090000Z\r\nDTSTART:20260107T180000Z\r\n` +
              `DTEND:20260107T183000Z\r\nSUMMARY:Moved\r\n`
          )
        ),
        href,
        undefined,
        budget,
        window
      )
      const seventh = events.filter((e) => e.start.toISOString().startsWith('2026-01-07'))

      expect(seventh).toHaveLength(1)
      expect(seventh[0].title).toBe('Moved')
      expect(budget.unreadable).toBe(0)
    })
  })

  // Regression (#289), as a count rather than a stopwatch: a time limit would
  // either be loose enough to pass on the old code or tight enough to fail on a
  // loaded machine. What went wrong is countable - the feed used to be searched
  // once per master event - so this counts the searches. Measured on the old
  // code: 51 for the feed below, one per series plus the parse's own.
  it('searches the feed for exceptions once, not once per event', () => {
    const series = Array.from(
      { length: 50 },
      (_, i) =>
        `BEGIN:VEVENT\r\nUID:s${i}\r\nDTSTART:20260105T090000Z\r\nDTEND:20260105T093000Z\r\n` +
        `RRULE:FREQ=DAILY;COUNT=5\r\nSUMMARY:S${i}\r\nEND:VEVENT`
    )
    const exceptions = Array.from(
      { length: 50 },
      (_, i) =>
        `BEGIN:VEVENT\r\nUID:s${i}\r\nRECURRENCE-ID:20260107T090000Z\r\n` +
        `DTSTART:20260107T100000Z\r\nDTEND:20260107T103000Z\r\nSUMMARY:S${i} moved\r\nEND:VEVENT`
    )
    const spy = vi.spyOn(ICAL.Component.prototype, 'getAllSubcomponents')
    try {
      parseEvents(calendar(...series, ...exceptions), href, undefined, newExpansionBudget(), {
        from: new Date(Date.UTC(2026, 0, 1)),
        to: new Date(Date.UTC(2026, 1, 1))
      })
      const forVevents = spy.mock.calls.filter(([name]) => name === 'vevent')
      expect(forVevents).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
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

  it('keeps the rest of the file when a series has a DTSTART that is not a time', () => {
    // Issue #268: `if (!(dtstart instanceof ICAL.Time)) return null` in the
    // shortcut that decides whether to walk. Measured, since the question was
    // whether a real body can produce it: ical.js throws on an invalid FREQ
    // before we ever see the rule, but a `DTSTART;VALUE=DURATION:PT1H` parses
    // into an ICAL.Duration quite happily. Another client wrote it; what must
    // not happen is the whole calendar coming back empty because of it.
    const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:w\r\nDTSTART;VALUE=DURATION:PT1H\r\nRRULE:FREQ=DAILY\r\nSUMMARY:Rota\r\nEND:VEVENT\r\n${vevent(
      'ok',
      stamp(daysAgo(2))
    )}\r\nEND:VCALENDAR\r\n`

    const budget = newExpansionBudget()
    const started = performance.now()
    const events = parseEvents(ics, href, undefined, budget)

    expect(events.map((e) => e.title)).toEqual(['ok'])
    // And it costs nothing. Measured before the fix: the walk took the whole
    // 50,000 step cap and 5.1 seconds to return nothing at all, out of a budget
    // shared with every other calendar of the fetch - #109 by another route.
    expect(budget.steps).toBe(newExpansionBudget().steps)
    expect(performance.now() - started).toBeLessThan(200)
  })

  it('skips a VEVENT it cannot read and keeps the rest of the file', () => {
    // Measured: a VEVENT with no DTSTART throws inside ICAL.Event, so the catch
    // in the loop is load-bearing - without it this file returns nothing at all
    // and the healthy event disappears with the broken one.
    const broken = 'BEGIN:VEVENT\r\nUID:broken\r\nSUMMARY:broken\r\nEND:VEVENT'
    const events = parseEvents(calendar(broken, vevent('good', '20260302T090000Z')), href)

    expect(events.map((e) => e.title)).toEqual(['good'])
  })

  it('counts the VEVENT it could not read, so the skip is not silent', () => {
    // #112: skipping is right, saying nothing about it is not. The event is on
    // the server and on no day of the grid, and before this there was no way
    // for the view to know that the day it drew is incomplete.
    const broken = 'BEGIN:VEVENT\r\nUID:broken\r\nSUMMARY:broken\r\nEND:VEVENT'
    const budget = newExpansionBudget()
    const events = parseEvents(
      calendar(broken, vevent('good', '20260302T090000Z')),
      href,
      undefined,
      budget
    )

    expect(events.map((e) => e.title)).toEqual(['good'])
    expect(budget.unreadable).toBe(1)
    // Not the same fact as the expansion guards firing, and not reported as if
    // it were: nothing here was too big to expand.
    expect(budget.truncated).toBe(false)
  })

  it('says nothing about a calendar whose skips are all deliberate', () => {
    // The guard that makes the count worth reading. Everything this loop skips
    // on purpose leaves by `continue`, so a notice cannot appear on a healthy
    // calendar - which is what would teach the user to ignore it (#118).
    const orphan = vevent('orphan', '20260302T090000Z', 'RECURRENCE-ID:20260302T090000Z\r\n')
    const noTimeStart =
      'BEGIN:VEVENT\r\nUID:dur\r\nDTSTART;VALUE=DURATION:PT1H\r\n' +
      'RRULE:FREQ=HOURLY\r\nSUMMARY:nonsense\r\nEND:VEVENT'
    const budget = newExpansionBudget()
    parseEvents(
      calendar(orphan, noTimeStart, vevent('good', '20260302T090000Z')),
      href,
      undefined,
      budget
    )

    expect(budget.unreadable).toBe(0)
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

describe('a rule with no FREQ, which is not a rule at all', () => {
  // FREQ is required in a RECUR value (RFC 5545 §3.3.10). ical.js does not
  // refuse a rule without one: it parses it into `freq: null`, `isRecurring()`
  // answers true because the property is there, and `iterator()` throws a
  // TypeError on construction. Measured on main before the fix: the per-VEVENT
  // catch swallowed that throw and the event vanished from the calendar
  // altogether, repetition and single occurrence alike (#112).
  it('still shows the event it is written on', () => {
    const events = parseEvents(
      calendar(vevent('nofreq', stamp(daysAgo(2)), 'RRULE:COUNT=5\r\n')),
      href
    )

    expect(events.map((e) => e.title)).toEqual(['nofreq'])
    // And not as a series: the model carries no recurrence, so the editor does
    // not offer to change a rule that does not exist. This is the answer the
    // write path already gave - safeRrule() drops a FREQ-less rule as well, so
    // saving an edit was removing it before this fix existed.
    expect(events[0].rrule).toBeUndefined()
    expect(events[0].recurrenceId).toBeUndefined()
  })

  it('does not cost a walk', () => {
    const budget = newExpansionBudget()
    const before = budget.steps
    parseEvents(
      calendar(vevent('nofreq', '19000101T000000Z', 'RRULE:COUNT=5\r\n')),
      href,
      undefined,
      budget
    )

    expect(before - budget.steps).toBe(0)
    // Nothing is missing either: there was never an occurrence to drop.
    expect(budget.truncated).toBe(false)
  })

  it('keeps the dates listed by hand next to it', () => {
    // The throw used to take those with it, since it happened before anything
    // was emitted: a broken rule deleted an occurrence that had nothing to do
    // with the rule.
    const rdate = stamp(daysAgo(2))
    const events = parseEvents(
      calendar(vevent('mix', stamp(daysAgo(9)), `RRULE:COUNT=5\r\nRDATE:${rdate}\r\n`)),
      href
    )

    expect(events).toHaveLength(2)
    expect(events.map((e) => e.start.getTime()).sort()).toEqual(
      [daysAgo(9), daysAgo(2)].map((d) => d.setMilliseconds(0)).sort()
    )
  })

  it('does not take the rest of the calendar with it', () => {
    const events = parseEvents(
      calendar(
        vevent('broken', stamp(daysAgo(2)), 'RRULE:COUNT=5\r\n'),
        vevent('standup', stamp(daysAgo(7)), 'RRULE:FREQ=WEEKLY\r\n')
      ),
      href
    )

    expect(events.filter((e) => e.title === 'broken')).toHaveLength(1)
    expect(events.filter((e) => e.title === 'standup').length).toBeGreaterThan(1)
  })

  it('leaves a rule that does have a FREQ alone', () => {
    const events = parseEvents(
      calendar(vevent('ok', stamp(daysAgo(9)), 'RRULE:FREQ=WEEKLY;COUNT=2\r\n')),
      href
    )

    expect(events).toHaveLength(2)
    expect(events[0].rrule).toBe('FREQ=WEEKLY;COUNT=2')
  })
})
