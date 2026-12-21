// @vitest-environment happy-dom
//
// Issue #93: EventDialog.vue is 837 lines and had no test, and it is the form
// every event in the app is written through.
//
// Everything here is driven through the seam the dialog really has with the
// rest of the app: props in, one of eight events out. The dialog never writes
// anything itself - the view does - so what a test has to pin is the payload,
// not the internals. That is the same choice CalendarView.test.ts made, and the
// reason a full split of that file changed none of its tests (#77).
//
// Fields are found through their <label>, the way a user finds them, rather
// than by index: a reordered form should not fail a test about reminders.
import { describe, it, expect, vi } from 'vitest'
import { type VueWrapper } from '@vue/test-utils'
import EventDialog from '@/components/EventDialog.vue'
import { mountWithGettext } from '@/test-utils/mount'
import { field, fill, button, save, payload, firedOf } from '@/test-utils/forms'
import type { Calendar, CalendarEvent } from '@/services/caldav'

vi.mock('uuid', () => ({ v4: () => 'fixed-uuid' }))

const CALENDARS: Calendar[] = [
  { href: '/remote.php/dav/calendars/u/one/', displayName: 'One', color: '#111111' },
  { href: '/remote.php/dav/calendars/u/two/', displayName: 'Two', color: '#222222' }
] as Calendar[]

const ONE = CALENDARS[0].href
// Deliberately not the first calendar: see the same note in TaskDialog.test.ts.
// A default that exists to beat `calendars[0]` is unassertable while the
// fixture makes the two agree, which is how removing it passed 1023 tests
// (#137).
const TWO = CALENDARS[1].href

function dialog(props: Record<string, unknown> = {}) {
  return mountWithGettext(EventDialog, { calendars: CALENDARS, activeCalendarHref: TWO, ...props })
}

// The eight the component declares. Native DOM events bubble into emitted()
// too, and a test about what the dialog decided should not be reading those.
const DECLARED = [
  'save',
  'update',
  'update-instance',
  'update-following',
  'delete',
  'delete-occurrence',
  'delete-following',
  'close'
] as const

/** Every event the dialog emitted, so a test can assert on what it did NOT do. */
const fired = (w: VueWrapper) => firedOf(w, DECLARED)

const BASE_EVENT: CalendarEvent = {
  uid: 'uid-1',
  calendarHref: ONE + 'event.ics',
  etag: '"etag-1"',
  title: 'Standup',
  start: new Date(2026, 2, 10, 9, 0),
  end: new Date(2026, 2, 10, 9, 30),
  allDay: false
} as CalendarEvent

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return { ...BASE_EVENT, ...overrides } as CalendarEvent
}

describe('a new event', () => {
  it('emits what the view should write, and nothing else', async () => {
    const w = dialog({
      defaultStart: new Date(2026, 2, 10, 9, 0),
      defaultEnd: new Date(2026, 2, 10, 10, 0)
    })
    await fill(w, 'Title', '  Standup  ')
    await fill(w, 'Location', 'Room 2')
    await save(w)

    const saved = payload(w, 'save')
    // Trimmed: a title that is only spaces is rejected, so one with spaces
    // around it must not reach the server with them.
    expect(saved.title).toBe('Standup')
    expect(saved.location).toBe('Room 2')
    expect(saved.calendarHref).toBe(TWO)
    expect(saved.allDay).toBe(false)
    expect(saved.start).toEqual(new Date(2026, 2, 10, 9, 0))
    expect(saved.end).toEqual(new Date(2026, 2, 10, 10, 0))
    // A new event has no identity yet: the view assigns it.
    expect('uid' in saved).toBe(false)
    expect('etag' in saved).toBe(false)
    expect(fired(w)).toEqual(['save'])
  })

  it('leaves the optional text out rather than sending empty strings', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await save(w)

    const saved = payload(w, 'save')
    // undefined and '' are not the same thing downstream: one omits the
    // property from the ICS, the other writes an empty one.
    expect(saved.location).toBeUndefined()
    expect(saved.description).toBeUndefined()
  })

  it('goes into the calendar the user is looking at', async () => {
    // Not the first in the list: an event typed while looking at one calendar
    // and saved into another is both a surprise and, if that calendar is
    // shared, a disclosure.
    const w = dialog()
    await fill(w, 'Title', 'Standup')

    expect((field(w, 'Calendar').element as HTMLSelectElement).value).toBe(TWO)
    await save(w)

    expect(payload(w, 'save').calendarHref).toBe(TWO)
  })

  it('falls back to the first calendar when the host has no active one', async () => {
    const w = dialog({ activeCalendarHref: null })
    await fill(w, 'Title', 'Standup')
    await save(w)
    expect(payload(w, 'save').calendarHref).toBe(ONE)
  })
})

