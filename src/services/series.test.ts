import { describe, it, expect, afterEach, vi } from 'vitest'
import { withReportedZone } from '@/test-utils/zone'
import {
  patchSeriesIcs,
  excludeOccurrenceIcs,
  truncateSeriesIcs,
  overrideInstanceIcs,
  splitSeriesIcs,
  parseEvents,
  CalDavClient
} from './caldav'

// Regression tests for editing and deleting inside a recurring series
// (review 2026-12). Each one failed before the fix.

const VTZ = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Madrid',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'END:VTIMEZONE'
]

// Weekly on Mondays 10:00 Madrid from 5 Jan 2026, 12 Jan deleted, 19 Jan moved to 16:00.
const SERIES = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:x',
  ...VTZ,
  'BEGIN:VEVENT',
  'UID:s1',
  'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=Europe/Madrid:20260105T100000',
  'DTEND;TZID=Europe/Madrid:20260105T110000',
  'RRULE:FREQ=WEEKLY;COUNT=6',
  'EXDATE;TZID=Europe/Madrid:20260112T100000',
  'SUMMARY:Reunion',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT10M',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:s1',
  'DTSTAMP:20260101T000000Z',
  'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000',
  'DTSTART;TZID=Europe/Madrid:20260119T160000',
  'DTEND;TZID=Europe/Madrid:20260119T170000',
  'SUMMARY:Reunion movida',
  'END:VEVENT',
  'END:VCALENDAR',
  ''
].join('\r\n')

const lines = (ics: string, re: RegExp) => ics.split('\r\n').filter((l) => re.test(l))
const starts = (ics: string) =>
  parseEvents(ics, 'h')
    .map((e) => e.start.toISOString())
    .sort()

describe('patchSeriesIcs', () => {
  // The occurrence of 2 Feb as the app loaded it: 10:00 Madrid = 09:00Z.
  const occ = { start: new Date('2026-02-02T09:00:00Z'), end: new Date('2026-02-02T10:00:00Z') }

  it('renaming from a later occurrence keeps the start of the series', () => {
    const out = patchSeriesIcs(
      SERIES,
      's1',
      { title: 'Renombrada', ...occ, allDay: false, rrule: 'FREQ=WEEKLY;COUNT=6' },
      occ.start
    )
    expect(lines(out, /^DTSTART;TZID/)[0]).toBe('DTSTART;TZID=Europe/Madrid:20260105T100000')
    expect(starts(out)).toEqual(starts(SERIES)) // same instances, nothing lost
    expect(out).toContain('SUMMARY:Renombrada')
    expect(out).toContain('TRIGGER:-PT10M') // the alarm survives
  })

  it('moving one occurrence by an hour moves the series, exceptions included', () => {
    const moved = { start: new Date('2026-02-02T10:00:00Z'), end: new Date('2026-02-02T11:00:00Z') }
    const out = patchSeriesIcs(
      SERIES,
      's1',
      { title: 'Reunion', ...moved, allDay: false, rrule: 'FREQ=WEEKLY;COUNT=6' },
      occ.start
    )
    expect(lines(out, /^DTSTART;TZID/)[0]).toBe('DTSTART;TZID=Europe/Madrid:20260105T110000')
    expect(lines(out, /^DTEND;TZID/)[0]).toBe('DTEND;TZID=Europe/Madrid:20260105T120000')
    expect(lines(out, /^EXDATE/)).toEqual(['EXDATE;TZID=Europe/Madrid:20260112T110000'])
    expect(lines(out, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260119T110000'
    ])
    // 12 Jan stays deleted and 19 Jan keeps its own time.
    const s = starts(out)
    expect(s).not.toContain('2026-01-12T10:00:00.000Z')
    expect(s).toContain('2026-01-19T15:00:00.000Z')
  })

  it('moves every exclusion, not just the first one it finds', () => {
    // SERIES carries one EXDATE with one value, so neither the loop over the
    // EXDATE properties nor the map over the values inside one of them was
    // watched (#167). Both spellings are ordinary: RFC 5545 lets a property
    // carry a list, and clients differ on which they write. An exclusion left
    // behind no longer lines up with an occurrence of the moved series, so the
    // date the user deleted comes back.
    const ics = SERIES.replace(
      'EXDATE;TZID=Europe/Madrid:20260112T100000',
      [
        'EXDATE;TZID=Europe/Madrid:20260112T100000,20260126T100000',
        'EXDATE;TZID=Europe/Madrid:20260202T100000'
      ].join('\r\n')
    )
    const moved = { start: new Date('2026-02-02T10:00:00Z'), end: new Date('2026-02-02T11:00:00Z') }
    const out = patchSeriesIcs(
      ics,
      's1',
      { title: 'Reunion', ...moved, allDay: false, rrule: 'FREQ=WEEKLY;COUNT=6' },
      occ.start
    )

    expect(lines(out, /^EXDATE/)).toEqual([
      'EXDATE;TZID=Europe/Madrid:20260112T110000,20260126T110000',
      'EXDATE;TZID=Europe/Madrid:20260202T110000'
    ])
  })

  it('refuses to work on an object with no VEVENT in it', () => {
    // The caller got this body from the server a moment ago. If it holds no
    // event, writing back a copy of it would report success and change nothing,
    // and the user's edit would be gone with no trace of why.
    const empty = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'END:VCALENDAR', ''].join('\r\n')

    expect(() => patchSeriesIcs(empty, 's1', { title: 'x', ...occ, allDay: false })).toThrow(
      /No VEVENT/
    )
  })

  it('moves the end when only the length changed', () => {
    // Dragging the bottom edge of an event does not move its start: the start
    // of the series is where it was and only DTEND moves. Guarding on the
    // offset alone would make this edit a no-op that the app reports as saved.
    const out = patchSeriesIcs(
      SERIES,
      's1',
      {
        title: 'Reunion',
        start: new Date('2026-01-05T09:00:00Z'),
        end: new Date('2026-01-05T11:00:00Z'),
        allDay: false
      },
      new Date('2026-01-05T09:00:00Z')
    )

    expect(lines(out, /^DTSTART;TZID/)).toEqual([
      'DTSTART;TZID=Europe/Madrid:20260105T100000', // the series: where it was
      'DTSTART;TZID=Europe/Madrid:20260119T160000' // the moved occurrence: untouched
    ])
    expect(lines(out, /^DTEND;TZID/)).toEqual([
      'DTEND;TZID=Europe/Madrid:20260105T120000', // an hour longer
      'DTEND;TZID=Europe/Madrid:20260119T170000'
    ])
  })

  it('leaves the dates alone when neither the time nor the length changed', () => {
    // Renaming an event should not rewrite its times. It is not only about
    // noise in the file: a series written with DURATION comes back
    // re-serialised, and this is someone else's file - the app is one client of
    // it, not its owner.
    const withDuration = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:d1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260105T100000Z',
      'DURATION:PT90M',
      'RRULE:FREQ=DAILY;COUNT=3',
      'SUMMARY:Viejo',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = patchSeriesIcs(withDuration, 'd1', {
      title: 'Nuevo',
      start: new Date('2026-01-05T10:00:00Z'),
      end: new Date('2026-01-05T11:30:00Z'),
      allDay: false
    })

    expect(lines(out, /^DURATION/)).toEqual(['DURATION:PT90M'])
    expect(lines(out, /^SUMMARY/)).toEqual(['SUMMARY:Nuevo'])
  })

  it('updates the DURATION of a series written with one', () => {
    // A series with DURATION and no DTEND is perfectly legal (RFC 5545
    // §3.6.1), and lengthening it has to reach the property that actually
    // carries the length, or the event keeps its old one.
    const withDuration = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:d1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260105T100000Z',
      'DURATION:PT60M',
      'RRULE:FREQ=DAILY;COUNT=3',
      'SUMMARY:R',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = patchSeriesIcs(withDuration, 'd1', {
      title: 'R',
      start: new Date('2026-01-05T10:00:00Z'),
      end: new Date('2026-01-05T12:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^DURATION/)).toEqual(['DURATION:PT2H'])
    expect(lines(out, /^DTEND/)).toEqual([])
  })

  it('drops the exclusions of the old kind when the series changes kind', () => {
    // An EXDATE is matched against the instances of the rule: a DATE exclusion
    // under a timed series matches nothing, so the occurrence it used to
    // remove comes back from the dead.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE;VALUE=DATE:20260106',
      'SUMMARY:Dia',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = patchSeriesIcs(allDay, 'a1', {
      title: 'Dia',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^EXDATE/)).toEqual([])
  })

  it('leaves alone the override of another event sharing the object', () => {
    // One calendar object can hold more than one UID. Moving this series must
    // not move the exceptions of a neighbour: that would silently move an
    // event the user did not touch, and its override would stop matching any
    // instance of its own rule.
    const stranger = [
      'BEGIN:VEVENT',
      'UID:other',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID;TZID=Europe/Madrid:20260120T100000',
      'DTSTART;TZID=Europe/Madrid:20260120T120000',
      'DTEND;TZID=Europe/Madrid:20260120T130000',
      'SUMMARY:De otro',
      'END:VEVENT',
      ''
    ].join('\r\n')
    const ics = SERIES.replace('END:VCALENDAR', `${stranger}END:VCALENDAR`)

    const out = patchSeriesIcs(
      ics,
      's1',
      {
        title: 'Reunion',
        start: new Date('2026-01-05T10:00:00Z'),
        end: new Date('2026-01-05T11:00:00Z'),
        allDay: false
      },
      new Date('2026-01-05T09:00:00Z')
    )

    expect(lines(out, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260119T110000', // this series: moved
      'RECURRENCE-ID;TZID=Europe/Madrid:20260120T100000' // the neighbour: untouched
    ])
  })

  it('writes the rule it is given and removes it when told to', () => {
    // The repeat rule is the series. An empty string is the user saying "stop
    // repeating", which is not the same as not mentioning the rule at all.
    const changed = patchSeriesIcs(SERIES, 's1', {
      title: 'Reunion',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false,
      rrule: 'FREQ=DAILY;COUNT=3'
    })
    expect(lines(changed, /^RRULE:FREQ=[A-Z]+;COUNT/)).toEqual(['RRULE:FREQ=DAILY;COUNT=3'])

    const cleared = patchSeriesIcs(SERIES, 's1', {
      title: 'Reunion',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false,
      rrule: ''
    })
    expect(lines(cleared, /^RRULE:FREQ=[A-Z]+;COUNT/)).toEqual([])

    const untouched = patchSeriesIcs(SERIES, 's1', {
      title: 'Reunion',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false
    })
    expect(lines(untouched, /^RRULE:FREQ=[A-Z]+;COUNT/)).toEqual(['RRULE:FREQ=WEEKLY;COUNT=6'])
  })

  it('refreshes LAST-MODIFIED where there is one, and invents none where there is not', () => {
    // LAST-MODIFIED is optional (RFC 5545 §3.8.7.3) and belongs to whoever
    // created the object. Refreshing a stale one is honest; adding one to a
    // file that never had it is this app writing a property of its own into
    // someone else's data.
    const edit = {
      title: 'Reunion',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false
    }

    expect(lines(patchSeriesIcs(SERIES, 's1', edit), /^LAST-MODIFIED/)).toEqual([])

    const stale = SERIES.replace(
      'SUMMARY:Reunion',
      'LAST-MODIFIED:20200101T000000Z\r\nSUMMARY:Reunion'
    )
    const refreshed = lines(patchSeriesIcs(stale, 's1', edit), /^LAST-MODIFIED/)
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]).not.toBe('LAST-MODIFIED:20200101T000000Z')
  })

  it('moves an all-day series across a daylight saving change by whole days', () => {
    // Local midnight to local midnight is not always a multiple of 24 hours:
    // 25 March to 5 April 2026 is 263 hours, because the clocks go forward in
    // between. An all-day event shifted by that offset in seconds, or in days
    // without rounding, lands on the 4th - the day before the one the user
    // dropped it on - and takes every exclusion with it.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260325',
      'DTEND;VALUE=DATE:20260326',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'EXDATE;VALUE=DATE:20260401',
      'SUMMARY:Dia',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = patchSeriesIcs(
      allDay,
      'a1',
      {
        title: 'Dia',
        start: new Date(2026, 3, 5),
        end: new Date(2026, 3, 6),
        allDay: true
      },
      new Date(2026, 2, 25)
    )

    expect(lines(out, /^DTSTART/)).toEqual(['DTSTART;VALUE=DATE:20260405'])
    expect(lines(out, /^DTEND/)).toEqual(['DTEND;VALUE=DATE:20260406'])
    expect(lines(out, /^EXDATE/)).toEqual(['EXDATE;VALUE=DATE:20260412'])
  })

  it('refreshes the DTSTAMP it found in the file', () => {
    // DTSTAMP is when this version of the object was written (RFC 5545
    // section 3.8.7.2) and is required. Left as it was, a server comparing two
    // copies of the same UID has nothing to tell them apart by.
    const out = patchSeriesIcs(SERIES, 's1', { title: 'Otro', ...occ, allDay: false })

    // The override's own DTSTAMP is not this edit's business: only the master
    // was rewritten, and it comes first in the file.
    const [master, override] = lines(out, /^DTSTAMP/)
    expect(master).not.toBe('DTSTAMP:20260101T000000Z')
    expect(master).toMatch(/^DTSTAMP:\d{8}T\d{6}Z$/)
    expect(override).toBe('DTSTAMP:20260101T000000Z')
  })

  it('removes a description and a location the user emptied', () => {
    // An empty field is the user deleting what was there. Written as an empty
    // property it is not a deletion, and skipped altogether the old text stays
    // in the file and comes back on the next read.
    const described = SERIES.replace(
      'SUMMARY:Reunion',
      'DESCRIPTION:Traer el portatil\r\nLOCATION:Sala 2\r\nSUMMARY:Reunion'
    )

    const out = patchSeriesIcs(described, 's1', {
      title: 'Reunion',
      description: '',
      location: '',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^DESCRIPTION/)).toEqual([])
    expect(lines(out, /^LOCATION/)).toEqual([])
  })

  it('drops the DURATION when it writes both dates instead', () => {
    // DTEND and DURATION are mutually exclusive on a VEVENT (RFC 5545
    // section 3.6.1). Leaving the old DURATION next to a new DTEND is a file
    // other clients are entitled to reject, and the two disagree about how
    // long the event is.
    const withDuration = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:d1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260105T100000Z',
      'DURATION:PT60M',
      'RRULE:FREQ=DAILY;COUNT=3',
      'SUMMARY:R',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = patchSeriesIcs(withDuration, 'd1', {
      title: 'R',
      start: new Date(2026, 0, 5),
      end: new Date(2026, 0, 6),
      allDay: true
    })

    expect(lines(out, /^DURATION/)).toEqual([])
    expect(lines(out, /^DTSTART/)).toEqual(['DTSTART;VALUE=DATE:20260105'])
    expect(lines(out, /^DTEND/)).toEqual(['DTEND;VALUE=DATE:20260106'])
  })

  it('never writes a UTC value under a TZID', () => {
    const moved = { start: new Date('2026-02-02T10:00:00Z'), end: new Date('2026-02-02T11:00:00Z') }
    const out = patchSeriesIcs(SERIES, 's1', { title: 'x', ...moved, allDay: false }, occ.start)
    expect(lines(out, /TZID=[^:]+:\d{8}T\d{6}Z$/)).toEqual([])
  })
})

