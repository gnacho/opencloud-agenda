// @vitest-environment jsdom
//
// jsdom rather than the happy-dom this suite otherwise uses, and that is the
// reason this test did not exist before. happy-dom 21.0.4, the current release,
// does not give parsed XML child elements a namespace: for the fixture below,
// `getElementsByTagNameNS('DAV:', 'response')` finds 0 and
// `getElementsByTagNameNS('*', 'response')` finds 0 too, while
// `getElementsByTagName('d:response')` finds 1. Only the root element gets a
// namespaceURI. The read path is built on namespace lookups, so under the
// default environment it returns nothing at all and no assertion about it can
// hold. jsdom implements them, and the code under test is unchanged.
//
// It also explains the shape of the gap: `listCalendars` is asserted end to end
// because it reads through `xmlText`, a regex, while everything that reads
// through `getTagText` goes via the DOM and could not be covered here.
//
// Issue #79: reading a server's answer had no test at all. The request side was
// covered - the REPORT body, the origin guard, listCalendars - but nothing
// asserted that an event comes back out of a multistatus, so making getTagText
// return nothing at all left all 524 tests passing.
//
// These go through the public methods rather than through reportObjects, which
// is private and is not the contract: what matters is that fetchEvents returns
// events, with the href and the ETag the rest of the app writes back with.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CalDavClient } from './caldav'

const CALENDAR = 'https://cloud.example/dav/calendars/alice/personal/'

const client = () => new CalDavClient('https://cloud.example', 'u1', 'alice', 'apptoken')

// The calendar-data has to start at column 0: a line beginning with a space is
// a folded continuation in iCalendar, so indenting it to match the XML would
// quietly glue every property onto the one before it.
function event(uid: string, summary: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    'DTSTART:20260302T090000Z',
    'DTEND:20260302T100000Z',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')
}

function task(uid: string, summary: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    'STATUS:NEEDS-ACTION',
    'DTSTAMP:20260101T000000Z',
    'END:VTODO',
    'END:VCALENDAR'
  ].join('\r\n')
}

function response(href: string, parts: { etag?: string; data?: string; status?: string }): string {
  const prop = [
    parts.etag === undefined ? '' : `<d:getetag>${parts.etag}</d:getetag>`,
    parts.data === undefined ? '' : `<cal:calendar-data>\n${parts.data}\n</cal:calendar-data>`
  ]
    .filter(Boolean)
    .join('\n')
  return `<d:response>
<d:href>${href}</d:href>
<d:propstat>
<d:prop>
${prop}
</d:prop>
<d:status>${parts.status ?? 'HTTP/1.1 200 OK'}</d:status>
</d:propstat>
</d:response>`
}

function multistatus(...responses: string[]): Response {
  return new Response(
    `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
${responses.join('\n')}
</d:multistatus>`,
    { status: 207 }
  )
}