describe('all-day events', () => {
  // DTEND is exclusive in RFC 5545 and inclusive in the date input, so the
  // dialog subtracts a day to show it and the save path adds it back. Get the
  // direction wrong and every all-day event quietly loses or gains its last
  // day - a holiday that ends on the wrong date, with nothing looking broken.
  it('shows the last day covered, not the exclusive end', () => {
    const w = dialog({
      event: event({
        allDay: true,
        start: new Date(2026, 2, 10),
        end: new Date(2026, 2, 13) // exclusive: covers the 10th to the 12th
      })
    })
    expect((field(w, 'Start').element as HTMLInputElement).value).toBe('2026-03-10')
    expect((field(w, 'End').element as HTMLInputElement).value).toBe('2026-03-12')
  })

  it('puts the exclusive end back when saving an untouched one', async () => {
    const w = dialog({
      event: event({
        allDay: true,
        start: new Date(2026, 2, 10),
        end: new Date(2026, 2, 13)
      })
    })
    await save(w)

    const updated = payload(w, 'update')
    // The round trip has to be lossless: opening an event and pressing Save
    // without touching anything must not move it.
    expect(updated.start).toEqual(new Date(2026, 2, 10))
    expect(updated.end).toEqual(new Date(2026, 2, 13))
    expect(updated.allDay).toBe(true)
  })

  it('covers a single day when both ends are the same date', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Holiday')
    await field(w, 'All day').setValue(true)
    await fill(w, 'Start', '2026-03-10')
    await fill(w, 'End', '2026-03-10')
    await save(w)

    const saved = payload(w, 'save')
    expect(saved.start).toEqual(new Date(2026, 2, 10))
    // One day covered means DTEND is the next day, not the same one: an equal
    // pair would be a zero-length event that some clients draw nowhere.
    expect(saved.end).toEqual(new Date(2026, 2, 11))
  })

  it('shifts by a calendar day across the spring-forward date, not by 24 hours', async () => {
    // The suite is pinned to Europe/Berlin (vitest.config.ts), which springs
    // forward on 2026-03-29, so that local day is 23 h long.
    // Adding milliseconds instead of a day lands at 01:00 on the 30th, and the
    // event stops being all-day as far as the ICS builder is concerned.
    const w = dialog()
    await fill(w, 'Title', 'Long weekend')
    await field(w, 'All day').setValue(true)
    await fill(w, 'Start', '2026-03-28')
    await fill(w, 'End', '2026-03-29')
    await save(w)

    const saved = payload(w, 'save')
    expect(saved.end).toEqual(new Date(2026, 2, 30))
    expect(saved.end.getHours()).toBe(0)
  })

  it('turns a timed event into an all-day one through the checkbox', async () => {
    const w = dialog({ event: event() })
    await field(w, 'All day').setValue(true)
    await fill(w, 'Start', '2026-03-10')
    await fill(w, 'End', '2026-03-10')
    await save(w)

    const updated = payload(w, 'update')
    expect(updated.allDay).toBe(true)
    expect(updated.start).toEqual(new Date(2026, 2, 10))
    expect(updated.end).toEqual(new Date(2026, 2, 11))
  })
})

describe('the times an event opens on', () => {
  it('opens on the stored end, not on an hour after the start', async () => {
    // `defaultEnd` falls back to "an hour from now" when the view does not pass
    // one, which is what an edit does. Measured in #149: not preloading the end
    // passed all 1052 tests, and the form is what the save is built from, so
    // renaming last week's event would have moved its end to today.
    const w = dialog({
      event: event({ start: new Date(2026, 2, 10, 9, 0), end: new Date(2026, 2, 10, 9, 30) })
    })

    expect((field(w, 'Start').element as HTMLInputElement).value).toBe('2026-03-10T09:00')
    expect((field(w, 'End').element as HTMLInputElement).value).toBe('2026-03-10T09:30')

    await fill(w, 'Title', 'Renamed')
    await save(w)
    const saved = payload(w, 'update')
    expect((saved.end as Date).getTime()).toBe(new Date(2026, 2, 10, 9, 30).getTime())
  })
})

