import { describe, it, expect, afterEach, vi } from 'vitest'
import { patchSeriesIcs, excludeOccurrenceIcs, truncateSeriesIcs, parseEvents, CalDavClient } from './caldav'

// Regression tests for editing and deleting inside a recurring series
// (review 2026-12). Each one failed before the fix.

const VTZ = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Madrid',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
]

// Weekly on Mondays 10:00 Madrid from 5 Jan 2026, 12 Jan deleted, 19 Jan moved to 16:00.
const SERIES = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', ...VTZ,
  'BEGIN:VEVENT', 'UID:s1', 'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=Europe/Madrid:20260105T100000', 'DTEND;TZID=Europe/Madrid:20260105T110000',
  'RRULE:FREQ=WEEKLY;COUNT=6', 'EXDATE;TZID=Europe/Madrid:20260112T100000',
  'SUMMARY:Reunion', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:s1', 'DTSTAMP:20260101T000000Z', 'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000',
  'DTSTART;TZID=Europe/Madrid:20260119T160000', 'DTEND;TZID=Europe/Madrid:20260119T170000',
  'SUMMARY:Reunion movida', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n')

const lines = (ics: string, re: RegExp) => ics.split('\r\n').filter((l) => re.test(l))
const starts = (ics: string) =>
  parseEvents(ics, 'h').map((e) => e.start.toISOString()).sort()

