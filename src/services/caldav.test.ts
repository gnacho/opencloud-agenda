import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  escapeXml,
  escapeIcs,
  buildIcs,
  parseEvents,
  newEventHref,
  safeColor,
  safeRrule,
  resolveHref,
  CalDavClient,
  utcStamp,
  paddedRange
} from './caldav'

describe('escapeXml', () => {
  it('escapes ampersand', () => expect(escapeXml('a & b')).toBe('a &amp; b'))
  it('escapes less-than', () => expect(escapeXml('a < b')).toBe('a &lt; b'))
  it('escapes greater-than', () => expect(escapeXml('a > b')).toBe('a &gt; b'))
  it('escapes double quote', () => expect(escapeXml('"hi"')).toBe('&quot;hi&quot;'))
  it('escapes single quote', () => expect(escapeXml("it's")).toBe('it&apos;s'))
  it('passes through plain text unchanged', () =>
    expect(escapeXml('hello world')).toBe('hello world'))
  it('handles all special chars at once', () =>
    expect(escapeXml('<a href="x&y">it\'s</a>')).toBe(
      '&lt;a href=&quot;x&amp;y&quot;&gt;it&apos;s&lt;/a&gt;'
    ))
})

describe('newEventHref', () => {
  const cal = 'https://cloud.example/remote.php/dav/calendars/u1/personal/'

  it('appends the name as a single .ics segment', () =>
    expect(newEventHref(cal, 'abc')).toBe(`${cal}abc.ics`))
  it('works without a trailing slash on the collection', () =>
    expect(newEventHref(cal.replace(/\/$/, ''), 'abc')).toBe(`${cal}abc.ics`))

  // Regression: the UID of a moved event comes from untrusted ICS data. Used
  // raw, '../' or '?' in it redirected the PUT outside the target calendar.
  it.each(['../../../files/u1/x', 'a/b', 'x?y=1', 'x#frag', '..'])(
    'keeps %s inside the collection',
    (name) => {
      const url = new URL(newEventHref(cal, name))
      expect(url.href.startsWith(cal)).toBe(true)
      expect(url.search).toBe('')
      expect(url.hash).toBe('')
      expect(url.pathname.slice(new URL(cal).pathname.length)).not.toContain('/')
    }
  )
})

describe('newEventHref as the client method', () => {
  // Issue #240: the method coverage found dead. The module function above is
  // tested directly, `useCalendar` calls `client.newEventHref(...)`, and the
  // one line between them was executed by nothing - useCalendar's own tests
  // mock the client away. Every event this app creates gets its URL here.
  it('is the module function, reachable through the client', () => {
    const cal = 'https://cloud.example/caldav/u1/personal/'
    const client = new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')

    expect(client.newEventHref(cal, 'abc')).toBe(newEventHref(cal, 'abc'))
    expect(client.newEventHref(cal, 'abc')).toBe(`${cal}abc.ics`)
    // Including the part that keeps an untrusted UID inside the collection:
    // delegation is what makes that one guard serve both callers.
    expect(client.newEventHref(cal, '../../../files/u1/x')).toMatch(
      new RegExp(`^${cal}[^/]+\\.ics$`)
    )
  })
})

describe('escapeIcs', () => {
  it('escapes backslash', () => expect(escapeIcs('a\\b')).toBe('a\\\\b'))
  it('escapes semicolon', () => expect(escapeIcs('a;b')).toBe('a\\;b'))
  it('escapes comma', () => expect(escapeIcs('a,b')).toBe('a\\,b'))
  it('escapes LF newline', () => expect(escapeIcs('a\nb')).toBe('a\\nb'))
  it('escapes CRLF newline', () => expect(escapeIcs('a\r\nb')).toBe('a\\nb'))
  it('escapes a bare CR as one newline', () => expect(escapeIcs('a\rb')).toBe('a\\nb'))
  it('does not double up CRLF into two newlines', () =>
    expect(escapeIcs('a\r\n\r\nb')).toBe('a\\n\\nb'))
  it('passes through plain text unchanged', () =>
    expect(escapeIcs('hello world')).toBe('hello world'))
})

// Helper: split ICS into lines and return a Set for order-independent checks
function icsLines(ics: string): string[] {
  return ics.split('\r\n').filter(Boolean)
}

describe('buildIcs', () => {
  const baseEvent = {
    uid: 'test-uid-123',
    title: 'Team Meeting',
    start: new Date('2026-04-06T09:00:00Z'),
    end: new Date('2026-04-06T10:00:00Z'),
    allDay: false
  }

  it('wraps in VCALENDAR and VEVENT', () => {
    const lines = icsLines(buildIcs(baseEvent)!)
    expect(lines[0]).toBe('BEGIN:VCALENDAR')
    expect(lines).toContain('BEGIN:VEVENT')
    expect(lines).toContain('END:VEVENT')
    expect(lines.at(-1)).toBe('END:VCALENDAR')
  })

  it('includes correct UID', () => {
    const lines = icsLines(buildIcs(baseEvent)!)
    expect(lines).toContain('UID:test-uid-123')
  })

  it('writes timed events in the device zone with a matching VTIMEZONE', () => {
    const lines = icsLines(buildIcs(baseEvent)!)
    // TZ is pinned to Europe/Berlin in vitest.config.ts, so 09:00Z is 11:00 local.
    expect(lines).toContain('DTSTART;TZID=Europe/Berlin:20260406T110000')
    expect(lines).toContain('DTEND;TZID=Europe/Berlin:20260406T120000')
    expect(lines).toContain('BEGIN:VTIMEZONE')
    expect(lines).toContain('TZID:Europe/Berlin')
    expect(lines).toContain('END:VTIMEZONE')
    // The definition has to come before the event that refers to it.
    expect(lines.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(lines.indexOf('BEGIN:VEVENT'))
  })

  it('does not add a VTIMEZONE to an all-day event', () => {
    const ev = { ...baseEvent, allDay: true }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines.some((l) => l.startsWith('BEGIN:VTIMEZONE'))).toBe(false)
  })

  it('uses DATE format for all-day event', () => {
    const ev = {
      ...baseEvent,
      allDay: true,
      start: new Date('2026-04-06T00:00:00'),
      end: new Date('2026-04-07T00:00:00')
    }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines).toContain('DTSTART;VALUE=DATE:20260406')
    expect(lines).toContain('DTEND;VALUE=DATE:20260407')
  })

  it('escapes special chars in SUMMARY', () => {
    const ev = { ...baseEvent, title: 'A;B,C\\D' }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines).toContain('SUMMARY:A\\;B\\,C\\\\D')
  })

  it('includes RRULE when present', () => {
    const ev = { ...baseEvent, rrule: 'FREQ=WEEKLY;BYDAY=MO' }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO')
  })

  it('includes DESCRIPTION and LOCATION when present', () => {
    const ev = { ...baseEvent, description: 'Agenda: items', location: 'Room 1' }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines).toContain('DESCRIPTION:Agenda: items')
    expect(lines).toContain('LOCATION:Room 1')
  })

  it('omits DESCRIPTION and LOCATION when absent', () => {
    const lines = icsLines(buildIcs(baseEvent)!)
    expect(lines.some((l) => l.startsWith('DESCRIPTION:'))).toBe(false)
    expect(lines.some((l) => l.startsWith('LOCATION:'))).toBe(false)
  })

  it('uses seriesUid as UID when set', () => {
    const ev = { ...baseEvent, uid: 'occurrence-uid', seriesUid: 'master-uid' }
    const lines = icsLines(buildIcs(ev)!)
    expect(lines).toContain('UID:master-uid')
  })
})

