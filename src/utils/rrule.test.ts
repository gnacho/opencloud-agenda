import { describe, it, expect } from 'vitest'
import { parseRrule, buildRrule, getNthWeekday, resolveRrule, unmodelledRruleParts } from './rrule'

describe('parseRrule', () => {
  it('parses DAILY', () => {
    const r = parseRrule('FREQ=DAILY')
    expect(r.freq).toBe('DAILY')
    expect(r.endType).toBe('NEVER')
  })

  it('parses WEEKLY with weekdays', () => {
    const r = parseRrule('FREQ=WEEKLY;BYDAY=MO,WE,FR')
    expect(r.freq).toBe('WEEKLY')
    expect(r.days).toEqual(['MO', 'WE', 'FR'])
  })

  it('defaults interval to 1 when INTERVAL is absent', () => {
    expect(parseRrule('FREQ=WEEKLY;BYDAY=FR').interval).toBe(1)
  })

  it('parses INTERVAL (every 2 weeks on Friday)', () => {
    const r = parseRrule('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR')
    expect(r.freq).toBe('WEEKLY')
    expect(r.interval).toBe(2)
    expect(r.days).toEqual(['FR'])
  })

  it('parses MONTHLY by day-of-month', () => {
    const r = parseRrule('FREQ=MONTHLY')
    expect(r.freq).toBe('MONTHLY')
    expect(r.monthlyType).toBe('DAYOFMONTH')
  })

  it('parses MONTHLY by Nth weekday (1TU = 1st Tuesday)', () => {
    const r = parseRrule('FREQ=MONTHLY;BYDAY=1TU')
    expect(r.freq).toBe('MONTHLY')
    expect(r.monthlyType).toBe('NTHWEEKDAY')
    expect(r.monthlyByday).toBe('1TU')
    expect(r.days).toEqual([]) // not treated as plain BYDAY
  })

  it('reserves the Nth-weekday control for a monthly rule with exactly one', () => {
    // Two conditions decide which control the dialog preselects: the frequency
    // has to be MONTHLY and the BYDAY has to be a single Nth weekday, anchors
    // and all. Neither was watched here (#169). "Every Monday and the 2nd
    // Tuesday" and a yearly Nth weekday are both kept verbatim instead, because
    // the form cannot express either - but it still has to open on a control
    // that shows something true.
    expect(parseRrule('FREQ=MONTHLY;BYDAY=MO,2TU').monthlyType).toBe('DAYOFMONTH')
    expect(parseRrule('FREQ=YEARLY;BYDAY=2TU').monthlyType).toBe('DAYOFMONTH')
    expect(parseRrule('FREQ=MONTHLY;BYDAY=2TU').monthlyType).toBe('NTHWEEKDAY')
  })

  it('parses MONTHLY by last weekday (-1MO)', () => {
    const r = parseRrule('FREQ=MONTHLY;BYDAY=-1MO')
    expect(r.monthlyType).toBe('NTHWEEKDAY')
    expect(r.monthlyByday).toBe('-1MO')
  })

  it('parses YEARLY', () => {
    const r = parseRrule('FREQ=YEARLY')
    expect(r.freq).toBe('YEARLY')
  })

  it('refuses an illegal INTERVAL=0 rather than offering "every 0 weeks"', () => {
    // INTERVAL is ">= 1" per RFC 5545, but the rule comes from whatever server
    // or feed wrote it. Without the clamp the dialog would open on "every 0",
    // and saving it writes the same nonsense straight back (#169).
    expect(parseRrule('FREQ=WEEKLY;INTERVAL=0').interval).toBe(1)
  })

  it('reads a rule carrying both COUNT and UNTIL as a COUNT rule', () => {
    // Illegal per the RFC - "UNTIL and COUNT MUST NOT occur in the same recur" -
    // but a server can still send it, and the form has one control for both. The
    // order of the two branches is what decides which one the user sees, and
    // nothing pinned it (#169).
    const parsed = parseRrule('FREQ=WEEKLY;COUNT=3;UNTIL=20261020T000000Z')
    expect(parsed.endType).toBe('COUNT')
    expect(parsed.count).toBe(3)
  })

  it('starts the count control at 10, not at the one occurrence a NEVER rule has', () => {
    // A never-ending rule has no COUNT, so this is the number the dialog shows
    // the moment the user switches the end condition to "after N times". At 1 it
    // would offer to delete the series (#169).
    const parsed = parseRrule('FREQ=WEEKLY;BYDAY=MO')
    expect(parsed.endType).toBe('NEVER')
    expect(parsed.count).toBe(10)
  })

  it('parses COUNT end condition', () => {
    const r = parseRrule('FREQ=DAILY;COUNT=5')
    expect(r.endType).toBe('COUNT')
    expect(r.count).toBe(5)
  })

  it('parses UNTIL end condition', () => {
    const r = parseRrule('FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231')
    expect(r.endType).toBe('UNTIL')
    expect(r.until).toBe('2026-12-31')
  })
})

