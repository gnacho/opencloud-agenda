import { describe, it, expect, vi } from 'vitest'
import ICAL from 'ical.js'
import { withReportedZone } from '@/test-utils/zone'
import {
  userTimeZone,
  zoneOffsetMs,
  wallClockStamp,
  localCompact,
  buildVTimeZone
} from './timezone'

const HOUR_MS = 60 * 60 * 1000

function icsFor(zone: string, localStamp: string): string {
  return (
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//test//EN',
      ...buildVTimeZone(zone),
      'BEGIN:VEVENT',
      'UID:tz-roundtrip',
      'DTSTAMP:20260101T000000Z',
      `DTSTART;TZID=${zone}:${localStamp}`,
      `DTEND;TZID=${zone}:${localStamp}`,
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n') + '\r\n'
  )
}

// Same path the app uses: parse the resource, then read the start date back.
function startInstant(ics: string): number {
  const comp = new ICAL.Component(ICAL.parse(ics))
  const ev = new ICAL.Event(comp.getAllSubcomponents('vevent')[0])
  return ev.startDate.toJSDate().getTime()
}

// Local wall clock -> ICS -> ical.js must return the original instant. If the
// VTIMEZONE has a wrong offset or a wrong rule, the months around a DST switch
// come back shifted by an hour.
function roundTrip(zone: string, at: number): number {
  return startInstant(icsFor(zone, wallClockStamp(at + zoneOffsetMs(zone, at))))
}

describe('userTimeZone', () => {
  it('returns a zone the formatter accepts', () => {
    const zone = userTimeZone()
    expect(typeof zone).toBe('string')
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)).not.toThrow()
  })

  /**
   * An environment that answers the question badly. Only the no-argument call
   * is faked - the one this module asks for the device zone - because the check
   * underneath it builds a formatter with an explicit zone and has to keep
   * working for the answer to mean anything.
   */
  it('falls back to UTC when the environment reports no zone at all', () => {
    // Measured in #137: this is the one case the check below the guard does not
    // also catch, because `{ timeZone: undefined }` is a valid formatter - it
    // means the default zone - so nothing throws and the function hands back
    // `undefined` while declaring `: string`. That undefined then travels into
    // every TZID this app writes.
    expect(withReportedZone(undefined, userTimeZone)).toBe('UTC')
  })

  it('falls back to UTC for a zone the formatter cannot use', () => {
    // The empty string and a name no database has: both reach the guard the
    // other way round, through the formatter refusing them.
    expect(withReportedZone('', userTimeZone)).toBe('UTC')
    expect(withReportedZone('Nowhere/Nothing', userTimeZone)).toBe('UTC')
  })

  it('falls back to UTC when asking for the zone throws', () => {
    const real = Intl.DateTimeFormat as unknown as new (...args: unknown[]) => unknown
    vi.stubGlobal('Intl', {
      ...Intl,
      DateTimeFormat: function (this: unknown, ...args: unknown[]) {
        if (args.length === 0) throw new RangeError('no Intl here')
        return new real(...args)
      }
    })

    expect(userTimeZone()).toBe('UTC')
    vi.unstubAllGlobals()
  })
})

describe('zoneOffsetMs', () => {
  it('knows the two Berlin offsets', () => {
    expect(zoneOffsetMs('Europe/Berlin', Date.UTC(2026, 0, 15))).toBe(HOUR_MS)
    expect(zoneOffsetMs('Europe/Berlin', Date.UTC(2026, 6, 15))).toBe(2 * HOUR_MS)
  })

  it('handles a zone with no DST and one with a 30-minute shift', () => {
    expect(zoneOffsetMs('Asia/Kolkata', Date.UTC(2026, 0, 15))).toBe(330 * 60 * 1000)
    // Lord Howe moves by 30 minutes.
    expect(zoneOffsetMs('Australia/Lord_Howe', Date.UTC(2026, 6, 15))).toBe(
      (10 * 60 + 30) * 60 * 1000
    )
  })
})

