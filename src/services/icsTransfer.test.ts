import { describe, it, expect } from 'vitest'
import {
  splitCalendarObjects,
  joinCalendarObjects,
  countEvents,
  exportFileName
} from './icsTransfer'

function vcalendar(...body: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Other Client//EN',
    ...body,
    'END:VCALENDAR'
  ].join('\r\n')
}

function vevent(uid: string, extra: string[] = []): string[] {
  return [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260306T090000Z',
    'DTEND:20260306T100000Z',
    `SUMMARY:${uid}`,
    ...extra,
    'END:VEVENT'
  ]
}

const BERLIN = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZNAME:CET',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZNAME:CEST',
  'END:DAYLIGHT',
  'END:VTIMEZONE'
]

describe('splitCalendarObjects', () => {
  it('splits a multi-event file into one object per UID', () => {
    const { objects, skipped } = splitCalendarObjects(vcalendar(...vevent('a'), ...vevent('b')))
    expect(objects.map((o) => o.uid).sort()).toEqual(['a', 'b'])
    expect(skipped).toEqual([])
    for (const o of objects) {
      expect(o.ics).toContain('BEGIN:VCALENDAR')
      expect(o.ics).toContain('END:VCALENDAR')
      expect(countEvents(o.ics)).toBe(1)
    }
  })

  it('keeps a series and its overrides in one object', () => {
    // A CalDAV server expects every component of a series in the same object,
    // so splitting them by component instead of by UID would break the series.
    const ics = vcalendar(
      ...vevent('series', ['RRULE:FREQ=WEEKLY']),
      ...vevent('series', ['RECURRENCE-ID:20260313T090000Z', 'SUMMARY:moved']),
      ...vevent('other')
    )
    const { objects } = splitCalendarObjects(ics)
    expect(objects).toHaveLength(2)
    const series = objects.find((o) => o.uid === 'series')!
    expect(countEvents(series.ics)).toBe(2)
    // Master before overrides.
    expect(series.ics.indexOf('RRULE:FREQ=WEEKLY')).toBeLessThan(
      series.ics.indexOf('RECURRENCE-ID')
    )
  })

  it('copies the time zones an event refers to into its object', () => {
    const ics = vcalendar(
      ...BERLIN,
      'BEGIN:VEVENT',
      'UID:zoned',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260306T090000',
      'DTEND;TZID=Europe/Berlin:20260306T100000',
      'SUMMARY:zoned',
      'END:VEVENT',
      ...vevent('utc')
    )
    const { objects } = splitCalendarObjects(ics)
    const zoned = objects.find((o) => o.uid === 'zoned')!
    const utc = objects.find((o) => o.uid === 'utc')!
    expect(zoned.ics).toContain('TZID:Europe/Berlin')
    // The zone is only carried where it is used, so an object that needs no
    // zone does not drag one along.
    expect(utc.ics).not.toContain('VTIMEZONE')
  })

  it('copies a zone that only an override refers to', () => {
    // A series written in UTC with one occurrence dragged elsewhere: the moved
    // one is the only component naming a zone, which is what a client writes
    // when it reschedules a single date. Asking only the first VEVENT of the
    // UID for its zones passed every other test here (#163), and the override
    // would have arrived with a TZID no VTIMEZONE defines - floating, which is
    // exactly what copying the zones is for.
    const ics = vcalendar(
      ...BERLIN,
      ...vevent('series', ['RRULE:FREQ=DAILY;COUNT=3']),
      'BEGIN:VEVENT',
      'UID:series',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID:20260307T090000Z',
      'DTSTART;TZID=Europe/Berlin:20260307T110000',
      'DTEND;TZID=Europe/Berlin:20260307T120000',
      'SUMMARY:moved',
      'END:VEVENT'
    )
    const { objects } = splitCalendarObjects(ics)

    expect(objects).toHaveLength(1)
    expect(objects[0].ics).toContain('TZID:Europe/Berlin')
  })

  it('imports an event that names a zone the file never defines', () => {
    // The TZID comes from whoever exported the file, so the zone it names may
    // simply not be there. Without the `if (vtz)` guard the importer clones
    // `undefined` and the whole import dies with a TypeError (#163). The event
    // keeps its TZID: dropping it would move the event, and the calendar
    // server resolves the zone by name anyway.
    const ics = vcalendar(
      'BEGIN:VEVENT',
      'UID:orphan-zone',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Madrid:20260306T090000',
      'DTEND;TZID=Europe/Madrid:20260306T100000',
      'SUMMARY:orphan-zone',
      'END:VEVENT'
    )
    const { objects, skipped } = splitCalendarObjects(ics)

    expect(skipped).toEqual([])
    expect(objects).toHaveLength(1)
    expect(objects[0].ics).toContain('TZID=Europe/Madrid')
    expect(objects[0].ics).not.toContain('BEGIN:VTIMEZONE')
  })

  it('reports events it cannot import instead of inventing data', () => {
    const ics = vcalendar(
      'BEGIN:VEVENT',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260306T090000Z',
      'SUMMARY:no uid',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:no-start',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:no start',
      'END:VEVENT',
      ...vevent('fine')
    )
    const { objects, skipped } = splitCalendarObjects(ics)
    expect(objects.map((o) => o.uid)).toEqual(['fine'])
    expect(skipped).toEqual([
      { reason: 'missing UID', summary: 'no uid' },
      { reason: 'missing DTSTART', summary: 'no start' }
    ])
  })

  it('names a skipped event only when its SUMMARY is text', () => {
    // Issue #272: `typeof summary === 'string' ? summary : undefined`, and the
    // arm where it is not text. Measured rather than assumed, since the whole
    // question was whether a real body produces it: `SUMMARY;VALUE=DATE` is
    // accepted syntax and ical.js hands it back as an ICAL.Time. The message
    // shown to the user interpolates this field, so without the guard the row
    // reporting a skipped event reads as an object rather than a name - and the
    // event it is about would be the one thing the message failed to say.
    const ics = vcalendar(
      'BEGIN:VEVENT',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260306T090000Z',
      'SUMMARY;VALUE=DATE:20260101',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:no-start',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY;VALUE=DATE:20260101',
      'END:VEVENT'
    )

    const { objects, skipped } = splitCalendarObjects(ics)

    expect(objects).toEqual([])
    expect(skipped).toEqual([
      { reason: 'missing UID', summary: undefined },
      { reason: 'missing DTSTART', summary: undefined }
    ])
    // Not merely absent from the object: nothing that is not a string is
    // carried, so there is no second shape for the UI to handle.
    expect(skipped.every((s) => s.summary === undefined)).toBe(true)
  })

  it('drops a time zone that has no TZID and keeps the events', () => {
    // Issue #272: a VTIMEZONE with no TZID is legal input and cannot be asked
    // for by name, so it is not indexed. What must not happen is the import
    // failing, or the ordinary zones around it being lost with it.
    const nameless = [
      'BEGIN:VTIMEZONE',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'END:VTIMEZONE'
    ]
    const ics = vcalendar(
      ...nameless,
      ...BERLIN,
      ...vevent('a', ['DTSTART;TZID=Europe/Berlin:20260306T090000'])
    )

    const { objects, skipped } = splitCalendarObjects(ics)

    expect(objects).toHaveLength(1)
    expect(skipped).toEqual([])
    // The named zone the event refers to travels with it, and the anonymous one
    // is simply not there - there is no TZID anything could point at.
    expect(objects[0].ics).toContain('TZID:Europe/Berlin')
    expect(objects[0].ics.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1)
  })

  it('rejects input that is not an iCalendar file', () => {
    expect(() => splitCalendarObjects('<!doctype html><html></html>')).toThrow(
      /not a valid icalendar/i
    )
    expect(() => splitCalendarObjects('')).toThrow(/not a valid icalendar/i)
  })

  it('accepts a file with no events at all', () => {
    const { objects, skipped } = splitCalendarObjects(vcalendar(...BERLIN))
    expect(objects).toEqual([])
    expect(skipped).toEqual([])
  })
})