describe('parseEvents', () => {
  const href = 'https://cal.example.com/events/test.ics'

  // Pin Date.now() so the ±2-year expansion window always covers our 2026 fixtures.
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-04-09T00:00:00Z') }))
  afterEach(() => vi.useRealTimers())

  function makeIcs(veventBody: string): string {
    return (
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//test//EN',
        'BEGIN:VEVENT',
        veventBody.trim(),
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n') + '\r\n'
    )
  }

  it('returns [] for invalid ICS', () => {
    expect(parseEvents('not ics data', href)).toEqual([])
  })

  it('parses a simple timed event', () => {
    const ics = makeIcs(`
UID:simple-001
SUMMARY:Simple Event
DTSTART:20260406T090000Z
DTEND:20260406T100000Z
DTSTAMP:20260101T000000Z
    `)
    const events = parseEvents(ics, href, 'etag-abc')
    expect(events).toHaveLength(1)
    expect(events[0].uid).toBe('simple-001')
    expect(events[0].title).toBe('Simple Event')
    expect(events[0].allDay).toBe(false)
    expect(events[0].start).toEqual(new Date('2026-04-06T09:00:00Z'))
    expect(events[0].end).toEqual(new Date('2026-04-06T10:00:00Z'))
    expect(events[0].calendarHref).toBe(href)
    expect(events[0].etag).toBe('etag-abc')
    expect(events[0].seriesUid).toBeUndefined()
  })

  it('parses an all-day event', () => {
    const ics = makeIcs(`
UID:allday-001
SUMMARY:All Day
DTSTART;VALUE=DATE:20260410
DTEND;VALUE=DATE:20260411
DTSTAMP:20260101T000000Z
    `)
    const events = parseEvents(ics, href)
    expect(events).toHaveLength(1)
    expect(events[0].allDay).toBe(true)
  })

  it('parses description and location', () => {
    const ics = makeIcs(`
UID:detail-001
SUMMARY:With Details
DTSTART:20260406T090000Z
DTEND:20260406T100000Z
DTSTAMP:20260101T000000Z
DESCRIPTION:Meeting notes
LOCATION:Conference Room
    `)
    const events = parseEvents(ics, href)
    expect(events[0].description).toBe('Meeting notes')
    expect(events[0].location).toBe('Conference Room')
  })

  it('expands a recurring event into multiple occurrences', () => {
    const ics = makeIcs(`
UID:recur-001
SUMMARY:Weekly Standup
DTSTART:20260406T090000Z
DTEND:20260406T090000Z
DTSTAMP:20260101T000000Z
RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=MO
    `)
    const events = parseEvents(ics, href)
    // Should expand to 3 occurrences (within 2-year window around now)
    expect(events.length).toBe(3)
    expect(events[0].seriesUid).toBe('recur-001')
    expect(events[0].uid).toContain('recur-001_')
    expect(events[0].rrule).toBe('FREQ=WEEKLY;COUNT=3;BYDAY=MO')
  })

  it('each recurring occurrence has a distinct synthetic uid', () => {
    const ics = makeIcs(`
UID:recur-002
SUMMARY:Daily
DTSTART:20260406T090000Z
DTEND:20260406T100000Z
DTSTAMP:20260101T000000Z
RRULE:FREQ=DAILY;COUNT=4
    `)
    const events = parseEvents(ics, href)
    const uids = events.map((e) => e.uid)
    expect(new Set(uids).size).toBe(uids.length) // all unique
    expect(uids.every((u) => u.startsWith('recur-002_'))).toBe(true)
  })

  // The regression the TZID change is about: a series written by this app has
  // to keep its wall-clock time when the offset changes.
  it('keeps a recurring series at the same local time across the DST change', () => {
    const ics = buildIcs({
      uid: 'series-dst',
      title: 'Weekly',
      // 10:00 local (TZ is Europe/Berlin), four Tuesdays from 20 October 2026.
      start: new Date('2026-10-20T10:00:00'),
      end: new Date('2026-10-20T11:00:00'),
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=4'
    })!
    expect(ics).toContain('DTSTART;TZID=Europe/Berlin:20261020T100000')

    const events = parseEvents(ics, href)
    expect(events).toHaveLength(4)

    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    expect(events.map((e) => fmt.format(e.start))).toEqual(['10:00', '10:00', '10:00', '10:00'])
    // The two sides of the switch really are different offsets, so the test
    // would catch a definition that simply froze one of them.
    expect(new Set(events.map((e) => e.start.toISOString().slice(11, 16))).size).toBe(2)
  })

  it('returns (no title) when SUMMARY is missing', () => {
    const ics = makeIcs(`
UID:notitle-001
DTSTART:20260406T090000Z
DTEND:20260406T100000Z
DTSTAMP:20260101T000000Z
    `)
    const events = parseEvents(ics, href)
    expect(events[0].title).toBe('(no title)')
  })

  // A client that edits one occurrence of a series (Thunderbird, DAVx5, iOS)
  // writes a second VEVENT with RECURRENCE-ID. It must be applied by the series
  // iterator, not rendered as an extra event, and the occurrence must take the
  // fields of the edited copy.
  describe('RECURRENCE-ID overrides', () => {
    const seriesWithOverride =
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//test//EN',
        'BEGIN:VEVENT',
        'UID:override-001',
        'SUMMARY:Weekly Standup',
        'DESCRIPTION:Series notes',
        'LOCATION:Room A',
        'DTSTART:20260406T090000Z',
        'DTEND:20260406T093000Z',
        'DTSTAMP:20260101T000000Z',
        'RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=MO',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:override-001',
        'SUMMARY:Standup (moved)',
        'DESCRIPTION:Moved notes',
        'LOCATION:Room B',
        'RECURRENCE-ID:20260420T090000Z',
        'DTSTART:20260420T130000Z',
        'DTEND:20260420T133000Z',
        'DTSTAMP:20260101T000000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n') + '\r\n'

    it('renders the edited occurrence once, not twice', () => {
      const events = parseEvents(seriesWithOverride, href)
      expect(events).toHaveLength(4)
      const onEditedDay = events.filter((e) => e.start.toISOString().startsWith('2026-04-20'))
      expect(onEditedDay).toHaveLength(1)
      expect(onEditedDay[0].start.toISOString()).toBe('2026-04-20T13:00:00.000Z')
    })

    it('takes title, description and location from the override', () => {
      const events = parseEvents(seriesWithOverride, href)
      const edited = events.find((e) => e.start.toISOString() === '2026-04-20T13:00:00.000Z')
      expect(edited?.title).toBe('Standup (moved)')
      expect(edited?.description).toBe('Moved notes')
      expect(edited?.location).toBe('Room B')
    })

    it('keeps the master fields on the untouched occurrences', () => {
      const events = parseEvents(seriesWithOverride, href)
      const untouched = events.filter((e) => e.start.toISOString() !== '2026-04-20T13:00:00.000Z')
      expect(untouched).toHaveLength(3)
      expect(untouched.every((e) => e.title === 'Weekly Standup')).toBe(true)
      expect(untouched.every((e) => e.location === 'Room A')).toBe(true)
      expect(untouched.every((e) => e.seriesUid === 'override-001')).toBe(true)
    })
  })
})

