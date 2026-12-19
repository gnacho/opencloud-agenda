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

  it('parses MONTHLY by last weekday (-1MO)', () => {
    const r = parseRrule('FREQ=MONTHLY;BYDAY=-1MO')
    expect(r.monthlyType).toBe('NTHWEEKDAY')
    expect(r.monthlyByday).toBe('-1MO')
  })

  it('parses YEARLY', () => {
    const r = parseRrule('FREQ=YEARLY')
    expect(r.freq).toBe('YEARLY')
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