describe('a series whose end the server never stated', () => {
  // Issue #262: DTEND is rewritten if there is one, DURATION if there is one
  // instead, and before this neither case left nothing written at all. An
  // all-day series frequently arrives with just a DTSTART, so this is an
  // ordinary body and not a damaged one.
  const NO_END = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:x',
    'BEGIN:VEVENT',
    'UID:n1',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;VALUE=DATE:20260105',
    'RRULE:FREQ=WEEKLY;COUNT=4',
    'SUMMARY:Inventario',
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n')

  it('states the new end instead of dropping the change', () => {
    // Measured before the fix: the output was 'DTSTART;VALUE=DATE:20260112' and
    // the RRULE, with no end of any kind - so a two-day stocktake was saved as
    // the one day the absent DTEND implies, silently, and came back shortened.
    const out = patchSeriesIcs(NO_END, 'n1', {
      title: 'Inventario',
      start: new Date(2026, 0, 12),
      end: new Date(2026, 0, 14),
      allDay: true
    })

    expect(lines(out, /^DTSTART/)).toEqual(['DTSTART;VALUE=DATE:20260112'])
    expect(lines(out, /^DTEND/)).toEqual(['DTEND;VALUE=DATE:20260114'])
    // Written as a date, like the series it belongs to, and with no zone on it.
    expect(out).not.toMatch(/DTEND[^\r\n]*T\d{6}/)
    expect(out).not.toMatch(/DTEND;TZID/)
    expect(lines(out, /^DURATION/)).toEqual([])
  })

  it('leaves a timed series with a DURATION on its DURATION', () => {
    // The arm next to it, so the fix cannot have taken the DURATION road: a
    // body that states its length that way keeps stating it that way.
    const withDuration = NO_END.replace(
      'DTSTART;VALUE=DATE:20260105',
      'DTSTART;TZID=Europe/Madrid:20260105T100000\r\nDURATION:PT1H'
    )
    const out = patchSeriesIcs(withDuration, 'n1', {
      title: 'Inventario',
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T11:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^DURATION/)).toEqual(['DURATION:PT2H'])
    expect(lines(out, /^DTEND/)).toEqual([])
  })
})

describe('excludeOccurrenceIcs', () => {
  it('deletes a moved occurrence by its RECURRENCE-ID, override included', () => {
    const before = parseEvents(SERIES, 'h')
    const movedOcc = before.find((e) => e.title === 'Reunion movida')!
    expect(movedOcc.recurrenceId?.toISOString()).toBe('2026-01-19T09:00:00.000Z')
    const out = excludeOccurrenceIcs(SERIES, 's1', movedOcc.recurrenceId!, false)
    expect(lines(out, /^RECURRENCE-ID/)).toEqual([])
    const s = starts(out)
    expect(s).not.toContain('2026-01-19T15:00:00.000Z') // the moved one is gone
    expect(s).not.toContain('2026-01-12T09:00:00.000Z') // the earlier deletion still holds
    expect(s).toHaveLength(4)
  })
})