describe('safeColor', () => {
  it.each(['#abc', '#abcd', '#0082c9', '#0082C9FF', 'red', 'RebeccaPurple'])('accepts %s', (c) =>
    expect(safeColor(c)).toBe(c)
  )
  it('trims whitespace', () => expect(safeColor('  #fff \n')).toBe('#fff'))

  // Regression: colours from calendar-color, ICS COLOR and subscriptions.json
  // went straight into `background:`, where url(...) makes the browser fetch it.
  it.each([
    'url(https://tracker.example/p.gif)',
    'red url(https://tracker.example/p.gif)',
    'var(--x)',
    'rgb(0 0 0)',
    '#12345',
    '#ggg',
    ''
  ])('rejects %s', (c) => expect(safeColor(c)).toBeUndefined())
  it.each([null, undefined, 42, {}])('rejects non-string %s', (c) =>
    expect(safeColor(c)).toBeUndefined()
  )
})

describe('safeRrule', () => {
  it('keeps a valid rule', () =>
    expect(safeRrule('FREQ=MONTHLY;UNTIL=20271231T000000Z')).toBe(
      'FREQ=MONTHLY;UNTIL=20271231T000000Z'
    ))
  it('returns undefined for empty input', () => expect(safeRrule(undefined)).toBeUndefined())
  it('drops a rule without a valid FREQ', () => expect(safeRrule('garbage')).toBeUndefined())
  it('drops a rule with an injected line break', () =>
    expect(safeRrule('FREQ=DAILY\r\nATTACH:http://x')).toBeUndefined())
})

describe('buildIcs - values from foreign ICS data', () => {
  const ev = {
    uid: 'u1',
    title: 'T',
    start: new Date('2026-04-06T09:00:00Z'),
    end: new Date('2026-04-06T10:00:00Z'),
    allDay: false
  }
  const lines = (ics: string) => ics.split('\r\n').filter(Boolean)

  // Regression: UID, COLOR and RRULE were written raw. A UID parsed from a
  // crafted ICS (TEXT, so \n decodes to a real line break) added properties
  // or whole components when the event was saved again.
  it('escapes a line break in the UID instead of starting a new property', () => {
    const out = lines(buildIcs({ ...ev, uid: 'x\nATTACH:http://evil.example/a' }))
    expect(out).toContain('UID:x\\nATTACH:http://evil.example/a')
    expect(out.some((l) => l.startsWith('ATTACH'))).toBe(false)
  })

  it('cannot close the VEVENT through the UID', () => {
    const out = lines(buildIcs({ ...ev, seriesUid: 'x\nEND:VEVENT\nBEGIN:VEVENT' }))
    expect(out.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1)
  })

  it('drops a COLOR that is not a plain colour', () => {
    const out = lines(buildIcs({ ...ev, color: 'red\nATTACH:x' }))
    expect(out.some((l) => l.startsWith('COLOR') || l.startsWith('ATTACH'))).toBe(false)
  })

  it('writes a valid COLOR', () =>
    expect(lines(buildIcs({ ...ev, color: '#e67e22' }))).toContain('COLOR:#e67e22'))

  it('drops an RRULE carrying a line break', () => {
    const out = lines(buildIcs({ ...ev, rrule: 'FREQ=DAILY\r\nATTACH:x' }))
    // Only the VEVENT is relevant here: a VTIMEZONE has RRULEs of its own.
    const vevent = out.slice(out.indexOf('BEGIN:VEVENT'), out.indexOf('END:VEVENT'))
    expect(vevent.some((l) => l.startsWith('RRULE'))).toBe(false)
    expect(out.some((l) => l.startsWith('ATTACH'))).toBe(false)
  })
})

// The expansion limits moved to parseEvents.test.ts, where they are measured
// one by one. This one stays with the other escaping tests: a COLOR is not a
// limit, it is untrusted text going into a style attribute.
describe('parseEvents - an ICS colour', () => {
  const href = 'https://cal.example.com/events/feed.ics'

  it('ignores an ICS COLOR that is not a plain colour', () => {
    const ics =
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:c\r\nDTSTART:20260101T090000Z\r\n' +
      'DTEND:20260101T100000Z\r\nCOLOR:url(https://tracker.example/p.gif)\r\nSUMMARY:x\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
    expect(parseEvents(ics, href)[0].color).toBeUndefined()
  })
})

describe('resolveHref', () => {
  const scope = 'https://cloud.example/caldav/u1/personal/'

  it('resolves a server-relative href', () =>
    expect(resolveHref('/caldav/u1/personal/a.ics', scope, scope)).toBe(`${scope}a.ics`))
  it('accepts an absolute href on the same origin', () =>
    expect(resolveHref(`${scope}a.ics`, scope, scope)).toBe(`${scope}a.ics`))

  // Regression: absolute hrefs from PROPFIND/REPORT were used as-is, so a
  // response could direct requests carrying the app token to any host.
  it.each([
    'https://evil.example/caldav/u1/personal/a.ics',
    '//evil.example/a.ics',
    '/caldav/u1/personal-other/a.ics',
    '/caldav/u1/personal/../../u2/work/a.ics',
    '/caldav/u1/personal/%2e%2e/%2e%2e/u2/a.ics',
    '/caldav/u1/personal/x%2F..%2Fy.ics',
    '/remote.php/dav/files/u1/x.ics'
  ])('rejects %s', (href) => expect(resolveHref(href, scope, scope)).toBeNull())

  it('drops the fragment', () => {
    // An href is not only a request target: findCalendarByHref matches an event
    // to its calendar by prefix. A collection href kept with a fragment matches
    // no event at all, so every event in that calendar loses its calendar -
    // its colour, its name, and the right to be edited.
    expect(resolveHref(`${scope}a.ics#frag`, scope, scope)).toBe(`${scope}a.ics`)
  })
})