describe('joinCalendarObjects', () => {
  it('merges objects into one calendar', () => {
    const out = joinCalendarObjects([vcalendar(...vevent('a')), vcalendar(...vevent('b'))])
    expect(countEvents(out)).toBe(2)
    expect(out.match(/BEGIN:VCALENDAR/g)).toHaveLength(1)
    expect(out).toContain('UID:a')
    expect(out).toContain('UID:b')
  })

  it('copies a time zone with no TZID through instead of merging it', () => {
    // Issue #272: deduplication is by TZID, and a VTIMEZONE without one cannot
    // be compared to anything - two of them may describe different offsets. The
    // export copies through whatever it cannot read rather than dropping it, so
    // both arrive, where the named zone beside them arrives once. An export is
    // the file a user keeps, and losing a block from it is worse than repeating
    // one.
    const nameless = [
      'BEGIN:VTIMEZONE',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'END:VTIMEZONE'
    ]
    const out = joinCalendarObjects([
      vcalendar(...nameless, ...BERLIN, ...vevent('a')),
      vcalendar(...nameless, ...BERLIN, ...vevent('b'))
    ])

    expect(countEvents(out)).toBe(2)
    expect(out.match(/BEGIN:VTIMEZONE/g)).toHaveLength(3)
    expect(out.match(/TZID:Europe\/Berlin/g)).toHaveLength(1)
  })

  it('writes each time zone once', () => {
    const zoned = vcalendar(...BERLIN, ...vevent('a'))
    const out = joinCalendarObjects([zoned, vcalendar(...BERLIN, ...vevent('b'))])
    expect(out.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1)
  })

  it('carries through components this app does not model', () => {
    // An export that dropped alarms or tasks would not round-trip, which is
    // the one thing a backup has to do.
    const withAlarm = vcalendar(
      'BEGIN:VEVENT',
      'UID:alarmed',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260306T090000Z',
      'DTEND:20260306T100000Z',
      'SUMMARY:alarmed',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT10M',
      'DESCRIPTION:ring',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VTODO',
      'UID:task',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:a task',
      'END:VTODO'
    )
    const out = joinCalendarObjects([withAlarm])
    expect(out).toContain('BEGIN:VALARM')
    expect(out).toContain('TRIGGER:-PT10M')
    expect(out).toContain('BEGIN:VTODO')
  })

  it('skips an unreadable object instead of failing the whole export', () => {
    const out = joinCalendarObjects([
      vcalendar(...vevent('a')),
      'not ical at all',
      vcalendar(...vevent('b'))
    ])
    expect(countEvents(out)).toBe(2)
  })

  it('round-trips split then join', () => {
    const source = vcalendar(
      ...BERLIN,
      ...vevent('a', ['RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1']),
      ...vevent('a', ['RECURRENCE-ID:20260327T090000Z']),
      ...vevent('b')
    )
    const { objects } = splitCalendarObjects(source)
    const out = joinCalendarObjects(objects.map((o) => o.ics))
    expect(countEvents(out)).toBe(3)
    expect(out).toContain('BYSETPOS=-1')
    expect(out).toContain('RECURRENCE-ID')
  })
})