describe('recurrence the dialog can express', () => {
  it.each([
    ['every other week, five times', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;COUNT=5'],
    ['the third Thursday of the month', 'FREQ=MONTHLY;BYDAY=3TH']
  ])('round-trips %s unchanged', async (_what, rule) => {
    // The controls can say these in full, so the dialog has to hand them back
    // byte for byte. Measured in #149: opening the form on the defaults instead
    // of on the stored rule - interval, monthly type, nth weekday, end type,
    // count, until - passed the whole suite, and the form is what the rule is
    // rebuilt from on save. A fortnightly series that ends after five would
    // have been written back as a weekly one that never ends, on an edit to
    // the title.
    const w = dialog({ event: event({ rrule: rule, seriesUid: undefined }) })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    expect(payload(w, 'update').rrule).toBe(rule)
  })

  it('round-trips a series with an end date unchanged', async () => {
    // Kept apart from the pair above because UNTIL is value-typed: an all-day
    // series stores a bare date, which is the form the dialog parses and the
    // form it writes back, so the round trip is exact.
    const rule = 'FREQ=DAILY;UNTIL=20260629'
    const w = dialog({
      event: event({
        rrule: rule,
        seriesUid: undefined,
        allDay: true,
        start: new Date(2026, 5, 1),
        end: new Date(2026, 5, 2)
      })
    })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    expect(payload(w, 'update').rrule).toBe(rule)
  })
})

describe('how a monthly rule is described', () => {
  /** The text of the two monthly radio labels, which is all there is to read. */
  function monthly(w: VueWrapper) {
    return w.find('.repeat-monthly').text()
  }

  function monthlyOn(day: number) {
    return dialog({
      event: event({
        rrule: 'FREQ=MONTHLY',
        seriesUid: undefined,
        start: new Date(2026, 2, day, 9, 0),
        end: new Date(2026, 2, day, 10, 0)
      })
    })
  }

  it('names the week of the month the event falls in', async () => {
    // Off by one, every monthly series is described to the user as the wrong
    // week - and the description is the only thing distinguishing the two
    // radio buttons they are choosing between.
    expect(monthly(monthlyOn(10))).toContain('2nd Tue')
    expect(monthly(monthlyOn(3))).toContain('1st Tue')
  })

  it('calls the fifth occurrence the last one', async () => {
    // getNthWeekday turns a 5th into -1 deliberately: a 6th cannot exist, so
    // "last" is exact and is what other CalDAV clients write, where "5TU"
    // would match almost no real occurrence. Numbered like any other week, the
    // label claims a 5th Tuesday that the rule does not mean.
    expect(monthly(monthlyOn(31))).toContain('Last Tue')
  })

  it('says nothing about NaN while the date field is empty', async () => {
    // Clearing the field is one keystroke and the recurrence block sits
    // directly under it. Measured before the fix: "On day NaN On the
    // NaNundefined" (#193) - getDate() on an Invalid Date is NaN, and
    // getNthWeekday reads the same NaN plus DAY_NAMES[NaN] and returns the
    // string "NaNundefined", which nthWeekdayLabel cannot parse and hands back
    // unchanged. Until the field is a date again the labels describe the start
    // the event still has.
    const w = monthlyOn(10)
    expect(monthly(w)).toContain('2nd Tue')

    await fill(w, 'Start', '')

    expect(monthly(w)).not.toContain('NaN')
    expect(monthly(w)).toContain('On day 10')
    expect(monthly(w)).toContain('2nd Tue')
  })

  it('falls back to the dragged slot when the event is new', async () => {
    // A new event has no stored start to fall back to, so the slot the dialog
    // was opened on is the only date it knows.
    const w = dialog({
      defaultStart: new Date(2026, 2, 3, 9, 0),
      defaultEnd: new Date(2026, 2, 3, 10, 0)
    })
    await field(w, 'Repeat').setValue('MONTHLY')
    expect(monthly(w)).toContain('1st Tue')

    await fill(w, 'Start', '')

    expect(monthly(w)).not.toContain('NaN')
    expect(monthly(w)).toContain('On day 3')
  })

  it('follows the start date while the form is open', async () => {
    // All-day and timed events keep their start in two different fields, and
    // only the one in use is updated as the user types. Reading the wrong one,
    // the label stays on the week the dialog opened with while the rule is
    // rebuilt for the week the user moved it to.
    const w = dialog({
      event: event({
        rrule: 'FREQ=MONTHLY',
        seriesUid: undefined,
        allDay: true,
        start: new Date(2026, 2, 10),
        end: new Date(2026, 2, 11)
      })
    })
    expect(monthly(w)).toContain('2nd Tue')

    await fill(w, 'Start', '2026-03-17')

    expect(monthly(w)).toContain('3rd Tue')
  })
})

describe('the numbers the form starts on', () => {
  it('gives a new event an hour', async () => {
    // What the dialog is opened with when no slot was dragged - the toolbar
    // button, or the keyboard. A zero-length event is one the grid cannot draw.
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await save(w)

    const p = payload(w, 'save')
    expect(p.end.getTime() - p.start.getTime()).toBe(60 * 60 * 1000)
  })

  it('offers a count series ten occurrences, not one', async () => {
    // Found by its options: its <label> starts with "End", which is also the
    // start of the End date field, and `field` takes the first match.
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await field(w, 'Repeat').setValue('DAILY')
    const ends = w
      .findAll('select')
      .find((sel) => sel.findAll('option').some((o) => o.text() === 'After'))!
    await ends.setValue('COUNT')
    await save(w)

    expect(payload(w, 'save').rrule).toBe('FREQ=DAILY;COUNT=10')
  })

  it('never writes an interval below one', async () => {
    // min="1" is the browser's business and does not bind what the model holds:
    // cleared or stepped down, the field reaches the rule as 0, and INTERVAL=0
    // is not a rule any server accepts. Two things stop it - the clamp here and
    // the `> 1` in buildRrule - and measured, this is the only test that covers
    // the pair end to end: breaking both at once fails here and nowhere else.
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await field(w, 'Repeat').setValue('DAILY')
    await w.find('.repeat-interval input[type=number]').setValue('0')
    await save(w)

    expect(payload(w, 'save').rrule).toBe('FREQ=DAILY')
  })
})

// Issue #236: the recurrence controls themselves. Their labels were asserted
// (above) and the controls were never operated by any test, so what the user
// picks and what gets written were never connected.

describe('picking how a monthly series repeats', () => {
  /** A monthly event on Tuesday the 10th, the 2nd Tuesday of March 2026. */
  function monthlyDialog() {
    return dialog({
      event: event({
        rrule: 'FREQ=MONTHLY',
        seriesUid: undefined,
        start: new Date(2026, 2, 10, 9, 0),
        end: new Date(2026, 2, 10, 10, 0)
      })
    })
  }

  const radio = (w: VueWrapper, value: string) => w.find(`.repeat-monthly input[value=${value}]`)

  it('writes the weekday rule when the user picks "On the 2nd Tue"', async () => {
    // The two radios are the whole choice: "the 10th of every month" and "the
    // second Tuesday of every month" are different dates in most months, and
    // picking one has to be what reaches the server.
    const w = monthlyDialog()

    await radio(w, 'NTHWEEKDAY').setValue()
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    expect(rrule).toContain('BYDAY=2TU')
    expect(rrule).not.toContain('BYMONTHDAY')
  })

  it('goes back to the day of the month when the user picks it back', async () => {
    // Going back has to be a real change, not a no-op: the dialog opens on
    // DAYOFMONTH, so a radio that only works in one direction looks right
    // until somebody changes their mind.
    //
    // Measured: "on day 10" is written as a plain FREQ=MONTHLY, with no
    // BYMONTHDAY - the day comes from DTSTART, which is what the RFC says a
    // monthly rule without BYMONTHDAY means. So what this asserts is the
    // absence of the weekday rule, which is the whole difference.
    const w = monthlyDialog()

    await radio(w, 'NTHWEEKDAY').setValue()
    await radio(w, 'DAYOFMONTH').setValue()
    await save(w)

    expect(payload(w, 'update').rrule).toBe('FREQ=MONTHLY')
  })

  it('counts a pick as touching the recurrence', async () => {
    // A rule the form cannot express is kept as the server sent it unless the
    // user edited the recurrence. Picking a radio is editing it: not marked,
    // the choice is built and then thrown away in favour of the original rule.
    const w = dialog({
      event: event({
        rrule: 'FREQ=MONTHLY;BYSETPOS=2;BYDAY=TU,WE',
        seriesUid: undefined,
        start: new Date(2026, 2, 10, 9, 0),
        end: new Date(2026, 2, 10, 10, 0)
      })
    })

    await radio(w, 'NTHWEEKDAY').setValue()
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    expect(rrule).toContain('BYDAY=2TU')
    expect(rrule).not.toContain('BYSETPOS')
  })
})

describe('picking which weekdays a weekly series falls on', () => {
  const day = (w: VueWrapper, code: string) => w.find(`.repeat-days input[value=${code}]`)

  async function weekly() {
    const w = dialog({
      event: event({
        rrule: 'FREQ=WEEKLY',
        seriesUid: undefined,
        start: new Date(2026, 2, 10, 9, 0),
        end: new Date(2026, 2, 10, 10, 0)
      })
    })
    return w
  }

  it('writes every day the user ticked', async () => {
    // Ticking Monday and Wednesday on a Tuesday series is three days a week,
    // not one: dropped, the series stays on the day it already had and the
    // boxes the user ticked are still ticked on screen.
    const w = await weekly()

    await day(w, 'MO').setValue(true)
    await day(w, 'WE').setValue(true)
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    expect(rrule).toContain('FREQ=WEEKLY')
    expect(rrule).toContain('BYDAY=MO,WE')
  })

  it('drops a day the user unticked', async () => {
    // The other direction, and the one that loses appointments rather than
    // inventing them: unticked and still written, the series keeps meeting on
    // a day the user has just said it does not.
    const w = await weekly()
    await day(w, 'MO').setValue(true)
    await day(w, 'WE').setValue(true)

    await day(w, 'MO').setValue(false)
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    expect(rrule).toContain('BYDAY=WE')
    expect(rrule).not.toContain('MO')
  })

  it('falls back to the starting day when every box is unticked', async () => {
    // BYDAY= with nothing after it is not a rule. Measured: with no box ticked
    // the day of DTSTART is written instead - Tuesday here - so the series
    // still means something, and the field cannot be emptied into a rule the
    // server rejects.
    const w = await weekly()
    await day(w, 'MO').setValue(true)

    await day(w, 'MO').setValue(false)
    await save(w)

    expect(payload(w, 'update').rrule).toBe('FREQ=WEEKLY;BYDAY=TU')
  })
})

describe('saying when a series stops', () => {
  async function counted() {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await field(w, 'Repeat').setValue('DAILY')
    const ends = w
      .findAll('select')
      .find((sel) => sel.findAll('option').some((o) => o.text() === 'After'))!
    return { w, ends }
  }

  it('writes the number of occurrences the user typed', async () => {
    // The field defaults to 10 and the only test there was accepted that
    // default, so a field that ignores what is typed into it passed: the
    // series the user asked to stop after 3 runs ten times.
    const { w, ends } = await counted()
    await ends.setValue('COUNT')

    await w.find('.repeat-end input[type=number]').setValue('3')
    await save(w)

    expect(payload(w, 'save').rrule).toBe('FREQ=DAILY;COUNT=3')
  })

  it('writes the date the user picked to stop on', async () => {
    // The UNTIL field starts empty, so nothing was written from it before and
    // the rule came out as a series with no end at all - the opposite of what
    // the user asked for.
    const { w, ends } = await counted()
    await ends.setValue('UNTIL')

    await w.find('.repeat-end input[type=date]').setValue('2026-06-30')
    await save(w)

    const rrule = payload(w, 'save').rrule as string
    expect(rrule).toContain('FREQ=DAILY')
    expect(rrule).toContain('UNTIL=20260630')
  })
})

describe('recurrence the dialog cannot express', () => {
  // The repeat controls model a subset of RRULE. A rule using anything else
  // has to survive an edit untouched, or opening an event to fix a typo in its
  // title quietly rewrites when it happens - and the user is never told.
  const EXOTIC = 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'

  it('writes the original rule back when the recurrence was not touched', async () => {
    const w = dialog({ event: event({ rrule: EXOTIC, seriesUid: undefined }) })
    await fill(w, 'Title', 'Payday')
    await save(w)

    expect(payload(w, 'update').rrule).toBe(EXOTIC)
  })

  it('replaces it once the user changes the recurrence on purpose', async () => {
    const w = dialog({ event: event({ rrule: EXOTIC, seriesUid: undefined }) })
    await field(w, 'Repeat').setValue('WEEKLY')
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    // The user asked for weekly, so the exotic parts go: keeping them would
    // mean the control did nothing, which is worse than losing them.
    expect(rrule).toContain('FREQ=WEEKLY')
    expect(rrule).not.toContain('BYSETPOS')
  })

  it('rebuilds a rule it can express even when the user only edited the title', async () => {
    // Nothing is preserved here because nothing would be lost: the form can
    // say this rule in full, so round-tripping it through the controls is
    // not a rewrite.
    const w = dialog({ event: event({ rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', seriesUid: undefined }) })
    await fill(w, 'Title', 'Standup renamed')
    await save(w)

    const rrule = payload(w, 'update').rrule as string
    expect(rrule).toContain('FREQ=WEEKLY')
    expect(rrule).toContain('MO')
    expect(rrule).toContain('WE')
  })

  it('does not invent a rule for an event that never had one', async () => {
    const w = dialog({ event: event() })
    await fill(w, 'Title', 'Still one-off')
    await save(w)
    expect(payload(w, 'update').rrule).toBeUndefined()
  })

  it('drops the rule when the user turns repeating off', async () => {
    const w = dialog({ event: event({ rrule: 'FREQ=WEEKLY;BYDAY=MO', seriesUid: undefined }) })
    await field(w, 'Repeat').setValue('NONE')
    await save(w)
    expect(payload(w, 'update').rrule).toBeUndefined()
  })
})

describe('reminders', () => {
  it('sends no reminder as absent, not as zero', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await save(w)
    // 0 is a legitimate offset meaning "at the time of the event", so the two
    // cannot share a representation.
    expect(payload(w, 'save').reminderMinutes).toBeUndefined()
  })

  it('sends the chosen offset as a number, not the string the select holds', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await field(w, 'Reminder').setValue('60')
    await save(w)
    expect(payload(w, 'save').reminderMinutes).toBe(60)
  })

  it('tells "at event time" apart from "no reminder"', async () => {
    // The pair the select stores as '0' and 'none'. They are one keystroke
    // apart in the markup and mean opposite things, and `0` is falsy, which is
    // how this kind of field ends up dropping the alarm it was asked for.
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await field(w, 'Reminder').setValue('0')
    await save(w)
    expect(payload(w, 'save').reminderMinutes).toBe(0)
  })

  it.each([
    ['an offset the select offers', 10, '10'],
    ['the zero that means "at event time"', 0, '0']
  ])(
    'opens on %s and hands it back when something else is edited',
    async (_what, minutes, shown) => {
      // Measured in #149: deleting the line of `initialReminder()` that preloads
      // the stored offset passed all 1050 tests, and `none` is not inert on the
      // way out - `reminderMinutesValue()` returns undefined and mergeIcs removes
      // every alarm it owns for that. So without this, renaming an event would
      // silently delete the reminder the user set.
      //
      // The three tests above drive the reminder the other way, choosing a value
      // in a fresh dialog. This is the read path, which nothing exercised: what
      // the select opens on, and what leaves when the user never touches it.
      const w = dialog({ event: event({ reminderMinutes: minutes }) })

      expect((field(w, 'Reminder').element as HTMLSelectElement).value).toBe(shown)

      await fill(w, 'Title', 'Renamed')
      await save(w)
      expect(payload(w, 'update').reminderMinutes).toBe(minutes)
    }
  )

  it('keeps an alarm it cannot represent instead of deleting it', async () => {
    // An alarm the dialog has no control for - a second one, an absolute
    // trigger, an email action. Saving must not be a way to lose it.
    const w = dialog({ event: event({ foreignAlarm: true }) })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    const updated = payload(w, 'update')
    expect(updated.foreignAlarm).toBe(true)
    expect(updated.reminderMinutes).toBeUndefined()
  })

  it('lets the user replace that alarm with one the dialog does own', async () => {
    const w = dialog({ event: event({ foreignAlarm: true }) })
    await field(w, 'Reminder').setValue('10')
    await save(w)

    const updated = payload(w, 'update')
    expect(updated.reminderMinutes).toBe(10)
    expect(updated.foreignAlarm).toBeUndefined()
  })
})

describe('what it looks like when it opens', () => {
  it('says which of the two things it is doing', () => {
    expect(dialog().find('h2').text()).toBe('New Event')
    expect(dialog({ event: event() }).find('h2').text()).toBe('Edit Event')
  })

  it('arrives filled in with the event it was handed', () => {
    const w = dialog({
      event: event({ title: 'Team standup', location: 'Room 4', description: 'Daily sync' })
    })
    // Anything missing here is a field the user has to retype to keep, which
    // is how an edit quietly becomes a deletion.
    expect((field(w, 'Title').element as HTMLInputElement).value).toBe('Team standup')
    expect((field(w, 'Location').element as HTMLInputElement).value).toBe('Room 4')
    expect((field(w, 'Description').element as HTMLTextAreaElement).value).toBe('Daily sync')
  })

  it('offers nothing to delete for an event that does not exist yet', () => {
    expect(() => button(dialog(), 'Delete')).toThrow()
  })
})

describe('the ways out of the dialog', () => {
  it('closes on Escape', async () => {
    // useDialogA11y has tests of its own; the wiring to the close emit had
    // none, and a callback that goes nowhere leaves the only keyboard way out
    // of a modal dead while the markup still looks right.
    const w = dialog()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await w.vm.$nextTick()

    expect(fired(w)).toEqual(['close'])
  })
})

// Issue #236: leaving the dialog without writing anything. Both ways out were
// executed by no test, which is how a dialog that cannot be closed would pass.

describe('closing without saving', () => {
  it('closes when the user clicks the backdrop', async () => {
    const w = dialog({ event: event() })

    await w.find('.event-dialog-overlay').trigger('click')

    expect(fired(w)).toEqual(['close'])
  })

  it('stays open when the click lands inside the dialog', async () => {
    // What `@click.self` is for. Without it, every click on a label, a field or
    // the Save button bubbles to the overlay and closes the dialog mid-edit.
    const w = dialog({ event: event() })

    await w.find('.event-dialog').trigger('click')

    expect(fired(w)).toEqual([])
  })

  it('closes on Cancel and writes nothing', async () => {
    // Asserted on the whole list of events rather than on `close` alone: a
    // Cancel that saves first is the one failure the user cannot undo.
    const w = dialog({ event: event() })
    await fill(w, 'Title', 'Renamed')

    await button(w, 'Cancel').trigger('click')

    expect(fired(w)).toEqual(['close'])
  })
})

describe('an event that belongs to a series', () => {
  // Writing one occurrence, the rest of the series, or all of it are three
  // different operations on the server. The dialog must not guess which.
  const SERIES = () => event({ seriesUid: 'series-1', rrule: 'FREQ=WEEKLY;BYDAY=MO' })

  /** The scope question, driven through its contract rather than its markup. */
  function scope(w: VueWrapper) {
    const child = w.findComponent({ name: 'ScopeDialog' })
    expect(child.exists(), 'the scope question was never asked').toBe(true)
    return child
  }

  it('asks before writing anything at all', async () => {
    const w = dialog({ event: SERIES() })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    expect(fired(w)).toEqual([])
    expect(
      scope(w)
        .props('options')
        .map((o: any) => o.id)
    ).toEqual(['this', 'following', 'all'])
    // The form's own actions are replaced by the question, so there is no
    // second Save behind it to press. The Save still on screen is the scope
    // question's confirm button, which is what `confirmLabel` is for.
    expect(w.find('.actions').exists()).toBe(false)
    expect(scope(w).props('confirmLabel')).toBe('Save')
  })

  it('maps each answer to its own event', async () => {
    for (const [answer, expected] of [
      ['this', 'update-instance'],
      ['following', 'update-following'],
      ['all', 'update']
    ] as const) {
      const w = dialog({ event: SERIES() })
      await fill(w, 'Title', 'Renamed')
      await save(w)
      await scope(w).vm.$emit('confirm', answer)

      expect(payload(w, expected).title).toBe('Renamed')
      expect(fired(w)).toEqual([expected])
    }
  })

  it('writes nothing when the question is dismissed', async () => {
    const w = dialog({ event: SERIES() })
    await fill(w, 'Title', 'Renamed')
    await save(w)
    await scope(w).vm.$emit('cancel')

    expect(fired(w)).toEqual([])
    // And the form comes back, rather than leaving the user with no way out.
    expect(w.findAll('button').map((b) => b.text().trim())).toContain('Save')
  })

  it('does not even ask when the form is not valid', async () => {
    // The order matters: validation runs before the question, so a user with
    // an empty title is told what is wrong instead of being asked a scope
    // question whose every answer would be refused anyway.
    const w = dialog({ event: SERIES() })
    await fill(w, 'Title', '   ')
    await save(w)

    expect(w.findComponent({ name: 'ScopeDialog' }).exists()).toBe(false)
    expect(fired(w)).toEqual([])
    expect(w.text()).toContain('Title is required.')
  })

  it('writes nothing when the form stopped being valid behind the question', async () => {
    // Measured as never taken (#236): validation runs again when the answer
    // comes back, not only before the question. The focus trap means a user
    // cannot reach the fields while the question is up, so this is a second
    // line - but it is the line that decides what happens if anything ever gets
    // between the two, and an invalid form reaching the ICS builder is #83.
    const w = dialog({ event: SERIES() })
    await fill(w, 'Title', 'Renamed')
    await save(w)
    await fill(w, 'Title', '   ')

    await scope(w).vm.$emit('confirm', 'all')

    expect(fired(w)).toEqual([])
    expect(w.text()).toContain('Title is required.')
  })

  it('asks the same question for a delete, and routes it to the delete events', async () => {
    for (const [answer, expected] of [
      ['this', 'delete-occurrence'],
      ['following', 'delete-following'],
      ['all', 'delete']
    ] as const) {
      const w = dialog({ event: SERIES() })
      await button(w, 'Delete').trigger('click')
      await scope(w).vm.$emit('confirm', answer)

      expect(payload(w, expected).uid).toBe('uid-1')
      expect(fired(w)).toEqual([expected])
    }
  })

  it('is titled, asked and labelled for the operation it is in front of', async () => {
    // The three answers are mapped correctly and nothing asserted the words
    // around them. A delete titled "Save changes", asking which events the
    // change should apply to, confirmed with a Save button - in front of an
    // irreversible operation on a whole series - is #105 again.
    const deleting = dialog({ event: SERIES() })
    await button(deleting, 'Delete').trigger('click')
    const del = scope(deleting)

    expect(del.props('title')).toBe('Delete events')
    expect(del.props('question')).toBe('Which events do you want to delete?')
    expect(del.props('confirmLabel')).toBe('Delete')

    const saving = dialog({ event: SERIES() })
    await fill(saving, 'Title', 'Renamed')
    await save(saving)
    const sav = scope(saving)

    expect(sav.props('title')).toBe('Save changes')
    expect(sav.props('question')).toBe('Which events should the change apply to?')
    expect(sav.props('confirmLabel')).toBe('Save')
  })

  it('takes the question away once it has been answered', async () => {
    // Left on screen over a dialog that has already written, the next click
    // answers a question about an event that is no longer being edited.
    const w = dialog({ event: SERIES() })
    await fill(w, 'Title', 'Renamed')
    await save(w)
    await scope(w).vm.$emit('confirm', 'all')

    expect(w.findComponent({ name: 'ScopeDialog' }).exists()).toBe(false)
    expect(fired(w)).toEqual(['update'])
  })

  it('describes each answer in the words of what it is about to do', async () => {
    const saving = dialog({ event: SERIES() })
    await fill(saving, 'Title', 'Renamed')
    await save(saving)
    const savingHints = saving
      .findComponent({ name: 'ScopeDialog' })
      .props('options')
      .map((o: any) => o.hint)

    const deleting = dialog({ event: SERIES() })
    await button(deleting, 'Delete').trigger('click')
    const deletingHints = deleting
      .findComponent({ name: 'ScopeDialog' })
      .props('options')
      .map((o: any) => o.hint)

    // The question said "Which events do you want to delete?" over three hints
    // that all said the series "changes" (#105). It is the most destructive
    // confirmation in this dialog, and the word for what happens was in none of
    // them.
    expect(savingHints.every((h: string) => h.includes('change'))).toBe(true)
    expect(deletingHints.every((h: string) => h.includes('deleted'))).toBe(true)
    expect(deletingHints[2]).toBe('The whole series is deleted, earlier events included.')
  })

  it('writes nothing for an answer that was never offered', async () => {
    // Unreachable through the UI: the dialog only emits the ids it was given.
    // It is a test because the fallthrough used to be the widest answer there
    // is, so a fourth option added later deleted a series by default (#106).
    for (const mode of ['save', 'delete'] as const) {
      const w = dialog({ event: SERIES() })
      if (mode === 'save') {
        await fill(w, 'Title', 'Renamed')
        await save(w)
      } else {
        await button(w, 'Delete').trigger('click')
      }
      await scope(w).vm.$emit('confirm', 'everything-everywhere')

      expect(fired(w), `${mode} should write nothing`).toEqual([])
    }
  })

  it('forgets a pending question when the dialog is handed another event', async () => {
    // The dialog is reused rather than remounted, so a question left open
    // would greet the next event with the previous one's decision pending.
    const w = dialog({ event: SERIES() })
    await save(w)
    expect(scope(w).exists()).toBe(true)

    await w.setProps({ event: event({ uid: 'uid-2', seriesUid: 'series-2' }) })
    expect(w.findComponent({ name: 'ScopeDialog' }).exists()).toBe(false)
  })

  it('does not offer a reminder it would silently drop', () => {
    // The series helpers own title, description and location and leave VALARM
    // and ATTENDEE alone, so offering those controls here would be a lie.
    const w = dialog({ event: SERIES() })
    expect(() => field(w, 'Reminder')).toThrow()
  })
})

// Issue #236: the organizer line, rendered by no test. It is read-only - the
// server exposes no calendar-user-address for this app, so it cannot set one -
// which makes it the one thing in the dialog that is only ever shown.

describe('a dialog opened before the calendars are known', () => {
  it('selects nothing and refuses to save until one is picked', async () => {
    // The list arrives from a load that can still be in flight, and the dialog
    // is opened on a grid that is already drawn. With nothing to select, the
    // fallback chain ends in an empty href - and an event written to an empty
    // href goes nowhere, so the save has to stop here rather than at the server.
    const w = mountWithGettext(EventDialog, {
      calendars: [],
      activeCalendarHref: null,
      event: event()
    })
    await fill(w, 'Title', 'Standup')

    await save(w)

    expect(fired(w)).toEqual([])
    expect(w.text()).toContain('Please select a calendar.')
  })
})

describe('who organised the event', () => {
  it('shows the name and the address behind it', async () => {
    // Both, because they answer different questions: the name is who it is, and
    // the address is which of two people with the same name.
    const w = dialog({
      event: event({ organizer: { email: 'mailto:ana@example.org', cn: 'Ana Ruiz' } })
    })

    const line = w.find('.organizer')
    expect(line.exists()).toBe(true)
    expect(line.text()).toContain('Ana Ruiz')
    expect(line.text()).toContain('<ana@example.org>')
  })

  it('shows the address alone when there is no name', async () => {
    // Not every ICS carries a CN. Shown as an empty name, the line reads
    // "Organizer:" and nothing else, which is worse than no line at all.
    const w = dialog({ event: event({ organizer: { email: 'mailto:ana@example.org' } }) })

    const line = w.find('.organizer')
    expect(line.text()).toContain('ana@example.org')
    // Without the scheme: mailto: is how CalDAV writes an address and not how
    // anybody reads one. Asserted here rather than on the event with a name,
    // where the name is what gets shown and this expression is never read.
    expect(line.text()).not.toContain('mailto:')
    // And no empty angle brackets where the address would have been repeated.
    expect(line.text()).not.toContain('<')
  })

  it('leaves the line out when the event has no organizer', async () => {
    const w = dialog({ event: event() })

    expect(w.find('.organizer').exists()).toBe(false)
  })
})

describe('guests', () => {
  /** The guest inputs, which live outside a <label>. */
  function guests(w: VueWrapper) {
    return w.findAll('.attendee-row input')
  }

  it('wraps a bare address back into the URI the ICS needs', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await button(w, '+ Add guest').trigger('click')
    await guests(w)[0].setValue('ada@example.org')
    await save(w)

    // CAL-ADDRESS must be a URI (RFC 5545 §3.3.3); the input edits the bare
    // address because that is what a user types.
    expect(payload(w, 'save').attendees).toEqual([{ email: 'mailto:ada@example.org' }])
  })

  it('shows a status and a role it has no word for as they came', async () => {
    // The badge is the only place either value is shown. Blanked, a guest whose
    // status the app cannot name looks like a guest with no status at all,
    // which is a different thing from "declined" or "completed".
    const w = dialog({
      event: event({
        attendees: [{ email: 'mailto:ada@example.org', partstat: 'COMPLETED', role: 'X-WEIRD' }]
      })
    })

    expect(w.findAll('.attendee-badge').map((b) => b.text())).toEqual(['COMPLETED', 'X-WEIRD'])
  })

  it('marks a guest that is not a person', async () => {
    // A room, a resource or a group is a guest the user cannot chase for an
    // answer, and CUTYPE is the only thing that says so. Measured as never
    // rendered (#236): without the badge a meeting room reads as somebody who
    // has not replied yet.
    const w = dialog({
      event: event({
        attendees: [{ email: 'mailto:room-3@example.org', cutype: 'ROOM' }]
      })
    })

    expect(w.findAll('.attendee-badge').map((b) => b.text())).toEqual(['ROOM'])
  })

  it('says nothing extra about an ordinary guest', async () => {
    // INDIVIDUAL is the default CUTYPE and every plain guest carries it, so a
    // badge on it would put the word "INDIVIDUAL" next to every name in the
    // list.
    const w = dialog({
      event: event({
        attendees: [{ email: 'mailto:ada@example.org', cutype: 'INDIVIDUAL' }]
      })
    })

    expect(w.findAll('.attendee-badge')).toHaveLength(0)
  })

  it('shows a stored address without the scheme, and writes it back with it', async () => {
    const w = dialog({
      event: event({
        attendees: [{ email: 'mailto:ada@example.org', cn: 'Ada', partstat: 'ACCEPTED' }]
      })
    })
    expect((guests(w)[0].element as HTMLInputElement).value).toBe('ada@example.org')

    await save(w)
    // Everything except the address passes through: the dialog does not own
    // the participation status, and rewriting it would discard an answer.
    expect(payload(w, 'update').attendees).toEqual([
      { email: 'mailto:ada@example.org', cn: 'Ada', partstat: 'ACCEPTED' }
    ])
  })

  it('drops a row left empty instead of writing a bare mailto:', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Standup')
    await button(w, '+ Add guest').trigger('click')
    await button(w, '+ Add guest').trigger('click')
    await guests(w)[0].setValue('ada@example.org')
    await save(w)

    expect(payload(w, 'save').attendees).toEqual([{ email: 'mailto:ada@example.org' }])
  })

  it('removes the row the user asked to remove, not the last one', async () => {
    const w = dialog({
      event: event({
        attendees: [
          { email: 'mailto:one@example.org' },
          { email: 'mailto:two@example.org' },
          { email: 'mailto:three@example.org' }
        ]
      })
    })
    // The remove buttons are keyed by index inside a v-for, which is where an
    // off-by-one takes out the wrong guest.
    await w.findAll('.btn-attendee-remove')[1].trigger('click')
    await save(w)

    expect(payload(w, 'update').attendees).toEqual([
      { email: 'mailto:one@example.org' },
      { email: 'mailto:three@example.org' }
    ])
  })

  it('cannot be edited on a series, because the series helpers leave it alone', () => {
    const w = dialog({
      event: event({ seriesUid: 's-1', attendees: [{ email: 'mailto:ada@example.org' }] })
    })
    expect((guests(w)[0].element as HTMLInputElement).disabled).toBe(true)
    expect(w.find('.btn-add-attendee').exists()).toBe(false)
    expect(w.find('.btn-attendee-remove').exists()).toBe(false)
  })
})

describe('what it refuses to write', () => {
  const cases: [string, (w: VueWrapper) => Promise<void>, string][] = [
    [
      'a title of nothing but spaces',
      async (w) => {
        await fill(w, 'Title', '   ')
      },
      'Title is required.'
    ],
    [
      'an end before the start',
      async (w) => {
        await fill(w, 'Title', 'Standup')
        await fill(w, 'Start', '2026-03-10T10:00')
        await fill(w, 'End', '2026-03-10T09:00')
      },
      'End must be after start.'
    ],
    [
      'a date field left empty',
      async (w) => {
        await fill(w, 'Title', 'Standup')
        await fill(w, 'End', '')
      },
      'Please enter a valid date and time.'
    ]
  ]

  for (const [name, setup, message] of cases) {
    it(`says why, and emits nothing, for ${name}`, async () => {
      const w = dialog()
      await setup(w)
      await save(w)

      expect(fired(w)).toEqual([])
      // An empty field yields an Invalid Date, which compares false against
      // everything, so comparing the two dates alone used to let it through.
      expect(w.find('.error-msg').text()).toBe(message)
    })
  }

  it('says why, and emits nothing, when the account has no calendar to write to', async () => {
    // Not in the table above because it is the props that are wrong, not the
    // form. Measured: without the guard the dialog emits a save whose
    // calendarHref is '', which is a write with nowhere to go.
    const w = mountWithGettext(EventDialog, { calendars: [], activeCalendarHref: null })
    await fill(w, 'Title', 'Standup')
    await save(w)

    expect(fired(w)).toEqual([])
    expect(w.find('.error-msg').text()).toBe('Please select a calendar.')
  })

  it('clears the complaint once the form is fixed', async () => {
    const w = dialog()
    await save(w)
    expect(w.find('.error-msg').exists()).toBe(true)

    await fill(w, 'Title', 'Standup')
    await save(w)
    expect(w.find('.error-msg').exists()).toBe(false)
    expect(fired(w)).toEqual(['save'])
  })
})

describe('editing an existing event', () => {
  // The dialog builds its payload twice, in two different functions: once for
  // a new event and once for an edit. The rules have to hold in both, and a
  // test that only drives one of them says nothing about the other - which is
  // how these two came to be written (the mutation sweep for #93 survived on
  // the edit path while passing on the create path).
  it('trims the title here too', async () => {
    const w = dialog({ event: event() })
    await fill(w, 'Title', '  Renamed  ')
    await save(w)
    expect(payload(w, 'update').title).toBe('Renamed')
  })

  it('omits text the user emptied instead of writing an empty property', async () => {
    const w = dialog({ event: event({ location: 'Room 2', description: 'Notes' }) })
    await fill(w, 'Location', '')
    await fill(w, 'Description', '')
    await save(w)

    const updated = payload(w, 'update')
    expect(updated.location).toBeUndefined()
    expect(updated.description).toBeUndefined()
  })

  it('carries the identity the server needs to match the write', async () => {
    const w = dialog({ event: event() })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    const updated = payload(w, 'update')
    // etag is what makes the write conditional; losing it turns a safe update
    // into a blind overwrite.
    expect(updated.uid).toBe('uid-1')
    expect(updated.etag).toBe('"etag-1"')
  })
})

describe('which calendar the dialog opens on', () => {
  it("falls back when the event's own calendar is no longer in the list", async () => {
    // A calendar can be deleted or unshared while an event from it is still
    // drawn. Measured: the select falls back to the active calendar, and with
    // no active one, to the first. Without the fallbacks it opens on nothing
    // and the save is refused on a form the user never touched.
    const GONE = event({ calendarHref: '/remote.php/dav/calendars/u/deleted/event.ics' })

    const withActive = dialog({ event: GONE })
    expect((field(withActive, 'Calendar').element as HTMLSelectElement).value).toBe(TWO)

    const withoutActive = mountWithGettext(EventDialog, {
      calendars: CALENDARS,
      activeCalendarHref: null,
      event: GONE
    })
    expect((field(withoutActive, 'Calendar').element as HTMLSelectElement).value).toBe(ONE)
  })
})

describe('moving an event to another calendar', () => {
  it('builds a fresh file name and keeps the UID the series is identified by', async () => {
    const w = dialog({ event: event() })
    await field(w, 'Calendar').setValue(TWO)
    await save(w)

    const updated = payload(w, 'update')
    // A fresh UUID for the path, the stored UID untouched: the two are not the
    // same thing, and putting the UID in the path leaks it into the URL.
    expect(updated.calendarHref).toBe(TWO.replace(/\/$/, '') + '/fixed-uuid.ics')
    expect(updated.uid).toBe('uid-1')
  })

  it('leaves the href alone when the calendar did not change', async () => {
    const w = dialog({ event: event() })
    await fill(w, 'Title', 'Renamed')
    await save(w)
    expect(payload(w, 'update').calendarHref).toBe(ONE + 'event.ics')
  })

  it('refuses to move a recurring event, and says so', async () => {
    const w = dialog({ event: event({ seriesUid: 'series-1' }) })
    await field(w, 'Calendar').setValue(TWO)
    await save(w)
    await w.findComponent({ name: 'ScopeDialog' }).vm.$emit('confirm', 'all')

    expect(fired(w)).toEqual([])
    expect(w.text()).toContain('Moving recurring events between calendars is not supported.')
  })
})

describe('while the parent is writing', () => {
  it('disables every action rather than accepting a second submit', async () => {
    const w = dialog({ event: event(), saving: true })
    for (const label of ['Delete', 'Cancel']) {
      expect((button(w, label).element as HTMLButtonElement).disabled).toBe(true)
    }
    // The primary button says what is happening instead of inviting a retry.
    expect(w.find('button.primary').text()).toBe('Saving…')
    expect((w.find('button.primary').element as HTMLButtonElement).disabled).toBe(true)
  })
})