describe('every request the client makes', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    // A fresh Response per call: one shared instance has its body read once and
    // every later read fails with "Body has already been used".
    fetchMock.mockImplementation(
      async () =>
        new Response('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', {
          status: 207,
          headers: { ETag: '"v1"' }
        })
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = (server = 'https://cloud.example', id = 'u1') =>
    new CalDavClient(server, id, 'alice', 'apptoken')
  const event = (calendarHref: string) => ({
    uid: 'uid-1',
    title: 'Standup',
    start: new Date(2026, 2, 10, 9, 0),
    end: new Date(2026, 2, 10, 10, 0),
    allDay: false,
    calendarHref
  })
  const headersOf = (n: number) => fetchMock.mock.calls[n][1].headers as Record<string, string>

  it('signs every one of them with the app token', async () => {
    // Nothing asserted that the client authenticates at all: removing the
    // header passed the whole suite. Spelled out rather than compared against
    // btoa() so the test states what goes on the wire - Basic auth of
    // "user:token", base64, which is what OpenCloud app tokens are sent as.
    await client().saveEvent(event('https://cloud.example/caldav/u1/personal/uid-1.ics'))
    await client().listCalendars()

    expect(atob(headersOf(0).Authorization.replace('Basic ', ''))).toBe('alice:apptoken')
    expect(headersOf(0).Authorization).toBe('Basic YWxpY2U6YXBwdG9rZW4=')
    expect(headersOf(1).Authorization).toBe('Basic YWxpY2U6YXBwdG9rZW4=')
  })

  it("states the type of a body it sends, and leaves the caller's own alone", async () => {
    // Two halves of one condition: a PUT of an event carries no Content-Type of
    // its own and has to be given one, while every PROPFIND and REPORT states
    // XML and must keep it. Sent as text/calendar, a server is entitled to
    // refuse the whole request body.
    await client().saveEvent(event('https://cloud.example/caldav/u1/personal/uid-1.ics'))
    await client().listCalendars()

    expect(headersOf(0)['Content-Type']).toBe('text/calendar; charset=utf-8')
    expect(headersOf(1)['Content-Type']).toBe('application/xml; charset=utf-8')
  })

  it('hands the abort signal to fetch, so a view that moves on stops the work', async () => {
    const controller = new AbortController()
    await client().listCalendars(controller.signal)
    await client().fetchEvents(
      'https://cloud.example/caldav/u1/personal/',
      new Date(2026, 2, 1),
      new Date(2026, 2, 31),
      controller.signal
    )

    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal)
    expect(fetchMock.mock.calls[1][1].signal).toBe(controller.signal)
  })

  it('builds its base URL out of the server and the account id', async () => {
    // The account id reaches the constructor from the OpenCloud host and ends
    // up as one path segment. Encoded, so a space survives and a slash cannot
    // open a second segment: every URL the client builds, and the origin check
    // of the guard above, are derived from this one.
    await client('https://cloud.example/', 'u 1/x').listCalendars()

    expect(String(fetchMock.mock.calls[0][0])).toBe('https://cloud.example/caldav/u%201%2Fx/')
  })
})