describe('localCompact', () => {
  it('writes the wall clock of the zone, not UTC', () => {
    // 2026-01-15T12:00Z is 13:00 in Berlin (UTC+1).
    expect(localCompact('Europe/Berlin', Date.UTC(2026, 0, 15, 12))).toBe('20260115T130000')
  })
})

/** The DAYLIGHT/STANDARD blocks of a VTIMEZONE, with their offsets in minutes. */
function offsetBlocks(lines: string[]): { type: string; from: number; to: number }[] {
  const minutes = (o: string) =>
    (o.startsWith('-') ? -1 : 1) * (Number(o.slice(1, 3)) * 60 + Number(o.slice(3, 5)))
  const out: { type: string; from: number; to: number }[] = []
  let current: { type: string; from: number; to: number } | null = null
  for (const line of lines) {
    if (line === 'BEGIN:DAYLIGHT' || line === 'BEGIN:STANDARD') {
      current = { type: line.slice('BEGIN:'.length), from: 0, to: 0 }
    } else if (current && line.startsWith('TZOFFSETFROM:')) {
      current.from = minutes(line.slice('TZOFFSETFROM:'.length))
    } else if (current && line.startsWith('TZOFFSETTO:')) {
      current.to = minutes(line.slice('TZOFFSETTO:'.length))
    } else if (current && line.startsWith('END:')) {
      out.push(current)
      current = null
    }
  }
  return out
}

describe('buildVTimeZone', () => {
  it('wraps the zone and its offsets', () => {
    const lines = buildVTimeZone('Europe/Berlin', new Date(Date.UTC(2026, 3, 9)))
    expect(lines[0]).toBe('BEGIN:VTIMEZONE')
    expect(lines).toContain('TZID:Europe/Berlin')
    expect(lines).toContain('BEGIN:DAYLIGHT')
    expect(lines).toContain('BEGIN:STANDARD')
    expect(lines[lines.length - 1]).toBe('END:VTIMEZONE')
    expect(lines.filter((l) => l.startsWith('TZOFFSETTO:')).length).toBeGreaterThan(0)
  })

  it('emits a yearly rule for a zone with a stable pattern', () => {
    const lines = buildVTimeZone('Europe/Berlin', new Date(Date.UTC(2026, 3, 9)))
    // Last Sunday of March and October, so the definition does not expire.
    expect(lines).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU')
    expect(lines).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU')
  })

  it('emits a yearly rule for a zone that changes in the first week of a month', () => {
    // Berlin above changes on the *last* Sunday, so the shared candidate is the
    // negative one and the count from the start of the month never has to be
    // right. Measured in #161: turning `Math.ceil(day / 7)` into `Math.floor`
    // passed everything while New_York silently degraded to twelve spelled-out
    // components with no RRULE at all - which is the expiring definition this
    // whole file exists to avoid. The entire United States ends DST on the
    // first Sunday of November.
    const lines = buildVTimeZone('America/New_York', new Date(Date.UTC(2026, 3, 9)))

    expect(lines).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU')
    expect(lines).toContain('RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU')
  })

  it('labels the block that moves the clock forward as the DAYLIGHT one', () => {
    // ical.js resolves a time from TZOFFSETFROM/TO and never reads the
    // component type, so swapping the two labels passed every test here,
    // round-trips included (#161). RFC 5545 section 3.6.5 does care, and so
    // does any client that tells the user which half of the year it is in.
    for (const zone of ['Europe/Berlin', 'America/New_York']) {
      const parsed = offsetBlocks(buildVTimeZone(zone, new Date(Date.UTC(2026, 3, 9))))
      const daylight = parsed.filter((b) => b.type === 'DAYLIGHT')
      const standard = parsed.filter((b) => b.type === 'STANDARD')

      expect(daylight).toHaveLength(1)
      expect(standard).toHaveLength(1)
      expect(daylight.every((b) => b.to > b.from)).toBe(true)
      expect(standard.every((b) => b.to < b.from)).toBe(true)
    }
  })

  it('does not invent a yearly rule out of a single transition', () => {
    // Volgograd moved from +04 to +03 for good on 27 Dec 2020, which is the
    // only transition in a window around 2021. `group.length >= 2` is what
    // stops that one-off becoming FREQ=YEARLY;BYMONTH=12;BYDAY=4SU - an annual
    // clock change that does not exist, written into every event saved in that
    // zone (#161).
    const lines = buildVTimeZone('Europe/Volgograd', new Date(Date.UTC(2021, 5, 15)))

    expect(lines.filter((l) => l.startsWith('BEGIN:'))).toEqual([
      'BEGIN:VTIMEZONE',
      'BEGIN:STANDARD'
    ])
    expect(lines.some((l) => l.startsWith('RRULE:'))).toBe(false)
    expect(lines).toContain('TZOFFSETFROM:+0400')
    expect(lines).toContain('TZOFFSETTO:+0300')
  })

  it('does not read a fixed calendar date as a weekday pattern', () => {
    // Iran changed on 22 March and 22 September of each year until 2022: same
    // month, same time, a different weekday every year. Turning that into "the
    // Nth Sunday of March" would move it in most years.
    //
    // Two guards refuse it and either one is enough on its own - the shared-day
    // clause of `stable` and the `find` that looks for a day common to every
    // year - so #161 measured both as survivors one at a time and only caught
    // them when broken together. This is the only test that fails then, which
    // is what makes it the one that owns the behaviour.
    const lines = buildVTimeZone('Asia/Tehran', new Date(Date.UTC(2023, 5, 15)))

    expect(lines.some((l) => l.startsWith('RRULE:'))).toBe(false)
    expect(lines.filter((l) => l.startsWith('DTSTART:')).sort()).toEqual([
      'DTSTART:20210322T000000',
      'DTSTART:20210922T000000',
      'DTSTART:20220322T000000',
      'DTSTART:20220922T000000'
    ])
  })

  it('emits a single STANDARD for a zone without DST', () => {
    const lines = buildVTimeZone('Asia/Kolkata', new Date(Date.UTC(2026, 3, 9)))
    expect(lines.filter((l) => l.startsWith('BEGIN:'))).toEqual([
      'BEGIN:VTIMEZONE',
      'BEGIN:STANDARD'
    ])
    expect(lines).toContain('TZOFFSETTO:+0530')
    expect(lines.some((l) => l.startsWith('RRULE:'))).toBe(false)
  })

  it('returns nothing for an unusable zone', () => {
    expect(buildVTimeZone('')).toEqual([])
  })
})