describe('buildRrule', () => {
  const monday = new Date('2026-04-06T09:00:00Z') // Monday

  it('returns undefined for NONE', () => {
    expect(
      buildRrule({
        freq: 'NONE',
        days: [],
        monthlyType: 'DAYOFMONTH',
        monthlyByday: '',
        endType: 'NEVER',
        count: 10,
        until: '',
        startDate: monday
      })
    ).toBeUndefined()
  })

  it('builds DAILY, never ending', () => {
    const r = buildRrule({
      freq: 'DAILY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=DAILY')
  })

  it('builds WEEKLY with explicit days', () => {
    const r = buildRrule({
      freq: 'WEEKLY',
      days: ['MO', 'WE'],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=WEEKLY;BYDAY=MO,WE')
  })

  it('builds WEEKLY with INTERVAL=2 (every 2 weeks on Friday)', () => {
    const r = buildRrule({
      freq: 'WEEKLY',
      interval: 2,
      days: ['FR'],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR')
  })

  it('omits INTERVAL when it is 1', () => {
    const r = buildRrule({
      freq: 'DAILY',
      interval: 1,
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=DAILY')
  })

  it('builds WEEKLY defaulting to start-date weekday when no days selected', () => {
    const r = buildRrule({
      freq: 'WEEKLY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=WEEKLY;BYDAY=MO')
  })

  it('builds MONTHLY by day-of-month', () => {
    const r = buildRrule({
      freq: 'MONTHLY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=MONTHLY')
  })

  it('builds MONTHLY by Nth weekday (1st Monday)', () => {
    const r = buildRrule({
      freq: 'MONTHLY',
      days: [],
      monthlyType: 'NTHWEEKDAY',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=MONTHLY;BYDAY=1MO')
  })

  it('builds YEARLY', () => {
    const r = buildRrule({
      freq: 'YEARLY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=YEARLY')
  })

  it('leaves the end condition off when the count field was emptied', () => {
    // `v-model.number` on an emptied input gives NaN, and a user typing over the
    // field passes through 0. Either one written as `COUNT=0` is a rule with no
    // occurrences at all, which ical.js expands to nothing: the event would
    // vanish from the calendar on save (#169).
    for (const count of [0, NaN]) {
      const r = buildRrule({
        freq: 'WEEKLY',
        days: ['MO'],
        monthlyType: 'DAYOFMONTH',
        monthlyByday: '',
        endType: 'COUNT',
        count,
        until: '',
        startDate: monday
      })
      expect(r).toBe('FREQ=WEEKLY;BYDAY=MO')
    }
  })

  it('appends COUNT', () => {
    const r = buildRrule({
      freq: 'DAILY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'COUNT',
      count: 7,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=DAILY;COUNT=7')
  })

  it('appends UNTIL as end-of-local-day so the last occurrence is not cut off', () => {
    // TZ is Europe/Berlin (CET, +1): local midnight of 2027-01-01 minus 1s
    // is 2026-12-31T22:59:59Z.
    const r = buildRrule({
      freq: 'WEEKLY',
      days: ['TU'],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'UNTIL',
      count: 10,
      until: '2026-12-31',
      startDate: monday
    })
    expect(r).toBe('FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231T225959Z')
  })

  it('writes UNTIL in local midnight-minus-1s, not UTC 23:59:59 (early-morning series)', () => {
    // Regression for the extra-day bug: with UNTIL=20261020T235959Z, a daily
    // 01:00 CEST occurrence on Oct 21 (= Oct 20 23:00Z) still fits inside the
    // range, so the series showed one day too many. Ending at local midnight
    // minus 1s (CEST, +2 -> 20261020T215959Z) excludes it.
    const r = buildRrule({
      freq: 'DAILY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'UNTIL',
      count: 10,
      until: '2026-10-20',
      startDate: monday
    })
    expect(r).toBe('FREQ=DAILY;UNTIL=20261020T215959Z')
  })

  it('writes UNTIL as a DATE for all-day events, matching the RFC and DTSTART', () => {
    const r = buildRrule({
      freq: 'DAILY',
      days: [],
      monthlyType: 'DAYOFMONTH',
      monthlyByday: '',
      endType: 'UNTIL',
      count: 10,
      until: '2026-10-20',
      startDate: monday,
      allDay: true
    })
    expect(r).toBe('FREQ=DAILY;UNTIL=20261020')
  })

  it('preserves existing monthlyByday (-1MO) instead of recalculating from startDate', () => {
    const r = buildRrule({
      freq: 'MONTHLY',
      days: [],
      monthlyType: 'NTHWEEKDAY',
      monthlyByday: '-1MO',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=MONTHLY;BYDAY=-1MO')
  })

  it('derives monthlyByday from startDate when monthlyByday is empty (new event)', () => {
    const r = buildRrule({
      freq: 'MONTHLY',
      days: [],
      monthlyType: 'NTHWEEKDAY',
      monthlyByday: '',
      endType: 'NEVER',
      count: 10,
      until: '',
      startDate: monday
    })
    expect(r).toBe('FREQ=MONTHLY;BYDAY=1MO')
  })

  it('roundtrips: parse → build gives equivalent rule', () => {
    const original = 'FREQ=WEEKLY;BYDAY=MO,FR;COUNT=10'
    const parsed = parseRrule(original)
    const rebuilt = buildRrule({ ...parsed, startDate: monday })
    expect(rebuilt).toBe(original)
  })

  it('roundtrips a biweekly rule without dropping INTERVAL', () => {
    const original = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR'
    const parsed = parseRrule(original)
    const rebuilt = buildRrule({ ...parsed, startDate: monday })
    expect(rebuilt).toBe(original)
  })
})

describe('getNthWeekday', () => {
  it('returns 1MO for first Monday of month', () => {
    expect(getNthWeekday(new Date('2026-04-06T00:00:00'))).toBe('1MO')
  })

  it('returns 2TU for second Tuesday of month', () => {
    expect(getNthWeekday(new Date('2026-04-14T00:00:00'))).toBe('2TU')
  })

  it('returns 1TU for April 7 2026 (1st Tuesday)', () => {
    expect(getNthWeekday(new Date('2026-04-07T00:00:00'))).toBe('1TU')
  })

  it('returns -1 (last) for the fifth occurrence of a weekday', () => {
    // 2026-05-30 is the 5th Saturday of May; a 6th occurrence cannot exist,
    // so -1 is exact and matches what other CalDAV clients write for the
    // last weekday of the month ("5SA" would almost never match anything).
    expect(getNthWeekday(new Date('2026-05-30T00:00:00'))).toBe('-1SA')
  })
})

describe('unmodelledRruleParts', () => {
  it('reports nothing for rules the dialog can represent', () => {
    expect(unmodelledRruleParts('FREQ=DAILY;INTERVAL=2;COUNT=10')).toEqual([])
    expect(unmodelledRruleParts('FREQ=WEEKLY;BYDAY=MO,WE')).toEqual([])
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYDAY=-1FR')).toEqual([])
    expect(unmodelledRruleParts('FREQ=YEARLY;UNTIL=20270101')).toEqual([])
  })

  it('reports the parts the form has no control for', () => {
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1')).toEqual(['BYSETPOS', 'BYDAY'])
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYMONTHDAY=15')).toEqual(['BYMONTHDAY'])
    expect(unmodelledRruleParts('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=21')).toEqual([
      'BYMONTHDAY',
      'BYMONTH'
    ])
    expect(unmodelledRruleParts('FREQ=WEEKLY;BYDAY=MO,WE;WKST=SU')).toEqual(['WKST'])
  })

  it('treats BYDAY as unmodelled outside a weekly list or a monthly nth weekday', () => {
    expect(unmodelledRruleParts('FREQ=YEARLY;BYDAY=MO')).toEqual(['BYDAY'])
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYDAY=MO,TU')).toEqual(['BYDAY'])
  })

  it('reports a monthly rule mixing plain days with an Nth weekday', () => {
    // The dialog knows a monthly rule by a single Nth weekday. "Every Monday and
    // the 2nd Tuesday" is neither that nor a weekly list, so it has to be kept
    // verbatim: rebuilding it from the form gives `BYDAY=2TU` and the Mondays
    // disappear. Only the anchors on the Nth-weekday regex tell the two apart
    // (#169).
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYDAY=MO,2TU')).toEqual(['BYDAY'])
    expect(unmodelledRruleParts('FREQ=MONTHLY;BYDAY=2TU')).toEqual([])
  })

  it('does not match a part name inside a value', () => {
    expect(unmodelledRruleParts('FREQ=DAILY;COUNT=5')).toEqual([])
  })
})

describe('resolveRrule', () => {
  // The bug: renaming an event rebuilt the rule from the form and dropped the
  // parts the form cannot read, changing when the series repeats.
  const unrepresentable = 'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1'

  it('keeps an unrepresentable rule when the recurrence was not touched', () => {
    expect(
      resolveRrule({ original: unrepresentable, rebuilt: 'FREQ=MONTHLY', recurrenceEdited: false })
    ).toBe(unrepresentable)
  })

  it('takes the rebuilt rule once the user edits the recurrence', () => {
    expect(
      resolveRrule({
        original: unrepresentable,
        rebuilt: 'FREQ=WEEKLY;BYDAY=MO',
        recurrenceEdited: true
      })
    ).toBe('FREQ=WEEKLY;BYDAY=MO')
  })

  it('rebuilds a representable rule so it follows the start date', () => {
    expect(
      resolveRrule({
        original: 'FREQ=MONTHLY;BYDAY=2TU',
        rebuilt: 'FREQ=MONTHLY;BYDAY=3WE',
        recurrenceEdited: false
      })
    ).toBe('FREQ=MONTHLY;BYDAY=3WE')
  })

  it('drops the rule when the user turns repetition off', () => {
    expect(
      resolveRrule({ original: unrepresentable, rebuilt: undefined, recurrenceEdited: true })
    ).toBeUndefined()
  })

  it('uses the rebuilt rule for a brand new event', () => {
    expect(
      resolveRrule({ original: undefined, rebuilt: 'FREQ=DAILY', recurrenceEdited: false })
    ).toBe('FREQ=DAILY')
  })
})

describe('a rule written in lower case', () => {
  // RFC 5545 section 3.1: "All names of properties, property parameters,
  // enumerated property values and property parameter values are
  // case-insensitive." ical.js expands such a rule, so the series draws fine;
  // only this path mangled it, and silently (#169). Every regex in the file was
  // case-sensitive except the unmodelled-parts scan, so a lowercase rule the
  // form can represent was parsed as FREQ=NONE, rebuilt as undefined, found to
  // carry no unmodelled parts - the BYDAY check never ran either - and written
  // back as no rule at all. Renaming the event deleted its recurrence.

  // What EventDialog does on a rename: parse the stored rule into the form,
  // rebuild it from the form on save, and let resolveRrule pick which one is
  // written back.
  const rename = (original: string) =>
    resolveRrule({
      original,
      rebuilt: buildRrule({ ...parseRrule(original), startDate: new Date(2026, 0, 5) }),
      recurrenceEdited: false
    })

  it.each([
    ['freq=weekly;byday=mo', 'FREQ=WEEKLY;BYDAY=MO'],
    ['freq=monthly;byday=2tu', 'FREQ=MONTHLY;BYDAY=2TU'],
    ['freq=daily;interval=2', 'FREQ=DAILY;INTERVAL=2'],
    ['freq=weekly;count=5', 'FREQ=WEEKLY;COUNT=5'],
    ['Freq=Yearly', 'FREQ=YEARLY']
  ])('survives a rename: %s', (lower, upper) => {
    expect(rename(lower)).toBe(rename(upper))
    expect(rename(lower)).not.toBeUndefined()
  })

  it('is read into the form exactly like its upper-case twin', () => {
    expect(parseRrule('freq=weekly;byday=mo,we')).toEqual(parseRrule('FREQ=WEEKLY;BYDAY=MO,WE'))
    expect(parseRrule('freq=monthly;byday=-1mo')).toEqual(parseRrule('FREQ=MONTHLY;BYDAY=-1MO'))
    expect(parseRrule('freq=weekly;until=20261020t000000z').until).toBe('2026-10-20')
  })

  it('gives the day names back in upper case, as the rule and DAY_NAMES spell them', () => {
    // The parsed days go straight back into the rebuilt rule and are compared
    // against DAY_NAMES, so lower-casing them anywhere would be a rule no other
    // client reads.
    expect(parseRrule('freq=weekly;byday=mo,we').days).toEqual(['MO', 'WE'])
    expect(parseRrule('freq=monthly;byday=2tu').monthlyByday).toBe('2TU')
  })

  it('is judged unrepresentable on the same grounds as its upper-case twin', () => {
    // Before the fix this was the one asymmetry that happened to work: the
    // unmodelled-parts scan already carried an `i` flag, so BYSETPOS was found
    // while the BYDAY check right below it was not.
    expect(unmodelledRruleParts('freq=monthly;bysetpos=-1;byday=fr')).toEqual(
      unmodelledRruleParts('FREQ=MONTHLY;BYSETPOS=-1;BYDAY=FR')
    )
    expect(unmodelledRruleParts('freq=monthly;byday=mo,2tu')).toEqual(['BYDAY'])
  })

  it('is kept verbatim when it cannot be represented, lower case and all', () => {
    // Rewriting the case of a rule the form cannot rebuild would be an edit the
    // user did not ask for, on a rule the RFC says means the same either way.
    expect(rename('freq=monthly;bysetpos=-1;byday=fr')).toBe('freq=monthly;bysetpos=-1;byday=fr')
  })
})