describe('CalDavClient - origin guard', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')

  it('refuses to send the app token to another origin', async () => {
    await expect(
      client().deleteEvent({
        uid: 'x',
        title: 'x',
        start: new Date(),
        end: new Date(),
        allDay: false,
        calendarHref: 'https://evil.example/x.ics'
      })
    ).rejects.toThrow(/refused/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // fetchEvents (REPORT) is not exercised here: happy-dom's DOMParser does not
  // resolve namespaced elements, so getElementsByTagNameNS('DAV:', …) finds
  // nothing. Its href check is the same resolveHref call tested above.

  it('drops calendars outside the user collection and unsafe colours', async () => {
    const cal = (href: string, color: string) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
      `<d:displayname>Cal</d:displayname><oc:calendar-color>${color}</oc:calendar-color></d:prop></d:propstat></d:response>`
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:oc="http://owncloud.org/ns">` +
          cal('/caldav/u1/personal/', 'url(https://tracker.example/p.gif)') +
          cal('https://evil.example/caldav/u1/work/', '#fff') +
          `</d:multistatus>`,
        { status: 207 }
      )
    )
    const calendars = await client().listCalendars()
    expect(calendars).toEqual([
      {
        href: 'https://cloud.example/caldav/u1/personal/',
        displayName: 'Cal',
        color: undefined,
        ctag: undefined,
        supportsEvents: true,
        // No supported-calendar-component-set in this response, so both are
        // true: RFC 4791 5.2.3 makes "absent" mean "accepts everything".
        supportsTasks: true
      }
    ])
  })

  it('assumes every component type when the server advertises no component set', async () => {
    // RFC 4791 5.2.3: "In the absence of this property, the server MUST accept
    // all component types, and the client can assume that all component types
    // are accepted." Defaulting tasks to false would hide the whole task view
    // on any server that does not advertise the property, Radicale included,
    // even though the VTODO would have been accepted.
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
          `<d:response><d:href>/caldav/u1/silent/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
          `<d:displayname>Silent</d:displayname>` +
          `</d:prop></d:propstat></d:response></d:multistatus>`,
        { status: 207 }
      )
    )
    const [calendar] = await client().listCalendars()
    expect(calendar.supportsEvents).toBe(true)
    expect(calendar.supportsTasks).toBe(true)
  })

  it('leaves out the home collection the server answers with first', async () => {
    // A PROPFIND with Depth: 1 describes the collection it was asked about
    // before its members, and that collection is the user's calendar home.
    // Without this it becomes an entry in the sidebar: a calendar that holds
    // nothing, cannot be written to, and sits above the real ones. Measured in
    // #139 - removing the check passed all 1029 tests.
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
          // The home, as OpenCloud answers it: a collection that is also marked
          // as a calendar, which is why the resource type alone does not tell
          // the two apart.
          `<d:response><d:href>/caldav/u1/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
          `<d:displayname>alice</d:displayname></d:prop></d:propstat></d:response>` +
          `<d:response><d:href>/caldav/u1/personal/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
          `<d:displayname>Personal</d:displayname></d:prop></d:propstat></d:response>` +
          `</d:multistatus>`,
        { status: 207 }
      )
    )

    const calendars = await client().listCalendars()

    expect(calendars.map((c) => c.href)).toEqual(['https://cloud.example/caldav/u1/personal/'])
  })

  it('leaves out a collection that is not a calendar', async () => {
    // The same home holds address books, and on some servers a trash
    // collection and the inbox and outbox of scheduling. All of them come back
    // from the same Depth: 1 request, and all of them answer nothing useful to
    // a calendar REPORT.
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:card="urn:ietf:params:xml:ns:carddav">` +
          `<d:response><d:href>/caldav/u1/contacts/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>` +
          `<d:displayname>Contacts</d:displayname></d:prop></d:propstat></d:response>` +
          `<d:response><d:href>/caldav/u1/inbox/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:schedule-inbox/></d:resourcetype>` +
          // Carries the word "calendar" in a property of its own, which is what
          // makes this the collection that tells a real check from a loose one.
          `<c:schedule-calendar-transp><c:opaque/></c:schedule-calendar-transp>` +
          `<d:displayname>Inbox</d:displayname></d:prop></d:propstat></d:response>` +
          `<d:response><d:href>/caldav/u1/personal/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
          `<d:displayname>Personal</d:displayname></d:prop></d:propstat></d:response>` +
          `</d:multistatus>`,
        { status: 207 }
      )
    )

    const calendars = await client().listCalendars()

    // The inbox is the interesting one, and it carries
    // `<c:schedule-calendar-transp>` as real servers do: a check that looked for
    // the word "calendar" anywhere in the response rather than for the resource
    // type would take it for a calendar. Measured in #139 - that weaker check
    // passed the whole suite until this fixture carried the property.
    expect(calendars.map((c) => c.displayName)).toEqual(['Personal'])
  })

  it('names a calendar after its path when the server sends no display name', async () => {
    // Radicale answers this way for a collection created outside its web UI,
    // and an unnamed entry in the sidebar is indistinguishable from the others.
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
          `<d:response><d:href>/caldav/u1/4f2a-b19c/</d:href><d:propstat><d:prop>` +
          `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
          `</d:prop></d:propstat></d:response></d:multistatus>`,
        { status: 207 }
      )
    )

    const [calendar] = await client().listCalendars()

    expect(calendar.displayName).toBe('4f2a-b19c')
  })

  it('reads the colour from whichever namespace the server used', async () => {
    // The PROPFIND asks for ownCloud's property and Apple's in the same
    // request - same local name, different namespaces - and takes whichever
    // comes back. This is what the prefix-agnostic reader in davXml is for
    // (#132), asserted here through the only caller that uses it.
    const cal = (href: string, colourProp: string) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
      `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
      `<d:displayname>Cal</d:displayname>${colourProp}</d:prop></d:propstat></d:response>`
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:oc="http://owncloud.org/ns" xmlns:x="http://apple.com/ns/ical/">` +
          cal('/caldav/u1/a/', '<oc:calendar-color>#3498db</oc:calendar-color>') +
          cal('/caldav/u1/b/', '<x:calendar-color>#e67e22</x:calendar-color>') +
          `</d:multistatus>`,
        { status: 207 }
      )
    )

    const calendars = await client().listCalendars()

    expect(calendars.map((c) => c.color)).toEqual(['#3498db', '#e67e22'])

    // Asking for `color` instead of `calendar-color` reads the same two values,
    // because the legacy regex matches any tag ENDING in the name it was given.
    // Measured in #132 and again in #139 as a surviving mutant, left alone for
    // the reason written in davXml.ts: no property the app asks for collides in
    // the responses it asks for, and tightening it means touching discovery for
    // a collision nobody has seen.
  })

  it('distinguishes a task list (VTODO, no VEVENT) from an events calendar', async () => {
    const cal = (href: string, comps: string) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
      `<d:displayname>Cal</d:displayname>` +
      `<c:supported-calendar-component-set>${comps}</c:supported-calendar-component-set>` +
      `</d:prop></d:propstat></d:response>`
    fetchMock.mockResolvedValue(
      new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
          cal('/caldav/u1/events/', '<c:comp name="VEVENT"/>') +
          cal('/caldav/u1/tasks/', '<c:comp name="VTODO"/>') +
          cal('/caldav/u1/both/', '<c:comp name="VEVENT"/><c:comp name="VTODO"/>') +
          `</d:multistatus>`,
        { status: 207 }
      )
    )
    const calendars = await client().listCalendars()
    expect(calendars.map((c) => [c.href, c.supportsEvents, c.supportsTasks])).toEqual([
      ['https://cloud.example/caldav/u1/events/', true, false],
      ['https://cloud.example/caldav/u1/tasks/', false, true],
      ['https://cloud.example/caldav/u1/both/', true, true]
    ])
  })
})

// ---------------------------------------------------------------------------
// Issue #39: fetchEvents took the visible range and ignored it, so the REPORT
// asked for the whole collection on every view change.
// ---------------------------------------------------------------------------

describe('utcStamp', () => {
  it('writes the compact UTC form a time-range takes', () => {
    expect(utcStamp(new Date(Date.UTC(2026, 2, 1, 0, 0, 0)))).toBe('20260301T000000Z')
    expect(utcStamp(new Date(Date.UTC(2026, 11, 31, 23, 59, 59)))).toBe('20261231T235959Z')
  })
})

describe('paddedRange', () => {
  it('pads a whole-month range by one month on each side', () => {
    const { from, to } = paddedRange(new Date(Date.UTC(2026, 2, 1)), new Date(Date.UTC(2026, 3, 1)))
    expect(from.toISOString()).toBe('2026-02-01T00:00:00.000Z')
    expect(to.toISOString()).toBe('2026-05-01T00:00:00.000Z')
  })

  it('covers the whole month a partial range reaches into', () => {
    // FullCalendar month views start and end mid-week, not on the 1st.
    const { from, to } = paddedRange(
      new Date(Date.UTC(2026, 1, 23)),
      new Date(Date.UTC(2026, 3, 6))
    )
    expect(from.toISOString()).toBe('2026-01-01T00:00:00.000Z')
    expect(to.toISOString()).toBe('2026-05-01T00:00:00.000Z')
  })

  it('crosses a year boundary', () => {
    const { from, to } = paddedRange(new Date(Date.UTC(2026, 0, 1)), new Date(Date.UTC(2026, 1, 1)))
    expect(from.toISOString()).toBe('2025-12-01T00:00:00.000Z')
    expect(to.toISOString()).toBe('2026-03-01T00:00:00.000Z')
  })

  it('pads around the UTC month, which for a local midnight is the month before', () => {
    // FullCalendar hands over local midnights, and east of UTC a local midnight
    // is the previous day in UTC - so a view that starts on the 1st is padded
    // from one month further back than the doc above says. Harmless, and on
    // purpose: the window is only ever a superset to ask the server for, the
    // focus carries the range actually asked for, and the alternative - local
    // getters feeding Date.UTC - would mix the two calendars in one expression.
    // Measured here with the view of June 2026, a month that starts on a Monday
    // and so begins exactly on the 1st.
    const { from, to } = paddedRange(new Date(2026, 5, 1), new Date(2026, 6, 13))

    expect(from.toISOString()).toBe('2026-04-01T00:00:00.000Z')
    expect(to.toISOString()).toBe('2026-08-01T00:00:00.000Z')
  })

  it('carries the range it was asked for as the focus', () => {
    // The padding exists for the cache, not for the user, and the expansion has
    // to be able to tell the two parts apart: a dense series spent its whole
    // occurrence cap in the padding and left the visible days empty (#122).
    const asked = { from: new Date(Date.UTC(2026, 2, 1)), to: new Date(Date.UTC(2026, 3, 1)) }
    const { focus } = paddedRange(asked.from, asked.to)

    expect(focus.from.getTime()).toBe(asked.from.getTime())
    expect(focus.to.getTime()).toBe(asked.to.getTime())
  })
})

describe('fetchEvents REPORT body', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('constrains the query with the requested time-range', async () => {
    fetchMock.mockResolvedValue(
      new Response('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', { status: 207 })
    )
    const client = new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
    await client.fetchEvents(
      'https://cloud.example/dav/calendars/alice/personal/',
      new Date(Date.UTC(2026, 1, 1)),
      new Date(Date.UTC(2026, 4, 1))
    )
    const body = String(fetchMock.mock.calls[0][1].body)
    expect(body).toContain('<comp-filter name="VEVENT">')
    expect(body).toContain('<time-range start="20260201T000000Z" end="20260501T000000Z"/>')
  })
})

// ---------------------------------------------------------------------------
// Issue #48: calendars could be created and renamed but not deleted or
// recoloured. A DELETE on a collection cannot be undone, so its guard matters
// more than the convenience.
// ---------------------------------------------------------------------------

describe('what the client asks the server for', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockImplementation(
      async () =>
        new Response('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', { status: 207 })
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const sent = (n = 0) => String(fetchMock.mock.calls[n][1].body)

  it('asks for the task component, and for no window around it', async () => {
    // fetchTasks had no test at all: asking the server for VEVENT passed the
    // whole suite. A task list has no window to ask for either - a VTODO with
    // no DTSTART falls outside every time-range, and RFC 4791 9.9 leaves what
    // such a filter matches up to the server.
    await client().fetchTasks('https://cloud.example/caldav/u1/personal/')

    expect(sent()).toContain('<comp-filter name="VTODO"/>')
    expect(sent()).not.toContain('VEVENT')
    expect(sent()).not.toContain('time-range')
  })

  it('asks for the members of the home, not only for the home', async () => {
    // Depth: 1 is what makes a PROPFIND answer with the collections inside the
    // calendar home. At Depth 0 the server answers about the home alone, which
    // this very code then skips, and the sidebar is empty on every account.
    await client().listCalendars()

    expect((fetchMock.mock.calls[0][1].headers as Record<string, string>).Depth).toBe('1')
  })

  it('reads a component set a server wrote in lower case', async () => {
    // RFC 4791 defines the element names, not their case, and the value is
    // matched against 'VEVENT' - so the comparison is done on an upper-cased
    // copy. Read as it came, a server writing <comp name="vevent"/> would look
    // like a calendar that accepts neither events nor tasks, which hides it
    // from the sidebar.
    fetchMock.mockImplementation(
      async () =>
        new Response(
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
            `<d:response><d:href>https://cloud.example/caldav/u1/personal/</d:href><d:propstat><d:prop>` +
            `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Cal</d:displayname>` +
            `<c:supported-calendar-component-set><c:comp name="vevent"/></c:supported-calendar-component-set>` +
            `</d:prop></d:propstat></d:response></d:multistatus>`,
          { status: 207 }
        )
    )
    const [cal] = await client().listCalendars()

    expect([cal.supportsEvents, cal.supportsTasks]).toEqual([true, false])
  })
})