describe('patchSeriesIcs', () => {
  // The occurrence of 2 Feb as the app loaded it: 10:00 Madrid = 09:00Z.
  const occ = { start: new Date('2026-02-02T09:00:00Z'), end: new Date('2026-02-02T10:00:00Z') }

  it('renaming from a later occurrence keeps the start of the series', () => {
    const out = patchSeriesIcs(SERIES, 's1', { title: 'Renombrada', ...occ, allDay: false, rrule: 'FREQ=WEEKLY;COUNT=6' }, occ.start)
    expect(lines(out, /^DTSTART;TZID/)[0]).toBe('DTSTART;TZID=Europe/Madrid:20260105T100000')
    expect(starts(out)).toEqual(starts(SERIES)) // same instances, nothing lost
    expect(out).toContain('SUMMARY:Renombrada')
    expect(out).toContain('TRIGGER:-PT10M') // the alarm survives
  })

  it('moving one occurrence by an hour moves the series, exceptions included', () => {
    const moved = { start: new Date('2026-02-02T10:00:00Z'), end: new Date('2026-02-02T11:00:00Z') }
    const out = patchSeriesIcs(SERIES, 's1', { title: 'Reunion', ...moved, allDay: false, rrule: 'FREQ=WEEKLY;COUNT=6' }, occ.start)
    expect(lines(out, /^DTSTART;TZID/)[0]).toBe('DTSTART;TZID=Europe/Madrid:20260105T110000')
    expect(lines(out, /^DTEND;TZID/)[0]).toBe('DTEND;TZID=Europe/Madrid:20260105T120000')
    expect(lines(out, /^EXDATE/)).toEqual(['EXDATE;TZID=Europe/Madrid:20260112T110000'])
    expect(lines(out, /^RECURRENCE-ID/)).toEqual(['RECURRENCE-ID;TZID=Europe/Madrid:20260119T110000'])
    // 12 Jan stays deleted and 19 Jan keeps its own time.
    const s = starts(out)
    expect(s).not.toContain('2026-01-12T10:00:00.000Z')
    expect(s).toContain('2026-01-19T15:00:00.000Z')
  })

  it('never writes a UTC value under a TZID', () => {
    const moved = { start: new Date('2026-02-02T10:00:00Z'), end: new Date('2026-02-02T11:00:00Z') }
    const out = patchSeriesIcs(SERIES, 's1', { title: 'x', ...moved, allDay: false }, occ.start)
    expect(lines(out, /TZID=[^:]+:\d{8}T\d{6}Z$/)).toEqual([])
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

describe('truncateSeriesIcs', () => {
  // 19 Jan is the moved occurrence's RECURRENCE-ID: 10:00 Madrid = 09:00Z.
  const rid = new Date('2026-01-19T09:00:00Z')

  it('keeps what happened before the cut and stops the rule there', () => {
    const out = truncateSeriesIcs(SERIES, 's1', rid, false)!
    expect(out).not.toBeNull()
    expect(lines(out, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20260119T085959Z'])
    expect(starts(out)).toEqual(['2026-01-05T09:00:00.000Z']) // 12 Jan was already excluded
    expect(lines(out, /^RECURRENCE-ID/)).toEqual([]) // the moved 19 Jan is gone too
    expect(out).toContain('TRIGGER:-PT10M') // untouched properties survive
    expect(out).toContain('BEGIN:VTIMEZONE')
  })

  it('drops EXDATEs at or after the cut, which no longer describe anything', () => {
    // 12 Jan is an EXDATE and the cut is exactly there.
    const out = truncateSeriesIcs(SERIES, 's1', new Date('2026-01-12T09:00:00Z'), false)!
    expect(lines(out, /^EXDATE/)).toEqual([])
    expect(starts(out)).toEqual(['2026-01-05T09:00:00.000Z'])
  })

  it('removes RDATEs after the cut instead of reintroducing them', () => {
    const withRdate = SERIES.replace(
      'RRULE:FREQ=WEEKLY;COUNT=6',
      'RRULE:FREQ=WEEKLY;COUNT=6\r\nRDATE;TZID=Europe/Madrid:20260220T100000\r\nRDATE;TZID=Europe/Madrid:20260115T100000',
    )
    const out = truncateSeriesIcs(withRdate, 's1', rid, false)!
    const rdates = lines(out, /^RDATE/)
    expect(rdates).toEqual(['RDATE;TZID=Europe/Madrid:20260115T100000'])
    expect(starts(out)).toContain('2026-01-15T09:00:00.000Z')
  })

  it('returns null when the cut is the first instance', () => {
    expect(truncateSeriesIcs(SERIES, 's1', new Date('2026-01-05T09:00:00Z'), false)).toBeNull()
  })

  it('writes a DATE UNTIL for an all-day series', () => {
    const allDay = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x',
      'BEGIN:VEVENT', 'UID:ad', 'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20260105', 'DTEND;VALUE=DATE:20260106', 'RRULE:FREQ=WEEKLY;COUNT=4',
      'SUMMARY:Semana', 'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n')
    const out = truncateSeriesIcs(allDay, 'ad', new Date(2026, 0, 19), true)!
    expect(lines(out, /^RRULE:FREQ=WEEKLY/)).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20260118'])
    const kept = parseEvents(out, 'h').map((e) => e.start.getTime())
    expect(kept).toEqual([new Date(2026, 0, 5).getTime(), new Date(2026, 0, 12).getTime()])
  })
})

describe('CalDavClient conditional writes', () => {
  afterEach(() => vi.unstubAllGlobals())
  const href = 'https://cloud.example/caldav/u/cal/s1.ics'

  function stubFetch(status = 204) {
    const calls: { method: string; headers: Record<string, string> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string> })
      if ((init.method ?? 'GET') === 'GET') return new Response(SERIES, { status: 200, headers: { ETag: '"v1"' } })
      return new Response(null, { status, headers: { ETag: '"v2"' } })
    }))
    return calls
  }

  it('a series edit is a PUT with If-Match of the GET it is based on', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.patchRecurringEvent(href, 's1', {
      title: 'x', start: new Date('2026-02-02T09:00:00Z'), end: new Date('2026-02-02T10:00:00Z'), allDay: false,
    }, new Date('2026-02-02T09:00:00Z'))
    expect(calls.find((c) => c.method === 'PUT')?.headers['If-Match']).toBe('"v1"')
  })

  it('a concurrent change surfaces as an error instead of being overwritten', async () => {
    stubFetch(412)
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await expect(c.deleteOccurrence(href, {
      uid: 's1_1', seriesUid: 's1', title: 'x', allDay: false, calendarHref: href,
      start: new Date('2026-01-26T09:00:00Z'), end: new Date('2026-01-26T10:00:00Z'),
    })).rejects.toThrow('412')
  })

  it('a new event is created with If-None-Match: *', async () => {
    const calls = stubFetch(201)
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.saveEvent({ uid: 'n1', title: 'x', allDay: false, calendarHref: 'https://cloud.example/caldav/u/cal/n1.ics',
      start: new Date('2026-01-26T09:00:00Z'), end: new Date('2026-01-26T10:00:00Z') })
    expect(calls[0].headers['If-None-Match']).toBe('*')
  })

  it('"this and following" truncates with If-Match instead of deleting', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.deleteSeriesFrom(href, {
      uid: 's1_3', seriesUid: 's1', title: 'x', allDay: false, calendarHref: href,
      start: new Date('2026-01-19T15:00:00Z'), end: new Date('2026-01-19T16:00:00Z'),
      recurrenceId: new Date('2026-01-19T09:00:00Z'),
    })
    const put = calls.find((c) => c.method === 'PUT')
    expect(put?.headers['If-Match']).toBe('"v1"')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('"this and following" deletes the object when the cut is the first instance', async () => {
    const calls = stubFetch()
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    await c.deleteSeriesFrom(href, {
      uid: 's1_1', seriesUid: 's1', title: 'x', allDay: false, calendarHref: href,
      start: new Date('2026-01-05T09:00:00Z'), end: new Date('2026-01-05T10:00:00Z'),
      recurrenceId: new Date('2026-01-05T09:00:00Z'),
    })
    const del = calls.find((c) => c.method === 'DELETE')
    expect(del?.headers['If-Match']).toBe('"v1"')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('creating a calendar whose name is taken retries under another name', async () => {
    const urls: string[] = []
    let first = true
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url)
      if (first) { first = false; return new Response('exists', { status: 405, statusText: 'Method Not Allowed' }) }
      return new Response(null, { status: 201 })
    }))
    const c = new CalDavClient('https://cloud.example', 'u', 'u', 't')
    const cal = await c.createCalendar('Trabajo', '#ff0000')
    expect(urls).toHaveLength(2)
    expect(urls[0]).toBe('https://cloud.example/caldav/u/trabajo/')
    expect(cal.href).toMatch(/^https:\/\/cloud\.example\/caldav\/u\/trabajo-[a-z0-9]+\/$/)
  })
})