// The expensive one, and the one that actually proves the definition is right.
describe('VTIMEZONE round-trip through ical.js', () => {
  const zones = [
    'Europe/Berlin',
    'Europe/Madrid',
    'America/New_York',
    'Asia/Kolkata',
    'Australia/Lord_Howe',
    'Pacific/Chatham',
    'Africa/Casablanca'
  ]

  for (const zone of zones) {
    it(`${zone}: every month of the window survives the round-trip`, () => {
      const year = new Date().getUTCFullYear()
      const failures: string[] = []
      for (let y = year - 1; y <= year + 2; y++) {
        for (let m = 0; m < 12; m++) {
          // Midday UTC, well away from the switches themselves.
          const at = Date.UTC(y, m, 15, 12)
          const back = roundTrip(zone, at)
          if (back !== at) {
            failures.push(`${new Date(at).toISOString()} -> ${new Date(back).toISOString()}`)
          }
        }
      }
      expect(failures).toEqual([])
    })
  }

  // The regression the fix is about: same wall clock, different offsets.
  it('keeps 10:00 local on both sides of the October switch', () => {
    const before = startInstant(icsFor('Europe/Berlin', '20261020T100000'))
    const after = startInstant(icsFor('Europe/Berlin', '20261027T100000'))
    expect(new Date(before).toISOString()).toBe('2026-10-20T08:00:00.000Z') // UTC+2
    expect(new Date(after).toISOString()).toBe('2026-10-27T09:00:00.000Z') // UTC+1
    // Both are 10:00 in the zone, which is the invariant.
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    expect(fmt.format(new Date(before))).toBe('10:00')
    expect(fmt.format(new Date(after))).toBe('10:00')
  })
})