describe('editing an object the server already holds', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'

  // What the server holds: two things this app does not model (an X- property
  // and an EMAIL alarm, which `readReminder` reports as foreign) plus the
  // fields it does.
  const STORED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:uid-1',
    'SUMMARY:Old title',
    'DTSTART:20260310T090000Z',
    'DTEND:20260310T100000Z',
    'X-MOZ-GENERATION:4',
    'BEGIN:VALARM',
    'TRIGGER:-PT37M',
    'ACTION:EMAIL',
    'DESCRIPTION:Reminder',
    'SUMMARY:Reminder',
    'ATTENDEE:mailto:alice@example.org',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  const STORED_TASK = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    'UID:task-1',
    'SUMMARY:Old task',
    'STATUS:NEEDS-ACTION',
    'DTSTAMP:20260101T000000Z',
    'X-APPLE-SORT-ORDER:12',
    'END:VTODO',
    'END:VCALENDAR'
  ].join('\r\n')

  /** GET answers with `stored`, every write answers 204 with a new etag. */
  function serverHolding(stored: string, getStatus = 200) {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit = {}) =>
      (init.method ?? 'GET') === 'GET'
        ? new Response(stored, { status: getStatus, headers: { ETag: '"v1"' } })
        : new Response(null, { status: 204, headers: { ETag: '"v2"' } })
    )
  }

  const event = (calendarHref: string) => ({
    uid: 'uid-1',
    title: 'New title',
    start: new Date(2026, 2, 10, 9, 0),
    end: new Date(2026, 2, 10, 10, 0),
    allDay: false,
    calendarHref
  })
  const written = (n = 1) => String(fetchMock.mock.calls[n][1].body)
  const headersOf = (n: number) => fetchMock.mock.calls[n][1].headers as Record<string, string>

  it('merges the edit into the body the server stores', async () => {
    // The whole reason updateEvent is a GET-then-PUT: rebuilding the object
    // from the event shape would drop every property and subcomponent this app
    // does not model, and a round trip through this screen would quietly
    // delete another client's data.
    serverHolding(STORED)
    await client().updateEvent(`${home}personal/uid-1.ics`, event(`${home}personal/uid-1.ics`))

    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['GET', 'PUT'])
    expect(written()).toContain('X-MOZ-GENERATION:4')
    expect(written()).toContain('ACTION:EMAIL')
    expect(written()).toContain('SUMMARY:New title')
  })

  it('writes the edit with the If-Match of the GET it merged', async () => {
    // Optimistic concurrency, and the only thing between two devices editing
    // the same event: without it the second save overwrites the first instead
    // of being told 412.
    serverHolding(STORED)
    await client().updateEvent(`${home}personal/uid-1.ics`, event(`${home}personal/uid-1.ics`))

    expect(headersOf(1)['If-Match']).toBe('"v1"')
  })

  it('moves an event by writing to the calendar it moved to, unconditionally', async () => {
    // Two decisions at once. The body is read from the old location and PUT to
    // the new one, and the etag of that GET belongs to the source: sent as a
    // precondition on a different resource it matches nothing, so every move
    // would fail with 412.
    serverHolding(STORED)
    await client().updateEvent(`${home}personal/uid-1.ics`, event(`${home}work/uid-1.ics`))

    expect(String(fetchMock.mock.calls[0][0])).toBe(`${home}personal/uid-1.ics`)
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${home}work/uid-1.ics`)
    expect(headersOf(1)['If-Match']).toBeUndefined()
  })

  it('recreates an event the server no longer has', async () => {
    // An event deleted or moved elsewhere since this screen loaded: there is
    // nothing to merge with, so the save builds a fresh object rather than
    // failing. Merging with an empty string instead is not a milder version of
    // this - measured (#199), mergeIcs('', event) throws a TypeError and the
    // save dies.
    serverHolding('nope', 404)
    const etag = await client().updateEvent(
      `${home}personal/uid-1.ics`,
      event(`${home}personal/uid-1.ics`)
    )

    expect(written()).toContain('BEGIN:VCALENDAR')
    expect(written()).toContain('SUMMARY:New title')
    expect(headersOf(1)['If-Match']).toBeUndefined()
    expect(etag).toBe('v2')
  })

  it('recreates a task the server no longer has', async () => {
    // Issue #240: the create arm of updateTask, taken when the GET finds
    // nothing to merge with - a task deleted or moved elsewhere since this
    // screen loaded. Measured as never taken: only the merge was tested, so
    // the half that decides between "write a fresh object" and "lose the edit"
    // had nobody watching it. The same shape as updateEvent above, and for the
    // same reason: merging with an empty string throws instead (#199).
    serverHolding('nope', 404)
    const etag = await client().updateTask({
      uid: 'task-1',
      title: 'New task',
      status: 'NEEDS-ACTION' as const,
      percentComplete: 0,
      calendarHref: `${home}personal/task-1.ics`
    })

    expect(written()).toContain('BEGIN:VCALENDAR')
    expect(written()).toContain('BEGIN:VTODO')
    expect(written()).toContain('SUMMARY:New task')
    // And unconditionally: there is no etag to send, because the GET that
    // would have read one is the one that failed.
    expect(headersOf(1)['If-Match']).toBeUndefined()
    expect(etag).toBe('v2')
  })

  it('merges an edited task the same way', async () => {
    serverHolding(STORED_TASK)
    await client().updateTask({
      uid: 'task-1',
      title: 'New task',
      status: 'NEEDS-ACTION' as const,
      percentComplete: 0,
      calendarHref: `${home}personal/task-1.ics`
    })

    expect(written()).toContain('X-APPLE-SORT-ORDER:12')
    expect(written()).toContain('SUMMARY:New task')
    expect(headersOf(1)['If-Match']).toBe('"v1"')
  })
})

describe('the preconditions the client writes under', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 201, headers: { ETag: '"v1"' } })
    )
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'
  const headersOf = (n = 0) => fetchMock.mock.calls[n][1].headers as Record<string, string>

  const newEvent = {
    uid: 'uid-1',
    title: 'Standup',
    start: new Date(2026, 2, 10, 9, 0),
    end: new Date(2026, 2, 10, 10, 0),
    allDay: false,
    calendarHref: `${home}personal/uid-1.ics`
  }
  const newTask = {
    uid: 'task-1',
    title: 'Buy milk',
    status: 'NEEDS-ACTION' as const,
    percentComplete: 0,
    calendarHref: `${home}personal/task-1.ics`
  }

  it('refuses to let a new event or task replace what sits at that name', async () => {
    // UIDs are generated here, so a collision means the server holds something
    // this app has never seen - another client's object under the same name.
    // `If-None-Match: *` turns that into a 412 instead of a silent overwrite.
    await client().saveEvent(newEvent)
    await client().saveTask(newTask)

    expect(headersOf(0)['If-None-Match']).toBe('*')
    expect(headersOf(1)['If-None-Match']).toBe('*')
  })

  it('deletes with the etag it read, quoted the way HTTP spells it', async () => {
    // RFC 9110 8.8.3: an entity-tag is a quoted string, so `abc` is not a value
    // a server has to honour. And without the header at all, a delete removes
    // an event somebody changed in the meantime instead of answering 412.
    await client().deleteEvent({ ...newEvent, etag: 'abc' })
    await client().deleteTask({ ...newTask, etag: 'def' })

    expect(headersOf(0)['If-Match']).toBe('"abc"')
    expect(headersOf(1)['If-Match']).toBe('"def"')
  })

  it('sends no If-Match at all when there is no etag to send', async () => {
    // An empty If-Match is not a header value any server accepts, so the
    // condition has to disappear rather than go out blank. Asserted for a task
    // as well as an event (#240): the two deletes are separate methods with
    // the same guard written twice, and only the event's half was covered.
    await client().deleteEvent(newEvent)
    await client().deleteTask(newTask)

    expect(headersOf(0)['If-Match']).toBeUndefined()
    expect(Object.keys(headersOf(0))).toEqual(['Authorization'])
    expect(headersOf(1)['If-Match']).toBeUndefined()
    expect(Object.keys(headersOf(1))).toEqual(['Authorization'])
  })
})

describe('creating and renaming a calendar', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'
  const urlOf = (n = 0) => String(fetchMock.mock.calls[n][0])
  const bodyOf = (n = 0) => String(fetchMock.mock.calls[n][1].body)

  it('turns the name the user typed into a path a server will take', async () => {
    // The name is free text and the href is a URL path segment: spaces,
    // punctuation and case all have to go, or the collection is created under
    // a name the next PROPFIND reads back percent-encoded.
    const calendar = await client().createCalendar('  Trabajo & Ocio!  ', '#e67e22')

    expect(urlOf()).toBe(`${home}trabajo-ocio/`)
    expect(calendar.href).toBe(`${home}trabajo-ocio/`)
  })

  it('still has a path for a name with no Latin letters in it', async () => {
    // Slugging strips everything outside [a-z0-9], so a name written in
    // Cyrillic, Greek or CJK slugs to the empty string. Without the fallback
    // the MKCALENDAR goes to the calendar home itself.
    const calendar = await client().createCalendar('Календарь', '#e67e22')

    expect(urlOf()).toBe(`${home}calendar/`)
    expect(calendar.href).toBe(`${home}calendar/`)
  })

  it('stores the name trimmed, in both colour namespaces, escaped', async () => {
    // Three things the MKCALENDAR body carries. The displayname is what every
    // client shows, so the stray spaces the path dropped must not survive in
    // it. The colour goes in ownCloud's namespace, which this app reads, and
    // Apple's, which Thunderbird, DAVx5 and iOS read - written in one only, a
    // calendar created here is colourless everywhere else. And both values
    // come from user input, so they are XML-escaped: unescaped, a quote in
    // either closes the attribute and the body stops being well-formed XML.
    const calendar = await client().createCalendar('  Trabajo & Ocio  ', '#ff0000" x="y')

    expect(bodyOf()).toContain('<d:displayname>Trabajo &amp; Ocio</d:displayname>')
    expect(calendar.displayName).toBe('Trabajo & Ocio')
    expect(bodyOf()).toContain('<oc:calendar-color>#ff0000&quot; x=&quot;y</oc:calendar-color>')
    expect(bodyOf()).toContain('<x:calendar-color>#ff0000&quot; x=&quot;y</x:calendar-color>')
  })

  it('retries under another name when the collection already exists', async () => {
    // 405 is what a server answers when something is already at that path, and
    // two names that slug alike ("Trabajo", "trabajo!") or any non-Latin name
    // (which slugs to "calendar") collide there. The retry is what makes the
    // second one work.
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 405 }))
    const calendar = await client().createCalendar('Trabajo', '#e67e22')

    expect(urlOf(0)).toBe(`${home}trabajo/`)
    expect(urlOf(1)).toMatch(new RegExp(`^${home}trabajo-[a-z0-9]{6}/$`))
    expect(calendar.href).toBe(urlOf(1))
  })

  it('gives up when the server refuses for any other reason', async () => {
    // Issue #240: measured as never taken. The retry answers one question -
    // "is the name taken?" - and nothing else. A 403, a 507 or a dropped
    // connection has to come straight back to the user; retried, the app fires
    // a second write at a random name and reports whatever that one says,
    // which is the wrong error about the wrong collection.
    fetchMock.mockImplementation(async () => new Response(null, { status: 403 }))

    await expect(client().createCalendar('Trabajo', '#e67e22')).rejects.toThrow('403')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('renames a calendar to the name trimmed', async () => {
    // Same reason as above, on the other end: PROPPATCHing " Trabajo " leaves
    // the padding in the displayname every client renders.
    await client().renameCalendar(`${home}personal/`, '  Trabajo  ')

    expect(fetchMock.mock.calls[0][1].method).toBe('PROPPATCH')
    expect(bodyOf()).toContain('<d:displayname>Trabajo</d:displayname>')
  })
})

describe('CalDavClient - calendar deletion and recolouring', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response('', { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'

  it('deletes a calendar inside the user collection', async () => {
    await client().deleteCalendar(`${home}personal/`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('DELETE')
    expect(String(url)).toBe(`${home}personal/`)
  })

  it.each([
    'https://evil.example/caldav/u1/personal/',
    'https://cloud.example/caldav/u2/personal/',
    'https://cloud.example/remote.php/dav/files/u1/',
    `${home}personal/%2e%2e/%2e%2e/u2/work/`
  ])('refuses to delete %s', async (href) => {
    await expect(client().deleteCalendar(href)).rejects.toThrow(/Refusing to delete/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses to delete the calendar home itself', async () => {
    await expect(client().deleteCalendar(home)).rejects.toThrow(/calendar home/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('PROPPATCHes the colour in both namespaces', async () => {
    await client().setCalendarColor(`${home}personal/`, '#e67e22')
    const [, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('PROPPATCH')
    expect(String(init.body)).toContain('<oc:calendar-color>#e67e22</oc:calendar-color>')
    expect(String(init.body)).toContain('<x:calendar-color>#e67e22</x:calendar-color>')
  })

  it('refuses a colour that is not a colour', async () => {
    // Same guard listCalendars applies when reading: a property value must
    // never end up as something a stylesheet would fetch.
    await expect(
      client().setCalendarColor(`${home}personal/`, 'url(https://tracker.example/p.gif)')
    ).rejects.toThrow(/unsafe calendar colour/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Issue #47: there was no way to get events into or out of the app. Export has
// to take the body the server stores, and import must not overwrite.
// ---------------------------------------------------------------------------

describe('CalDavClient - ICS transfer', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'

  it('asks for calendar-data with no time-range when exporting', async () => {
    // An export is the whole calendar, so the query must not be constrained
    // the way the view query is.
    fetchMock.mockResolvedValue(
      new Response('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', { status: 207 })
    )
    await client().fetchCalendarObjects(`${home}personal/`)
    const [url, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('REPORT')
    expect(String(url)).toBe(`${home}personal/`)
    expect(String(init.body)).toContain('<calendar-data/>')
    expect(String(init.body)).not.toContain('time-range')
  })

  it('refuses to export from another origin', async () => {
    await expect(client().fetchCalendarObjects('https://evil.example/c/')).rejects.toThrow(
      /refused/
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('PUTs an imported object without overwriting an existing UID', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 201 }))
    await client().putCalendarObject(
      `${home}personal/`,
      'abc-123',
      'BEGIN:VCALENDAR\r\nEND:VCALENDAR'
    )
    const [url, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('PUT')
    expect(String(url)).toBe(`${home}personal/abc-123.ics`)
    // Without this header a second import of the same file would silently
    // overwrite whatever the calendar holds today.
    expect(init.headers['If-None-Match']).toBe('*')
    expect(init.headers['Content-Type']).toContain('text/calendar')
  })

  it('surfaces the 412 the If-None-Match guard produces', async () => {
    fetchMock.mockResolvedValue(
      new Response('', { status: 412, statusText: 'Precondition Failed' })
    )
    await expect(
      client().putCalendarObject(`${home}personal/`, 'abc-123', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
    ).rejects.toThrow(/412/)
  })
})

// ---------------------------------------------------------------------------
// Issue #49: there was no way to find an event. RFC 4791 9.7 defines no `test`
// attribute, so sibling filters are ANDed and one query cannot ask for
// "summary OR location OR description".
// ---------------------------------------------------------------------------

describe('CalDavClient - event search', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')
  const home = 'https://cloud.example/caldav/u1/'
  const empty = () =>
    new Response('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', { status: 207 })

  it('asks each searchable property in its own query', async () => {
    fetchMock.mockImplementation(async () => empty())
    await client().searchEvents(`${home}personal/`, 'dentist')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const bodies = fetchMock.mock.calls.map((c) => String(c[1].body))
    expect(bodies.some((b) => b.includes('<prop-filter name="SUMMARY">'))).toBe(true)
    expect(bodies.some((b) => b.includes('<prop-filter name="LOCATION">'))).toBe(true)
    expect(bodies.some((b) => b.includes('<prop-filter name="DESCRIPTION">'))).toBe(true)
    for (const b of bodies) {
      expect(b).toContain('<text-match collation="i;ascii-casemap">dentist</text-match>')
    }
  })

  it('states the one collation every server has to support', async () => {
    // RFC 4791 7.5.1. Left to the default it would be the same value, but a
    // server that picked another default would silently change the matching.
    fetchMock.mockImplementation(async () => empty())
    await client().searchEvents(`${home}personal/`, 'x')
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('collation="i;ascii-casemap"')
  })

  it('escapes the query instead of pasting it into the XML', async () => {
    fetchMock.mockImplementation(async () => empty())
    await client().searchEvents(`${home}personal/`, 'tea & <crumpets>')
    const body = String(fetchMock.mock.calls[0][1].body)
    expect(body).toContain('tea &amp; &lt;crumpets&gt;')
    expect(body).not.toContain('<crumpets>')
  })

  it('does not go to the server for an empty query', async () => {
    expect(await client().searchEvents(`${home}personal/`, '   ')).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses to search another origin', async () => {
    await expect(client().searchEvents('https://evil.example/c/', 'x')).rejects.toThrow(/refused/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