describe('reading events out of a multistatus', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const fetchEvents = () =>
    client().fetchEvents(CALENDAR, new Date(Date.UTC(2026, 2, 1)), new Date(Date.UTC(2026, 3, 1)))

  it('returns each object with the href and the ETag to write back with', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}one.ics`, {
          etag: '"etag-one"',
          data: event('evt-1', 'Standup')
        }),
        response(`${new URL(CALENDAR).pathname}two.ics`, {
          etag: '"etag-two"',
          data: event('evt-2', 'Retro')
        })
      )
    )
    const events = await fetchEvents()
    expect(events.map((e) => [e.uid, e.title, e.calendarHref, e.etag])).toEqual([
      ['evt-1', 'Standup', `${CALENDAR}one.ics`, 'etag-one'],
      ['evt-2', 'Retro', `${CALENDAR}two.ics`, 'etag-two']
    ])
  })

  it('reads an object whose name does not end in .ics', async () => {
    // The regression the guard in reportObjects records: other clients do not
    // always name objects after their UID with an .ics suffix, and filtering on
    // the extension skipped those events entirely.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}5c4f-no-extension`, {
          etag: '"e"',
          data: event('evt-3', 'Named by another client')
        })
      )
    )
    const events = await fetchEvents()
    expect(events.map((e) => [e.uid, e.calendarHref])).toEqual([
      ['evt-3', `${CALENDAR}5c4f-no-extension`]
    ])
  })

  it('skips the collection itself, which a server lists alongside its members', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        // Carries calendar-data so that skipping it can only be the href check:
        // a server answering Depth: 1 lists the collection as a member.
        response(new URL(CALENDAR).pathname, { etag: '"c"', data: event('evt-x', 'Not an event') }),
        response(`${new URL(CALENDAR).pathname}real.ics`, {
          etag: '"e"',
          data: event('evt-4', 'Real')
        })
      )
    )
    const events = await fetchEvents()
    expect(events.map((e) => e.uid)).toEqual(['evt-4'])
  })

  it('skips an entry that carries no calendar-data', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}gone.ics`, {
          etag: '"e"',
          status: 'HTTP/1.1 404 Not Found'
        }),
        response(`${new URL(CALENDAR).pathname}here.ics`, {
          etag: '"e"',
          data: event('evt-5', 'Here')
        })
      )
    )
    const events = await fetchEvents()
    expect(events.map((e) => e.uid)).toEqual(['evt-5'])
  })

  it('refuses an href pointing at another host', async () => {
    // A server or an intermediary must not be able to aim the next request,
    // which carries the Basic app token, somewhere else.
    fetchMock.mockResolvedValue(
      multistatus(
        response('https://evil.example/dav/calendars/alice/personal/steal.ics', {
          etag: '"e"',
          data: event('evt-6', 'Elsewhere')
        })
      )
    )
    expect(await fetchEvents()).toEqual([])
  })

  it('returns tasks the same way, with their ETag', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}t1.ics`, {
          etag: '"etag-task"',
          data: task('task-1', 'Write report')
        })
      )
    )
    const tasks = await client().fetchTasks(CALENDAR)
    expect(tasks.map((t) => [t.uid, t.title, t.calendarHref, t.etag])).toEqual([
      ['task-1', 'Write report', `${CALENDAR}t1.ics`, 'etag-task']
    ])
  })

  it('returns the stored bodies for export, skipping entries without data', async () => {
    const stored = event('evt-7', 'Exported')
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}a.ics`, { data: stored }),
        response(`${new URL(CALENDAR).pathname}b.ics`, { status: 'HTTP/1.1 404 Not Found' })
      )
    )
    // The body arrives with its line endings normalised to LF, by the XML
    // parser rather than by this app (XML 1.0 section 2.11 requires it of any
    // parser). Nothing downstream depends on that: joinCalendarObjects reparses
    // each body with ical.js and re-serialises, and ical.js writes the CRLF
    // that RFC 5545 section 3.1 asks for. Asserted as it really comes back,
    // rather than claiming a byte-for-byte copy this layer does not deliver.
    expect(await client().fetchCalendarObjects(CALENDAR)).toEqual([stored.replace(/\r\n/g, '\n')])
  })

  it('reports an object found by more than one search query only once', async () => {
    // searchEvents asks for SUMMARY, DESCRIPTION and LOCATION in parallel; an
    // event with the text in two of them comes back in two answers.
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        multistatus(
          response(`${new URL(CALENDAR).pathname}found.ics`, {
            etag: '"e"',
            data: event('evt-8', 'Budget')
          })
        )
      )
    )
    const events = await client().searchEvents(CALENDAR, 'Budget')
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
    expect(events.map((e) => e.uid)).toEqual(['evt-8'])
  })
})

describe('the ETag a server sends back', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const anEvent = {
    uid: 'evt-1',
    title: 'Standup',
    start: new Date(Date.UTC(2026, 2, 2, 9)),
    end: new Date(Date.UTC(2026, 2, 2, 10)),
    allDay: false,
    calendarHref: `${CALENDAR}one.ics`
  }

  it('loses its quotes on the way in, from a PUT', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 201, headers: { ETag: '"abc123"' } }))
    expect(await client().saveEvent(anEvent)).toBe('abc123')
  })

  it('stays recognisable when the server marks it weak', async () => {
    // RFC 9110 8.8.3: W/ says the body may differ while the resource is
    // semantically the same. Only the quotes are removed, so a weak validator
    // is still visibly weak instead of looking like an ETag called "W/x".
    fetchMock.mockResolvedValue(new Response('', { status: 201, headers: { ETag: 'W/"abc123"' } }))
    expect(await client().saveEvent(anEvent)).toBe('W/abc123')
  })

  it('is undefined when the server sent no ETag at all', async () => {
    // Allowed: the caller then has nothing to write back with and refetches.
    fetchMock.mockResolvedValue(new Response('', { status: 201 }))
    expect(await client().saveEvent(anEvent)).toBeUndefined()
  })

  it('loses its quotes on the way in, from a REPORT', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}one.ics`, {
          etag: '"from-report"',
          data: event('evt-1', 'Standup')
        })
      )
    )
    const events = await client().fetchEvents(
      CALENDAR,
      new Date(Date.UTC(2026, 2, 1)),
      new Date(Date.UTC(2026, 3, 1))
    )
    expect(events[0].etag).toBe('from-report')
  })
})