describe('excludeOccurrenceIcs and the neighbours in the object', () => {
  const stranger = [
    'BEGIN:VEVENT',
    'UID:other',
    'DTSTAMP:20260101T000000Z',
    'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000',
    'DTSTART;TZID=Europe/Madrid:20260119T180000',
    'DTEND;TZID=Europe/Madrid:20260119T190000',
    'SUMMARY:De otro',
    'END:VEVENT',
    ''
  ].join('\r\n')

  it('leaves the override of another event alone, even at the same instant', () => {
    // Two UIDs can share one calendar object, and two series can have an
    // exception at the same moment. Deleting an occurrence of one must not
    // delete the other's edited occurrence: that event was never touched, and
    // nothing in the app would show it had been removed.
    const ics = SERIES.replace('END:VCALENDAR', `${stranger}END:VCALENDAR`)

    const out = excludeOccurrenceIcs(ics, 's1', new Date('2026-01-19T09:00:00Z'), false)

    expect(lines(out, /^SUMMARY/)).toEqual(['SUMMARY:Reunion', 'SUMMARY:De otro'])
    expect(lines(out, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000'
    ])
  })

  it('matches an all-day occurrence by its date, whatever time its override carries', () => {
    // An all-day occurrence moved by another client can come back with a timed
    // RECURRENCE-ID. Compared as an instant it never equals the midnight the
    // app asks about, so the override survives the deletion and the occurrence
    // stays visible while its EXDATE says it is gone.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=DAILY;COUNT=4',
      'SUMMARY:Dia',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID:20260106T080000Z',
      'DTSTART;VALUE=DATE:20260106',
      'DTEND;VALUE=DATE:20260107',
      'SUMMARY:Ese dia otra cosa',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = excludeOccurrenceIcs(allDay, 'a1', new Date(2026, 0, 6), true)

    expect(lines(out, /^RECURRENCE-ID/)).toEqual([])
    expect(lines(out, /^EXDATE/)).toEqual(['EXDATE;VALUE=DATE:20260106'])
  })
})