describe('countEvents', () => {
  it('counts the events, not the components around them', () => {
    // This is the only number the user is ever told about an export
    // ("Exported %{count} events"), and every other assertion here counts a
    // file whose only components are events. Counting every subcomponent
    // instead passed them all, while this file answered 4 (#163).
    const ics = vcalendar(
      ...BERLIN,
      ...vevent('one'),
      'BEGIN:VTODO',
      'UID:a-task',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:a-task',
      'END:VTODO'
    )

    expect(countEvents(ics)).toBe(1)
  })

  it('answers zero for a body it cannot parse', () => {
    // The body it is given is what the server sent, not something this app
    // built, so an error page served with a 200 reaches it. Throwing here
    // would replace a finished download with an error message (#163).
    expect(countEvents('not an iCalendar file at all')).toBe(0)
    expect(countEvents('')).toBe(0)
  })
})

describe('exportFileName', () => {
  it.each([
    ['Personal', 'personal.ics'],
    ['Trabajo y Ocio', 'trabajo-y-ocio.ics'],
    ['  ', 'calendar.ics'],
    ['../../etc/passwd', 'etc-passwd.ics'],
    ['календарь', 'calendar.ics']
  ])('%s becomes %s', (input, expected) => {
    expect(exportFileName(input)).toBe(expected)
  })
})

describe('component identity', () => {
  // ICAL.Component.addSubcomponent() re-parents what it is given. Adding the
  // live component instead of a copy moved a shared VTIMEZONE out of the first
  // object that used it, and skipped entries while iterating a parent's list.
  it('gives every object that needs a zone its own copy', () => {
    const ics = vcalendar(
      ...BERLIN,
      'BEGIN:VEVENT',
      'UID:one',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260306T090000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:two',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260307T090000',
      'END:VEVENT'
    )
    const { objects } = splitCalendarObjects(ics)
    expect(objects).toHaveLength(2)
    for (const o of objects) expect(o.ics).toContain('TZID:Europe/Berlin')
  })

  it('does not consume the source when joining', () => {
    const source = vcalendar(...vevent('a'), ...vevent('b'))
    expect(countEvents(joinCalendarObjects([source]))).toBe(2)
    // The same input joined again must give the same result.
    expect(countEvents(joinCalendarObjects([source]))).toBe(2)
  })
})