describe('truncateSeriesIcs', () => {
  // 19 Jan is the moved occurrence's RECURRENCE-ID: 10:00 Madrid = 09:00Z.
  const rid = new Date('2026-01-19T09:00:00Z')

  it('keeps what happened before the cut and stops the rule there', () => {
    const out = truncateSeriesIcs(SERIES, 's1', rid)!
    expect(out).not.toBeNull()
    expect(lines(out, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20260119T085959Z'])
    expect(starts(out)).toEqual(['2026-01-05T09:00:00.000Z']) // 12 Jan was already excluded
    expect(lines(out, /^RECURRENCE-ID/)).toEqual([]) // the moved 19 Jan is gone too
    expect(out).toContain('TRIGGER:-PT10M') // untouched properties survive
    expect(out).toContain('BEGIN:VTIMEZONE')
  })

  it('drops EXDATEs at or after the cut, which no longer describe anything', () => {
    // 12 Jan is an EXDATE and the cut is exactly there.
    const out = truncateSeriesIcs(SERIES, 's1', new Date('2026-01-12T09:00:00Z'))!
    expect(lines(out, /^EXDATE/)).toEqual([])
    expect(starts(out)).toEqual(['2026-01-05T09:00:00.000Z'])
  })

  it('removes RDATEs after the cut instead of reintroducing them', () => {
    const withRdate = SERIES.replace(
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'RRULE:FREQ=WEEKLY;COUNT=6\r\nRDATE;TZID=Europe/Madrid:20260220T100000\r\nRDATE;TZID=Europe/Madrid:20260115T100000'
    )
    const out = truncateSeriesIcs(withRdate, 's1', rid)!
    const rdates = lines(out, /^RDATE/)
    expect(rdates).toEqual(['RDATE;TZID=Europe/Madrid:20260115T100000'])
    expect(starts(out)).toContain('2026-01-15T09:00:00.000Z')
  })

  it('keeps the override of another event in the object, whenever it falls', () => {
    // Cutting this series short says nothing about a neighbour sharing the
    // file. Dropping its exceptions because they fall after the cut edits an
    // event the user did not ask about, and the edit to that occurrence is
    // gone for good.
    const stranger = [
      'BEGIN:VEVENT',
      'UID:other',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID;TZID=Europe/Madrid:20260202T100000',
      'DTSTART;TZID=Europe/Madrid:20260202T180000',
      'DTEND;TZID=Europe/Madrid:20260202T190000',
      'SUMMARY:De otro',
      'END:VEVENT',
      ''
    ].join('\r\n')
    const ics = SERIES.replace('END:VCALENDAR', `${stranger}END:VCALENDAR`)

    const out = truncateSeriesIcs(ics, 's1', rid)

    expect(lines(out!, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260202T100000'
    ])
    expect(lines(out!, /^SUMMARY/)).toEqual(['SUMMARY:Reunion', 'SUMMARY:De otro'])
  })

  it('returns null when the cut is the first instance', () => {
    expect(truncateSeriesIcs(SERIES, 's1', new Date('2026-01-05T09:00:00Z'))).toBeNull()
  })

  it('writes a DATE UNTIL for an all-day series', () => {
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:ad',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'SUMMARY:Semana',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')
    const out = truncateSeriesIcs(allDay, 'ad', new Date(2026, 0, 19))!
    expect(lines(out, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20260118'])
    const kept = parseEvents(out, 'h').map((e) => e.start.getTime())
    expect(kept).toEqual([new Date(2026, 0, 5).getTime(), new Date(2026, 0, 12).getTime()])
  })
})

describe('a series made of RDATEs with no rule at all', () => {
  // Issue #262: truncateSeriesIcs cuts a series by putting UNTIL on its rule,
  // and the arm where there is no rule had never run. A series whose dates are
  // all listed as RDATEs is legal iCalendar and some generators emit it, so
  // cutting it short rests entirely on the RDATE filtering - nothing was
  // checking that the filtering alone does the whole job.
  const RDATE_ONLY = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:x',
    ...VTZ,
    'BEGIN:VEVENT',
    'UID:r1',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=Europe/Madrid:20260105T100000',
    'DTEND;TZID=Europe/Madrid:20260105T110000',
    'RDATE;TZID=Europe/Madrid:20260112T100000',
    'RDATE;TZID=Europe/Madrid:20260126T100000',
    'SUMMARY:Comite',
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n')

  it('drops the listed dates after the cut and invents no rule', () => {
    const out = truncateSeriesIcs(RDATE_ONLY, 'r1', new Date('2026-01-19T09:00:00Z'))!

    expect(out).not.toBeNull()
    // No RRULE appears where there was none: an UNTIL on a rule that does not
    // exist would turn a three-date series into a recurring one. Asserted on
    // the VEVENT alone, since the VTIMEZONE carries rules of its own.
    expect(out.split('BEGIN:VEVENT')[1]).not.toMatch(/RRULE/)
    expect(lines(out, /^RDATE/)).toEqual(['RDATE;TZID=Europe/Madrid:20260112T100000'])
    // The DTSTART is left where it was, since the cut is after it.
    expect(lines(out, /^DTSTART;TZID/)).toEqual(['DTSTART;TZID=Europe/Madrid:20260105T100000'])
    // Read back, only the surviving RDATE comes out. The 5 Jan occurrence the
    // DTSTART defines is missing, and that is #264 - measured as a fault of the
    // expansion rather than of this writer: ical.js's own iterator drops it for
    // any RDATE-only body, with or without a cut. Asserted as it currently is
    // so the fix for #264 shows up here as a failure rather than going unseen.
    expect(starts(out)).toEqual(['2026-01-12T09:00:00.000Z'])
  })

  it('refuses to cut such a series before its own start', () => {
    // The same answer as for a ruled series: nothing left to keep, so the
    // caller deletes the object rather than writing an empty one.
    expect(truncateSeriesIcs(RDATE_ONLY, 'r1', new Date('2026-01-01T09:00:00Z'))).toBeNull()
  })
})

describe('truncateSeriesIcs and its exclusions', () => {
  // The cut is after every exclusion below, so all of them are "before the
  // cut" and have to survive it.
  const cutoff = new Date('2026-03-02T09:00:00Z')
  const withExdates = (...exdates: string[]) =>
    SERIES.replace('EXDATE;TZID=Europe/Madrid:20260112T100000', exdates.join('\r\n'))

  it('keeps every date inside one EXDATE property', () => {
    // Truncating rebuilds the exclusions value by value, and every fixture had
    // a single one, so the loop over the values of a property was unwatched
    // (#167). A dropped value is a deleted occurrence coming back.
    const out = truncateSeriesIcs(
      withExdates('EXDATE;TZID=Europe/Madrid:20260112T100000,20260119T100000'),
      's1',
      cutoff
    )!

    expect(lines(out, /^EXDATE/)).toEqual([
      'EXDATE;TZID=Europe/Madrid:20260112T100000,20260119T100000'
    ])
  })

  it('keeps a floating exclusion next to a zoned one, each with its own zone', () => {
    // The exclusions are regrouped by TZID and written back one property per
    // zone, and both of those loops only ever saw one group (#167). The code
    // says why the parameter has to travel: a floating EXDATE means local time,
    // not the series' zone. A file with both is what two clients in different
    // zones leave behind.
    const out = truncateSeriesIcs(
      withExdates('EXDATE;TZID=Europe/Madrid:20260112T100000', 'EXDATE:20260119T100000'),
      's1',
      cutoff
    )!

    expect(lines(out, /^EXDATE/)).toEqual([
      'EXDATE;TZID=Europe/Madrid:20260112T100000',
      'EXDATE:20260119T100000'
    ])
  })
})

describe('overrideInstanceIcs', () => {
  const jan26 = new Date('2026-01-26T09:00:00Z') // its slot: 10:00 Madrid

  it('edits one event without touching the series', () => {
    const out = overrideInstanceIcs(SERIES, 's1', jan26, {
      title: 'Solo esta',
      start: new Date('2026-01-26T11:00:00Z'),
      end: new Date('2026-01-26T12:00:00Z'),
      allDay: false,
      description: 'nota'
    })
    expect(lines(out, /^DTSTART;TZID=Europe\/Madrid:20260105T100000/)).toHaveLength(1) // master intact
    expect(lines(out, /^RRULE:FREQ=WEEKLY;COUNT=6/)).toHaveLength(1)
    const rids = lines(out, /^RECURRENCE-ID/)
    // The 19 Jan override the fixture already had is still there.
    expect(rids).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000',
      'RECURRENCE-ID;TZID=Europe/Madrid:20260126T100000'
    ])
    const occurrences = parseEvents(out, 'h')
    const edited = occurrences.find((e) => e.title === 'Solo esta')!
    expect(edited.start.toISOString()).toBe('2026-01-26T11:00:00.000Z')
    // Every other event of the series keeps its own time and title: 6 slots,
    // one excluded (12 Jan) and the two overrides (19 and 26 Jan).
    expect(occurrences).toHaveLength(5)
    expect(occurrences.filter((e) => e.title === 'Reunion')).toHaveLength(3)
    expect(lines(out, /TZID=[^:]+:\d{8}T\d{6}Z$/)).toEqual([])
  })

  it('writes a DATE RECURRENCE-ID for an all-day series, and matches by date', () => {
    // The RECURRENCE-ID has to be of the same kind as the series' DTSTART
    // (RFC 5545 section 3.8.4.4), or it names no instance of the rule at all.
    // The match that finds a previous override has the same problem from the
    // other side: an all-day instance arrives as a local midnight, so comparing
    // it as an instant against a DATE never matches and the file ends up with
    // two overrides of the same day.
    //
    // Only a DATE RECURRENCE-ID is matched here, unlike excludeOccurrenceIcs,
    // which also accepts a timed one for an all-day series. Measured (#218):
    // under this stricter rule an off-spec timed override is left in the file
    // as an orphan that no client attaches to anything - invisible rather than
    // duplicated - so the asymmetry costs nothing today.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=DAILY;COUNT=4',
      'SUMMARY:Dia',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID;VALUE=DATE:20260106',
      'DTSTART;VALUE=DATE:20260106',
      'DTEND;VALUE=DATE:20260107',
      'SUMMARY:Lo de antes',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = overrideInstanceIcs(allDay, 'a1', new Date(2026, 0, 6), {
      title: 'Solo ese dia',
      start: new Date(2026, 0, 6),
      end: new Date(2026, 0, 7),
      allDay: true
    })

    expect(lines(out, /^RECURRENCE-ID/)).toEqual(['RECURRENCE-ID;VALUE=DATE:20260106'])
    expect(lines(out, /^SUMMARY/)).toEqual(['SUMMARY:Dia', 'SUMMARY:Solo ese dia'])
  })

  it('does not delete the event it is editing when the object is all overrides', () => {
    // A calendar object can hold only detached instances - what is left after
    // every occurrence of a series has been edited one by one. The event
    // chosen to edit then carries a RECURRENCE-ID itself, and without the
    // identity check it matches its own slot and is removed from the file
    // before the new override is written.
    const onlyOverrides = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:o1',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID:20260105T090000Z',
      'DTSTART:20260105T100000Z',
      'DTEND:20260105T110000Z',
      'SUMMARY:Suelta',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = overrideInstanceIcs(onlyOverrides, 'o1', new Date('2026-01-05T09:00:00Z'), {
      title: 'Editada',
      start: new Date('2026-01-05T12:00:00Z'),
      end: new Date('2026-01-05T13:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^SUMMARY/)).toEqual(['SUMMARY:Suelta', 'SUMMARY:Editada'])
  })

  it('adds the VTIMEZONE the override needs to a file that has none', () => {
    // A series written in UTC carries no VTIMEZONE. Overriding one instance
    // writes it in the device zone, and a TZID nothing in the file defines is
    // a time no reader can resolve: the server may refuse the write, and a
    // client that accepts it has to guess.
    const utcSeries = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:u1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260105T100000Z',
      'DTEND:20260105T110000Z',
      'RRULE:FREQ=DAILY;COUNT=4',
      'SUMMARY:R',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const out = overrideInstanceIcs(utcSeries, 'u1', new Date('2026-01-06T10:00:00Z'), {
      title: 'Solo esa',
      start: new Date('2026-01-06T12:00:00Z'),
      end: new Date('2026-01-06T13:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^TZID:/)).toEqual(['TZID:Europe/Berlin'])
    expect(lines(out, /^DTSTART;TZID/)).toEqual(['DTSTART;TZID=Europe/Berlin:20260106T130000'])
  })

  it('takes the UID of the master in the file, not the one it was asked about', () => {
    // `editableEvent` falls back to the first master when no VEVENT carries the
    // UID asked for, which is what happens when the href and the UID inside the
    // object disagree. The override has to belong to the event that is actually
    // there: written with the UID of a series the file does not contain, it is
    // an orphan no client will ever attach to anything.
    const out = overrideInstanceIcs(SERIES, 'not-in-this-file', new Date('2026-02-02T09:00:00Z'), {
      title: 'Solo esa',
      start: new Date('2026-02-02T12:00:00Z'),
      end: new Date('2026-02-02T13:00:00Z'),
      allDay: false
    })

    expect(lines(out, /^UID/)).toEqual(['UID:s1', 'UID:s1', 'UID:s1'])
  })

  it('replaces the override that already existed for that event', () => {
    const jan19 = new Date('2026-01-19T09:00:00Z')
    const out = overrideInstanceIcs(SERIES, 's1', jan19, {
      title: 'Movida otra vez',
      start: new Date('2026-01-19T12:00:00Z'),
      end: new Date('2026-01-19T13:00:00Z'),
      allDay: false
    })
    expect(lines(out, /^RECURRENCE-ID/)).toHaveLength(1)
    const edited = parseEvents(out, 'h').filter((e) => e.title === 'Movida otra vez')
    expect(edited).toHaveLength(1)
    expect(edited[0].start.toISOString()).toBe('2026-01-19T12:00:00.000Z')
  })
})

describe('splitSeriesIcs', () => {
  const jan26 = new Date('2026-01-26T09:00:00Z')

  it('carries every time zone of the file into the new object', () => {
    // SERIES holds one VTIMEZONE, so the loop that copies them was unwatched
    // (#167) and a second zone would have stayed behind, leaving whatever
    // refers to it floating. A file with two zones is what you get when one
    // occurrence was moved while its owner was in another country, which is
    // the situation that makes someone split a series in the first place.
    const newYork = [
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'TZOFFSETFROM:-0400',
      'TZOFFSETTO:-0500',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0400',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'END:DAYLIGHT',
      'END:VTIMEZONE'
    ].join('\r\n')
    const ics = SERIES.replace('BEGIN:VEVENT', `${newYork}\r\nBEGIN:VEVENT`)

    const { created } = splitSeriesIcs(
      ics,
      's1',
      jan26,
      {
        title: 'Desde aqui',
        start: new Date('2026-01-26T11:00:00Z'),
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    expect(lines(created!, /^TZID:/)).toEqual(['TZID:Europe/Madrid', 'TZID:America/New_York'])
  })

  it('splits an all-day series into dates, not into midnights', () => {
    // Issue #262: fifteen splits had been tested and every one of them was a
    // timed series, so the arm that writes a DATE had never run. "Change this
    // and all future events" on an all-day series is an ordinary request, and
    // getting this wrong turns 'every Monday, all day' into an event at
    // midnight in whichever zone the browser is reporting - the fault #216 was
    // about, arriving by another road. The carried EXDATE and RDATE come with
    // it: an all-day series has no TZID to copy onto them.
    const ALL_DAY = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'EXDATE;VALUE=DATE:20260112',
      'RDATE;VALUE=DATE:20260208',
      'SUMMARY:Inventario',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const { created } = splitSeriesIcs(
      ALL_DAY,
      'a1',
      new Date(2026, 0, 26),
      {
        title: 'Inventario',
        start: new Date(2026, 0, 26),
        end: new Date(2026, 0, 27),
        allDay: true
      },
      'new-uid'
    )

    // A DATE, with no time and no zone attached to it.
    expect(lines(created!, /^DTSTART/)).toEqual(['DTSTART;VALUE=DATE:20260126'])
    expect(lines(created!, /^DTEND/)).toEqual(['DTEND;VALUE=DATE:20260127'])
    expect(created!).not.toMatch(/DTSTART[^\r\n]*T\d{6}/)
    // The RDATE after the cut travels, as a date and without a TZID; the
    // EXDATE before it stays behind in the original object.
    expect(lines(created!, /^RDATE/)).toEqual(['RDATE;VALUE=DATE:20260208'])
    expect(lines(created!, /^EXDATE/)).toEqual([])
    // Read back the way the grid reads it: still all-day occurrences.
    const parsed = parseEvents(created!, 'h')
    expect(parsed.length).toBeGreaterThan(0)
    expect(parsed.every((e) => e.allDay)).toBe(true)
  })

  it('pins both ends of the new series to the zone, not just its start', () => {
    // Every fixture here is written in Europe/Madrid and the suite runs in
    // Europe/Berlin, two zones that share an offset all year round, so a
    // floating DTEND reads back exactly like a Madrid one and a missing TZID
    // is invisible by construction (#216). New York is four hours off, which
    // is what makes the hole visible: read back, the events of the new series
    // ended four hours before they started.
    const NY_TZ = [
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'TZOFFSETFROM:-0400',
      'TZOFFSETTO:-0500',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'END:STANDARD',
      'END:VTIMEZONE'
    ]
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      ...NY_TZ,
      'BEGIN:VEVENT',
      'UID:ny',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=America/New_York:20260105T100000',
      'DTEND;TZID=America/New_York:20260105T110000',
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'SUMMARY:Reunion',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const { created } = splitSeriesIcs(
      ics,
      'ny',
      new Date('2026-01-26T15:00:00Z'),
      {
        title: 'Desde aqui',
        start: new Date('2026-01-26T15:00:00Z'),
        end: new Date('2026-01-26T16:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    expect(lines(created!, /^DTEND/)).toEqual(['DTEND;TZID=America/New_York:20260126T110000'])
    const [first] = parseEvents(created!, 'h')
    expect(first.end.getTime() - first.start.getTime()).toBe(3_600_000)
  })

  it('keeps the past in the original object and starts a new series at the edit', () => {
    const { truncated, created } = splitSeriesIcs(
      SERIES,
      's1',
      jan26,
      {
        title: 'Desde aqui',
        start: new Date('2026-01-26T11:00:00Z'),
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(truncated).not.toBeNull()
    expect(created).not.toBeNull()
    // The old object ends before the 26th.
    expect(lines(truncated!, /^RRULE:FREQ=WEEKLY/)).toEqual([
      'RRULE:FREQ=WEEKLY;UNTIL=20260126T085959Z'
    ])
    expect(starts(truncated!)).not.toContain('2026-01-26T09:00:00.000Z')
    // The new one starts at the edited time and keeps the remaining 3 events.
    expect(created).toContain('UID:new-uid')
    expect(lines(created!, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY;COUNT=3'])
    expect(starts(created!)).toEqual([
      '2026-01-26T11:00:00.000Z',
      '2026-02-02T11:00:00.000Z',
      '2026-02-09T11:00:00.000Z'
    ])
    expect(starts(created!)).not.toContain('2026-05-04T11:00:00.000Z')
  })

  // Measured in #159: `typeof recur.count === 'number'` is the only thing
  // keeping these two shapes out of the COUNT trimming below it. A rule with no
  // COUNT answers `null`, not `undefined`, and `null - used` is a negative
  // number, so without the guard `Math.max(1, ...)` writes `COUNT=1` and every
  // occurrence after the edit disappears. The shared fixture carries COUNT=6,
  // which is the half that was already covered.
  const fromJan26 = {
    title: 'Reunion',
    start: new Date('2026-01-26T09:00:00Z'),
    end: new Date('2026-01-26T10:00:00Z'),
    allDay: false
  }

  it('keeps an open-ended series open-ended', () => {
    const endless = SERIES.replace('RRULE:FREQ=WEEKLY;COUNT=6', 'RRULE:FREQ=WEEKLY')

    const { created } = splitSeriesIcs(endless, 's1', jan26, fromJan26, 'new-uid')

    expect(lines(created!, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY'])
  })

  it('keeps the UNTIL of a series that ends on a date, and adds no COUNT to it', () => {
    // COUNT and UNTIL are mutually exclusive (RFC 5545 section 3.3.10), so the
    // broken version writes a rule no other client should accept either.
    const untilSeries = SERIES.replace(
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'RRULE:FREQ=WEEKLY;UNTIL=20260302T090000Z'
    )

    const { created } = splitSeriesIcs(untilSeries, 's1', jan26, fromJan26, 'new-uid')

    expect(lines(created!, /^RRULE:FREQ=WEEKLY/)).toEqual([
      'RRULE:FREQ=WEEKLY;UNTIL=20260302T090000Z'
    ])
  })

  it('leaves the overrides before the cut behind and carries the ones after it', () => {
    const withLater = SERIES.replace(
      'END:VCALENDAR',
      [
        'BEGIN:VEVENT',
        'UID:s1',
        'DTSTAMP:20260101T000000Z',
        'RECURRENCE-ID;TZID=Europe/Madrid:20260202T100000',
        'DTSTART;TZID=Europe/Madrid:20260202T160000',
        'DTEND;TZID=Europe/Madrid:20260202T170000',
        'SUMMARY:Tarde',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    const jan26 = new Date('2026-01-26T09:00:00Z')
    const { truncated, created } = splitSeriesIcs(
      withLater,
      's1',
      jan26,
      {
        title: 'Reunion',
        start: jan26,
        end: new Date('2026-01-26T10:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(lines(truncated!, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000'
    ])
    // The later exception keeps its own time and only its slot moves with the series.
    expect(lines(created!, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260202T100000'
    ])
    const moved = parseEvents(created!, 'h').find((e) => e.title === 'Tarde')
    expect(moved?.start.toISOString()).toBe('2026-02-02T15:00:00.000Z')
  })

  it('inherits the PRODID of the file it came from', () => {
    // The new object is a sibling of the old one in the same calendar, written
    // by whoever wrote the original. Stamping this app's own PRODID on it would
    // claim authorship of a series it only cut in two.
    const { created } = splitSeriesIcs(SERIES, 's1', jan26, fromJan26, 'new-uid')

    expect(lines(created!, /^PRODID/)).toEqual(['PRODID:x'])
  })

  it('rewrites both dates when the split also changes the kind of the series', () => {
    // "This and following" plus a switch from all-day to timed: the new series
    // cannot inherit the slot of the old kind, so both ends are written from
    // the edit. Without this the new object would go out with no DTSTART at
    // all, which is not an event.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=DAILY;COUNT=6',
      'SUMMARY:Dia',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const { created } = splitSeriesIcs(
      allDay,
      'a1',
      new Date('2026-01-08T00:00:00Z'),
      {
        title: 'Con hora',
        start: new Date('2026-01-08T09:00:00Z'),
        end: new Date('2026-01-08T10:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    // The VTIMEZONE this writes carries DTSTARTs of its own, so match the day.
    expect(lines(created!, /^DTSTART[^:]*:20260108/)).toEqual([
      'DTSTART;TZID=Europe/Berlin:20260108T100000'
    ])
    expect(lines(created!, /^DTEND/)).toEqual(['DTEND;TZID=Europe/Berlin:20260108T110000'])
  })

  it('does not trim a rule the user just changed', () => {
    // The COUNT trimming exists because the old rule already counted the
    // instances before the cut. A rule the user typed counts from the new
    // DTSTART, so trimming it would quietly take events away from the number
    // they asked for.
    const { created } = splitSeriesIcs(
      SERIES,
      's1',
      jan26,
      { ...fromJan26, rrule: 'FREQ=DAILY;COUNT=5' },
      'new-uid'
    )

    expect(lines(created!, /^RRULE:FREQ=DAILY/)).toEqual(['RRULE:FREQ=DAILY;COUNT=5'])
  })

  it('never trims a COUNT down to zero', () => {
    // `COUNT=0` is not a rule (RFC 5545 section 3.3.10 requires a positive
    // integer): the new series would hold a rule no client can expand and the
    // event the user was editing would vanish on reload. Reachable with a cut
    // past the last instance, measured here with a four-day series cut in a
    // fortnight's time.
    const daily = SERIES.replace('RRULE:FREQ=WEEKLY;COUNT=6', 'RRULE:FREQ=DAILY;COUNT=4')
    const far = new Date('2026-01-20T09:00:00Z')

    const { created } = splitSeriesIcs(
      daily,
      's1',
      far,
      { title: 'R', start: far, end: new Date('2026-01-20T10:00:00Z'), allDay: false },
      'new-uid'
    )

    expect(lines(created!, /^RRULE:FREQ=DAILY/)).toEqual(['RRULE:FREQ=DAILY;COUNT=1'])
  })

  it('shifts the exclusions that travel by the same offset as the series', () => {
    // An EXDATE names an instance of the rule. Carried over unshifted while the
    // series moves, it names nothing, and the occurrence the user had deleted
    // comes back.
    const withExdate = SERIES.replace(
      'EXDATE;TZID=Europe/Madrid:20260112T100000',
      'EXDATE;TZID=Europe/Madrid:20260202T100000'
    )

    const { created } = splitSeriesIcs(
      withExdate,
      's1',
      jan26,
      {
        title: 'Reunion',
        start: new Date('2026-01-26T11:00:00Z'), // two hours later than its slot
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    expect(lines(created!, /^EXDATE/)).toEqual(['EXDATE;TZID=Europe/Madrid:20260202T120000'])
    expect(starts(created!)).not.toContain('2026-02-02T11:00:00.000Z')
  })

  it('leaves behind an override of the old kind when the new series is timed', () => {
    // An override is matched to its instance by RECURRENCE-ID, and a DATE
    // RECURRENCE-ID cannot name an instance of a timed series. Carried over it
    // would be an orphan the user cannot see or delete.
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=DAILY;COUNT=6',
      'SUMMARY:Dia',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:a1',
      'DTSTAMP:20260101T000000Z',
      'RECURRENCE-ID;VALUE=DATE:20260109',
      'DTSTART;VALUE=DATE:20260109',
      'DTEND;VALUE=DATE:20260110',
      'SUMMARY:Ese dia otra cosa',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    const { created } = splitSeriesIcs(
      allDay,
      'a1',
      new Date('2026-01-08T00:00:00Z'),
      {
        title: 'Con hora',
        start: new Date('2026-01-08T09:00:00Z'),
        end: new Date('2026-01-08T10:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    expect(lines(created!, /^RECURRENCE-ID/)).toEqual([])
  })

  it('gives the overrides that travel the new UID and the new slot', () => {
    // The existing cases all split without moving the event, which leaves both
    // halves of this unasserted (#218). An override that keeps the old UID
    // belongs to an event that is no longer in the file, and one whose
    // RECURRENCE-ID was not shifted names an instance the new rule never
    // produces: either way the user's edit to that one occurrence is lost.
    const withLater = SERIES.replace(
      'END:VCALENDAR',
      [
        'BEGIN:VEVENT',
        'UID:s1',
        'DTSTAMP:20260101T000000Z',
        'RECURRENCE-ID;TZID=Europe/Madrid:20260202T100000',
        'DTSTART;TZID=Europe/Madrid:20260202T160000',
        'DTEND;TZID=Europe/Madrid:20260202T170000',
        'SUMMARY:Tarde',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )

    const { created } = splitSeriesIcs(
      withLater,
      's1',
      jan26,
      {
        title: 'Reunion',
        start: new Date('2026-01-26T11:00:00Z'), // two hours later than its slot
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )

    expect(lines(created!, /^UID/)).toEqual(['UID:new-uid', 'UID:new-uid'])
    expect(lines(created!, /^RECURRENCE-ID/)).toEqual([
      'RECURRENCE-ID;TZID=Europe/Madrid:20260202T120000'
    ])
    const moved = parseEvents(created!, 'h').find((e) => e.title === 'Tarde')
    expect(moved?.start.toISOString()).toBe('2026-02-02T15:00:00.000Z')
  })

  it('does not carry the override of the event being edited: it is the new DTSTART', () => {
    const { created } = splitSeriesIcs(
      SERIES,
      's1',
      new Date('2026-01-19T09:00:00Z'),
      {
        title: 'Desde aqui',
        start: new Date('2026-01-19T15:00:00Z'),
        end: new Date('2026-01-19T16:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(lines(created!, /^RECURRENCE-ID/)).toEqual([])
    const instances = parseEvents(created!, 'h')
    expect(instances).toHaveLength(4)
    expect(instances[0].start.toISOString()).toBe('2026-01-19T15:00:00.000Z')
    expect(instances[0].title).toBe('Desde aqui')
  })

  it('carries the EXDATEs after the cut and leaves the earlier ones behind', () => {
    const withExdate = SERIES.replace(
      'EXDATE;TZID=Europe/Madrid:20260112T100000',
      'EXDATE;TZID=Europe/Madrid:20260112T100000\r\nEXDATE;TZID=Europe/Madrid:20260202T100000'
    )
    const { truncated, created } = splitSeriesIcs(
      withExdate,
      's1',
      jan26,
      {
        title: 'x',
        start: jan26,
        end: new Date('2026-01-26T10:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(lines(truncated!, /^EXDATE/)).toEqual(['EXDATE;TZID=Europe/Madrid:20260112T100000'])
    expect(lines(created!, /^EXDATE/)).toEqual(['EXDATE;TZID=Europe/Madrid:20260202T100000'])
  })

  it('returns no split when the event is the first of the series', () => {
    const split = splitSeriesIcs(
      SERIES,
      's1',
      new Date('2026-01-05T09:00:00Z'),
      {
        title: 'x',
        start: new Date('2026-01-05T11:00:00Z'),
        end: new Date('2026-01-05T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(split).toEqual({ truncated: null, created: null })
  })
})

describe('a stored body with no series in it', () => {
  // Issue #262: every writer begins by finding the master and throwing if there
  // is none, and not one of those five guards had ever run. They are reachable
  // from a real server - a resource holding only a VTODO, an empty VCALENDAR, a
  // body another client rewrote without the VEVENT - and what matters is that
  // they refuse rather than carry on and PUT a corrupt object over the user's
  // data. The message ends up in front of the user, so it is pinned too.
  const VTODO_ONLY = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:x',
    'BEGIN:VTODO',
    'UID:s1',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Comprar pan',
    'END:VTODO',
    'END:VCALENDAR',
    ''
  ].join('\r\n')
  const EMPTY = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'END:VCALENDAR', ''].join('\r\n')
  const fields = {
    title: 'Reunion',
    start: new Date('2026-01-26T09:00:00Z'),
    end: new Date('2026-01-26T10:00:00Z'),
    allDay: false
  }
  const jan26 = new Date('2026-01-26T09:00:00Z')

  it('refuses every series edit on a resource that holds only a VTODO', () => {
    const noVevent = /No VEVENT found in calendar data/
    expect(() => patchSeriesIcs(VTODO_ONLY, 's1', fields)).toThrow(noVevent)
    expect(() => excludeOccurrenceIcs(VTODO_ONLY, 's1', jan26, false)).toThrow(noVevent)
    expect(() => truncateSeriesIcs(VTODO_ONLY, 's1', jan26)).toThrow(noVevent)
    expect(() => overrideInstanceIcs(VTODO_ONLY, 's1', jan26, fields)).toThrow(noVevent)
    expect(() => splitSeriesIcs(VTODO_ONLY, 's1', jan26, fields, 'new-uid')).toThrow(noVevent)
  })

  it('refuses them on an empty VCALENDAR too', () => {
    // The same answer by a different road: there is no subcomponent at all
    // rather than one of the wrong kind.
    expect(() => patchSeriesIcs(EMPTY, 's1', fields)).toThrow(/No VEVENT/)
    expect(() => splitSeriesIcs(EMPTY, 's1', jan26, fields, 'new-uid')).toThrow(/No VEVENT/)
  })

  it('declines to split a series that has no DTSTART, rather than guessing', () => {
    // Issue #262: `if (!masterStart) throw new Error('A recurring series needs
    // a DTSTART')` is unreachable, measured rather than argued - splitSeriesIcs
    // runs truncateSeriesIcs first, and that returns null for a master with no
    // start, so the split is already over before its own guard is read. What
    // the caller sees is the null pair, which is what this pins; the throw is
    // documented in place.
    const noStart = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:s1',
      'DTSTAMP:20260101T000000Z',
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'SUMMARY:Reunion',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n')

    expect(splitSeriesIcs(noStart, 's1', jan26, fields, 'new-uid')).toEqual({
      truncated: null,
      created: null
    })
  })
})

describe('editing the same event twice', () => {
  it('keeps the second edit on that event alone', () => {
    const jan26 = new Date('2026-01-26T09:00:00Z')
    const first = overrideInstanceIcs(SERIES, 's1', jan26, {
      title: 'Editado',
      start: new Date('2026-01-26T11:00:00Z'),
      end: new Date('2026-01-26T12:00:00Z'),
      allDay: false
    })
    // The reload parses the object again: the edited event must still know the
    // series and its slot, or the next save would fall back to the whole series.
    const edited = parseEvents(first, 'h').find((e) => e.title === 'Editado')!
    expect(edited.seriesUid).toBe('s1')
    expect(edited.recurrenceId?.toISOString()).toBe('2026-01-26T09:00:00.000Z')
    const second = overrideInstanceIcs(first, edited.seriesUid!, edited.recurrenceId!, {
      title: 'Editado otra vez',
      start: new Date('2026-01-26T14:00:00Z'),
      end: new Date('2026-01-26T15:00:00Z'),
      allDay: false
    })
    const before = starts(first)
    const after = starts(second)
    expect(after.filter((s) => !before.includes(s))).toEqual(['2026-01-26T14:00:00.000Z'])
    expect(after).toHaveLength(before.length)
    expect(lines(second, /^DTSTART;TZID=Europe\/Madrid:20260105T100000/)).toHaveLength(1)
  })
})

describe('CalDavClient conditional writes', () => {
  afterEach(() => vi.unstubAllGlobals())
  const href = 'https://cloud.example/caldav/u/cal/s1.ics'

  function stubFetch(status = 204) {
    const calls: { method: string; headers: Record<string, string> }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        calls.push({
          method: init.method ?? 'GET',
          headers: (init.headers ?? {}) as Record<string, string>
        })
        if ((init.method ?? 'GET') === 'GET')
          return new Response(SERIES, { status: 200, headers: { ETag: '"v1"' } })
        return new Response(null, { status, headers: { ETag: '"v2"' } })
      })
    )
    return calls
  }

  it('a series edit is a PUT with If-Match of the GET it is based on', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.patchRecurringEvent(
      href,
      's1',
      {
        title: 'x',
        start: new Date('2026-02-02T09:00:00Z'),
        end: new Date('2026-02-02T10:00:00Z'),
        allDay: false
      },
      new Date('2026-02-02T09:00:00Z')
    )
    expect(calls.find((c) => c.method === 'PUT')?.headers['If-Match']).toBe('"v1"')
  })

  it('a concurrent change surfaces as an error instead of being overwritten', async () => {
    stubFetch(412)
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await expect(
      c.deleteOccurrence(href, {
        uid: 's1_1',
        seriesUid: 's1',
        title: 'x',
        allDay: false,
        calendarHref: href,
        start: new Date('2026-01-26T09:00:00Z'),
        end: new Date('2026-01-26T10:00:00Z'),
        // Carried even though this test is about the 412: an occurrence of a
        // series always has one (#240), and a fixture without it was the only
        // thing in 1,430 tests reaching the fallback for a missing one.
        recurrenceId: new Date('2026-01-26T09:00:00Z')
      })
    ).rejects.toThrow('412')
  })

  it('a new event is created with If-None-Match: *', async () => {
    const calls = stubFetch(201)
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.saveEvent({
      uid: 'n1',
      title: 'x',
      allDay: false,
      calendarHref: 'https://cloud.example/caldav/u/cal/n1.ics',
      start: new Date('2026-01-26T09:00:00Z'),
      end: new Date('2026-01-26T10:00:00Z')
    })
    expect(calls[0].headers['If-None-Match']).toBe('*')
  })

  it('"this and following" truncates with If-Match instead of deleting', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.deleteSeriesFrom(href, {
      uid: 's1_3',
      seriesUid: 's1',
      title: 'x',
      allDay: false,
      calendarHref: href,
      start: new Date('2026-01-19T15:00:00Z'),
      end: new Date('2026-01-19T16:00:00Z'),
      recurrenceId: new Date('2026-01-19T09:00:00Z')
    })
    const put = calls.find((c) => c.method === 'PUT')
    expect(put?.headers['If-Match']).toBe('"v1"')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('"this and following" deletes the object when the cut is the first instance', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.deleteSeriesFrom(href, {
      uid: 's1_1',
      seriesUid: 's1',
      title: 'x',
      allDay: false,
      calendarHref: href,
      start: new Date('2026-01-05T09:00:00Z'),
      end: new Date('2026-01-05T10:00:00Z'),
      recurrenceId: new Date('2026-01-05T09:00:00Z')
    })
    const del = calls.find((c) => c.method === 'DELETE')
    expect(del?.headers['If-Match']).toBe('"v1"')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('"this event" writes an override with If-Match and no new object', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.updateInstance(
      href,
      {
        uid: 's1_4',
        seriesUid: 's1',
        title: 'x',
        allDay: false,
        calendarHref: href,
        start: new Date('2026-01-26T09:00:00Z'),
        end: new Date('2026-01-26T10:00:00Z'),
        recurrenceId: new Date('2026-01-26T09:00:00Z')
      },
      {
        title: 'x',
        start: new Date('2026-01-26T11:00:00Z'),
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      }
    )
    const puts = calls.filter((c) => c.method === 'PUT')
    expect(puts).toHaveLength(1)
    expect(puts[0].headers['If-Match']).toBe('"v1"')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('"this and following" writes the truncated object and a new one', async () => {
    const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        calls.push({
          method,
          url,
          headers: (init.headers ?? {}) as Record<string, string>,
          body: init.body as string | undefined
        })
        if (method === 'GET')
          return new Response(SERIES, { status: 200, headers: { ETag: '"v1"' } })
        return new Response(null, { status: 201, headers: { ETag: '"v2"' } })
      })
    )
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.updateSeriesFrom(
      href,
      {
        uid: 's1_4',
        seriesUid: 's1',
        title: 'x',
        allDay: false,
        calendarHref: href,
        start: new Date('2026-01-26T09:00:00Z'),
        end: new Date('2026-01-26T10:00:00Z'),
        recurrenceId: new Date('2026-01-26T09:00:00Z')
      },
      {
        title: 'x',
        start: new Date('2026-01-26T11:00:00Z'),
        end: new Date('2026-01-26T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    const puts = calls.filter((c) => c.method === 'PUT')
    expect(puts).toHaveLength(2)
    expect(puts[0].url).toBe(href)
    expect(puts[0].headers['If-Match']).toBe('"v1"')
    // The new object goes in the collection, not inside the series resource.
    expect(puts[1].url).toBe('https://cloud.example/caldav/u/cal/new-uid.ics')
    expect(puts[1].headers['If-None-Match']).toBe('*')
  })

  it('"this and following" on the first event just moves the series', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.updateSeriesFrom(
      href,
      {
        uid: 's1_1',
        seriesUid: 's1',
        title: 'x',
        allDay: false,
        calendarHref: href,
        start: new Date('2026-01-05T09:00:00Z'),
        end: new Date('2026-01-05T10:00:00Z'),
        recurrenceId: new Date('2026-01-05T09:00:00Z')
      },
      {
        title: 'x',
        start: new Date('2026-01-05T11:00:00Z'),
        end: new Date('2026-01-05T12:00:00Z'),
        allDay: false
      },
      'new-uid'
    )
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
  })

  it('creating a calendar whose name is taken retries under another name', async () => {
    const urls: string[] = []
    let first = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        if (first) {
          first = false
          return new Response('exists', { status: 405, statusText: 'Method Not Allowed' })
        }
        return new Response(null, { status: 201 })
      })
    )
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    const cal = await c.createCalendar('Trabajo', '#ff0000')
    expect(urls).toHaveLength(2)
    expect(urls[0]).toBe('https://cloud.example/caldav/u/trabajo/')
    expect(cal.href).toMatch(/^https:\/\/cloud\.example\/caldav\/u\/trabajo-[a-z0-9]+\/$/)
  })
})

describe('a browser that reports UTC as the user zone', () => {
  // Both writers choose between a TZID parameter and a UTC `Z` suffix with the
  // same condition, and UTC is the case that has to take the second branch: a
  // `TZID=UTC` names a time zone definition the file does not carry, and a
  // VTIMEZONE for UTC is not something to write either. Measured in #143 -
  // dropping `zone !== 'UTC'` from either writer passed all 1043 tests.
  const utc = <T>(run: () => T): T => withReportedZone('UTC', run)

  const ALL_DAY = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:x',
    'BEGIN:VEVENT',
    'UID:ad',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;VALUE=DATE:20260105',
    'DTEND;VALUE=DATE:20260106',
    'RRULE:FREQ=WEEKLY;COUNT=4',
    'SUMMARY:Semana',
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n')

  it('gives an hour to an all-day series without inventing a TZID', () => {
    // Switching all-day to timed is the edit that rewrites both dates from the
    // user's zone, which is the only way into that branch of patchSeriesIcs.
    const out = utc(() =>
      patchSeriesIcs(ALL_DAY, 'ad', {
        title: 'Semana',
        start: new Date('2026-01-05T08:00:00Z'),
        end: new Date('2026-01-05T09:00:00Z'),
        allDay: false,
        rrule: 'FREQ=WEEKLY;COUNT=4'
      })
    )

    expect(lines(out, /^DTSTART/)).toEqual(['DTSTART:20260105T080000Z'])
    expect(lines(out, /^DTEND/)).toEqual(['DTEND:20260105T090000Z'])
    expect(out).not.toContain('BEGIN:VTIMEZONE')
  })

  it('still writes a TZID for a zone that is one', () => {
    // The counterpart, and the reason this is a condition and not a deletion:
    // the same edit in a real zone has to carry the TZID and the VTIMEZONE that
    // defines it. Measured in #143 - without this, turning the condition off
    // entirely passed the suite, since UTC was the only case asserted.
    const out = patchSeriesIcs(ALL_DAY, 'ad', {
      title: 'Semana',
      start: new Date('2026-01-05T08:00:00Z'), // 09:00 Berlin, the test zone
      end: new Date('2026-01-05T09:00:00Z'),
      allDay: false,
      rrule: 'FREQ=WEEKLY;COUNT=4'
    })

    // Filtered on the parameter: the VTIMEZONE this writes carries DTSTARTs of
    // its own, which is itself part of the answer being right.
    expect(lines(out, /^DTSTART;TZID/)).toEqual(['DTSTART;TZID=Europe/Berlin:20260105T090000'])
    expect(out).toContain('TZID:Europe/Berlin')
  })

  it('writes an overridden occurrence in the same form', () => {
    // overrideInstanceIcs goes through the other writer, the absolute one, and
    // the condition there is a copy of the same rule.
    const out = utc(() =>
      overrideInstanceIcs(SERIES, 's1', new Date('2026-01-26T09:00:00Z'), {
        title: 'Solo esta',
        start: new Date('2026-01-26T12:00:00Z'),
        end: new Date('2026-01-26T13:00:00Z'),
        allDay: false,
        rrule: 'FREQ=WEEKLY;COUNT=6'
      })
    )

    // The master keeps its own Madrid times; only the override is written now,
    // which is why these are asserted as the last of each kind rather than all.
    const starts = lines(out, /^DTSTART/)
    expect(starts[starts.length - 1]).toBe('DTSTART:20260126T120000Z')
    const ends = lines(out, /^DTEND/)
    expect(ends[ends.length - 1]).toBe('DTEND:20260126T130000Z')
  })
})

// ---------------------------------------------------------------------------
// Issue #199: the arguments the client hands the series writers. Each of the
// methods below picks a uid, an instant and a shape out of the occurrence the
// user clicked, and every one of those choices passed the suite unasserted.
// ---------------------------------------------------------------------------

describe('what the client tells the series writers', () => {
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u', 'u', 't')
  const HREF = 'https://cloud.example/caldav/u/personal/s1.ics'

  // Two masters in one resource. RFC 4791 4.1 asks for one uid per resource,
  // and other clients write files like this anyway - which is what makes the
  // uid the client passes matter: `editableEvent` falls back to the first
  // master in the file when it finds no match, so a wrong uid is not an error,
  // it lands on somebody else's series.
  const TWO_SERIES = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:other-9',
    'SUMMARY:Other series',
    'DTSTART:20260302T080000Z',
    'DTEND:20260302T083000Z',
    'RRULE:FREQ=DAILY;COUNT=5',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:s1',
    'SUMMARY:Standup',
    'DTSTART:20260302T090000Z',
    'DTEND:20260302T093000Z',
    'RRULE:FREQ=DAILY;COUNT=5',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  // One series with an occurrence the user had already dragged to the evening:
  // its RECURRENCE-ID is the slot it belongs to, its DTSTART is where it sits.
  const MOVED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:s1',
    'SUMMARY:Standup',
    'DTSTART:20260302T090000Z',
    'DTEND:20260302T093000Z',
    'RRULE:FREQ=DAILY;COUNT=5',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:s1',
    'RECURRENCE-ID:20260304T090000Z',
    'SUMMARY:Standup moved',
    'DTSTART:20260304T160000Z',
    'DTEND:20260304T163000Z',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  const ALL_DAY = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:s1',
    'SUMMARY:Holiday',
    'DTSTART;VALUE=DATE:20260302',
    'DTEND;VALUE=DATE:20260303',
    'RRULE:FREQ=DAILY;COUNT=5',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  /** GET answers with `stored`; writes answer 204. Returns what was sent. */
  function stubServer(stored: string) {
    const calls: { url: string; method: string; body: string; headers: Record<string, string> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        calls.push({
          url: String(url),
          method,
          body: String(init.body ?? ''),
          headers: (init.headers ?? {}) as Record<string, string>
        })
        return method === 'GET'
          ? new Response(stored, { status: 200, headers: { ETag: '"v1"' } })
          : new Response(null, { status: 204, headers: { ETag: '"v2"' } })
      })
    )
    return calls
  }

  /** Which VEVENT, named by the field `by`, ended up carrying `property`. */
  const carriers = (ics: string, property: RegExp, by = 'SUMMARY') =>
    ics
      .split(/BEGIN:VEVENT/)
      .slice(1)
      .filter((block) => property.test(block))
      .map((block) => block.match(new RegExp(`${by}:([^\\r\\n]*)`))?.[1])

  /** An occurrence of s1 as the views hand it over. */
  const occurrence = (over: Record<string, unknown> = {}) => ({
    uid: 's1_1772614800',
    seriesUid: 's1',
    title: 'Standup',
    start: new Date(Date.UTC(2026, 2, 4, 9, 0)),
    end: new Date(Date.UTC(2026, 2, 4, 9, 30)),
    allDay: false,
    recurrenceId: new Date(Date.UTC(2026, 2, 4, 9, 0)),
    calendarHref: HREF,
    ...over
  })

  const fields = {
    title: 'Standup',
    start: new Date(Date.UTC(2026, 2, 4, 11, 0)),
    end: new Date(Date.UTC(2026, 2, 4, 11, 30)),
    allDay: false
  }

  it('excludes an occurrence of the series it was asked about', async () => {
    // `uid` on an occurrence is synthetic - the series uid with the instant
    // appended - so it matches no VEVENT in the file. Passed instead of
    // seriesUid, the fallback excludes a day of the other series in the
    // resource and leaves the one the user deleted untouched.
    const calls = stubServer(TWO_SERIES)
    await client().deleteOccurrence(HREF, occurrence())

    expect(carriers(calls[1].body, /EXDATE/)).toEqual(['Standup'])
  })

  it('excludes the slot an occurrence belongs to, not where it was moved to', async () => {
    // For an occurrence the user had already dragged elsewhere, `start` is the
    // new position and the RECURRENCE-ID is the slot the series generated.
    // EXDATE is matched against the slot, so excluding by `start` writes a date
    // no occurrence has and the day the user deleted comes back.
    const calls = stubServer(MOVED)
    await client().deleteOccurrence(
      HREF,
      occurrence({ start: new Date(Date.UTC(2026, 2, 4, 16, 0)) })
    )

    expect(calls[1].body).toContain('EXDATE:20260304T090000Z')
    expect(calls[1].body).not.toContain('EXDATE:20260304T160000Z')
  })

  it('excludes an all-day occurrence as a date rather than an instant', async () => {
    // RFC 5545 3.8.5.1: an EXDATE has to match the value type of the DTSTART it
    // excludes. Written as a UTC timestamp against a DATE-valued series it
    // matches nothing, so the deleted day reappears.
    const calls = stubServer(ALL_DAY)
    await client().deleteOccurrence(
      HREF,
      occurrence({
        allDay: true,
        start: new Date(Date.UTC(2026, 2, 4)),
        end: new Date(Date.UTC(2026, 2, 5)),
        recurrenceId: new Date(Date.UTC(2026, 2, 4))
      })
    )

    expect(calls[1].body).toContain('EXDATE;VALUE=DATE:20260304')
  })

  it('overrides an instance of the series it was asked about', async () => {
    // Same choice as the exclusion above, on the write that edits one
    // occurrence: with the instance's own uid the override is attached to the
    // other series and the edited day is left as it was.
    const calls = stubServer(TWO_SERIES)
    await client().updateInstance(HREF, occurrence(), fields)

    // Named by uid rather than by summary: the override carries the title the
    // user typed either way, so the summary cannot tell the two apart.
    expect(carriers(calls[1].body, /RECURRENCE-ID/, 'UID')).toEqual(['s1'])
  })

  it('splits a series into the old object and a new one beside it', async () => {
    // "This and following" keeps the occurrences before the cut on the
    // resource that holds them and writes the ones from the cut on as a new
    // object in the same collection. PUT onto the same href instead and the
    // second write erases the first.
    const calls = stubServer(TWO_SERIES)
    await client().updateSeriesFrom(HREF, occurrence(), fields, 'new-1')

    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT', 'PUT'])
    expect(calls[1].url).toBe(HREF)
    expect(calls[1].headers['If-Match']).toBe('"v1"')
    expect(calls[2].url).toBe('https://cloud.example/caldav/u/personal/new-1.ics')
    expect(calls[2].headers['If-None-Match']).toBe('*')
  })

  it('edits the series in place when the cut falls on its first occurrence', async () => {
    // Nothing is left behind to keep, so there is no split to write: the edit
    // is an ordinary series edit, and the method has to stop there. Falling
    // through writes a second object holding a copy of the same series.
    const calls = stubServer(TWO_SERIES)
    await client().updateSeriesFrom(
      HREF,
      occurrence({
        start: new Date(Date.UTC(2026, 2, 2, 9, 0)),
        recurrenceId: new Date(Date.UTC(2026, 2, 2, 9, 0))
      }),
      { ...fields, start: new Date(Date.UTC(2026, 2, 2, 11, 0)) },
      'new-1'
    )

    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT'])
    expect(calls[1].url).toBe(HREF)
  })

  it('deletes the whole object when the truncation starts at the first occurrence', async () => {
    // "Delete this and following" from the first instance means no occurrence
    // survives. Truncating instead would leave a series with no occurrences on
    // the server - an object no client can show and the user cannot reach.
    const calls = stubServer(TWO_SERIES)
    await client().deleteSeriesFrom(
      HREF,
      occurrence({
        start: new Date(Date.UTC(2026, 2, 2, 9, 0)),
        recurrenceId: new Date(Date.UTC(2026, 2, 2, 9, 0))
      })
    )

    expect(calls.map((c) => c.method)).toEqual(['GET', 'DELETE'])
    expect(calls[1].headers['If-Match']).toBe('"v1"')
  })

  it('refuses to write when the stored body cannot be parsed', async () => {
    // Every series method wraps its parse in the same try/catch, and the point
    // of it is to stop before the PUT: swallowed, the write goes out built from
    // whatever the failed parse left behind.
    const calls = stubServer('not an iCalendar file at all')

    await expect(client().deleteOccurrence(HREF, occurrence())).rejects.toThrow(
      /Failed to parse existing calendar data/
    )
    expect(calls.map((c) => c.method)).toEqual(['GET'])
  })
})
