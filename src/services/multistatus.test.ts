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
import { CalDavClient, newExpansionBudget } from './caldav'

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
    // This assertion cannot fail on the guard alone: measured (#199),
    // parseEvents('') and parseEvents('garbage') both return [], so dropping
    // the `continue` gives the same answer. What it saves is the parse, and
    // with it a bite out of the expansion budget shared below. Kept as a
    // statement of what a 404 entry means in a multistatus.
  })

  it('refuses a member of the collection next door', async () => {
    // The guard against another host is below; this is the same server
    // answering about one collection with an object from another, which is why
    // the href is scoped to the collection and not merely to the origin. The
    // collection comes in without its trailing slash here because that is what
    // the normalisation is for: as a bare prefix, ".../personal" also matches
    // ".../personal2/", and measured, the neighbour's object is then taken.
    fetchMock.mockResolvedValue(
      multistatus(
        response('/dav/calendars/alice/personal2/sneaky.ics', {
          etag: '"e"',
          data: event('evt-next-door', 'Not mine')
        }),
        response(`${new URL(CALENDAR).pathname}mine.ics`, {
          etag: '"e"',
          data: event('evt-mine', 'Mine')
        })
      )
    )
    const events = await client().fetchEvents(
      CALENDAR.replace(/\/$/, ''),
      new Date(Date.UTC(2026, 2, 1)),
      new Date(Date.UTC(2026, 3, 1))
    )

    expect(events.map((e) => e.uid)).toEqual(['evt-mine'])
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

  it('returns every task in the collection, not just the first', async () => {
    // The test above answers with one task, so reducing the loop over the
    // objects to `objects[0]` passed (#167) - while `fetchEvents`, three lines
    // up, is watched only because its fixture answers with two.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}t1.ics`, { data: task('task-1', 'Write report') }),
        response(`${new URL(CALENDAR).pathname}t2.ics`, {
          data: task('task-2', 'Call the plumber')
        })
      )
    )

    expect((await client().fetchTasks(CALENDAR)).map((t) => t.uid)).toEqual(['task-1', 'task-2'])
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

  it('exports every body, not just the first one with data', async () => {
    // The fixture above is one object with data and one 404, so taking only
    // the first response still returned the single body it asserts (#167). An
    // export that stops at the first object is an empty backup.
    const first = event('evt-9', 'One')
    const second = event('evt-10', 'Two')
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}a.ics`, { data: first }),
        response(`${new URL(CALENDAR).pathname}b.ics`, { data: second })
      )
    )

    expect(await client().fetchCalendarObjects(CALENDAR)).toEqual([
      first.replace(/\r\n/g, '\n'),
      second.replace(/\r\n/g, '\n')
    ])
  })

  it('collects every answer of the search and every object inside one answer', async () => {
    // Five tests cover searchEvents and all but one assert the request. The one
    // that reads a result answers all three queries with the same object, so
    // neither the loop over the three answers nor the loop over the responses
    // inside one of them was watched (#167): a search that matched on the
    // description alone would have found nothing.
    const answers = [
      multistatus(
        response(`${new URL(CALENDAR).pathname}s.ics`, { data: event('by-summary', 'dentist') })
      ),
      multistatus(
        response(`${new URL(CALENDAR).pathname}l.ics`, { data: event('by-location', 'x') })
      ),
      multistatus(
        response(`${new URL(CALENDAR).pathname}d.ics`, { data: event('by-description', 'y') }),
        response(`${new URL(CALENDAR).pathname}d2.ics`, { data: event('second-in-answer', 'z') })
      )
    ]
    let call = 0
    fetchMock.mockImplementation(() => Promise.resolve(answers[call++]))

    const found = await client().searchEvents(CALENDAR, 'dentist')

    expect(found.map((e) => e.uid).sort()).toEqual([
      'by-description',
      'by-location',
      'by-summary',
      'second-in-answer'
    ])
  })

  it('skips the collection itself and an entry with no name', async () => {
    // Issue #240: measured as never taken. A REPORT answers for the collection
    // it was sent to as well as for the objects inside it, so this guard reads
    // every search answer there is.
    //
    // The collection's entry carries calendar data here on purpose. Answered
    // with none - which is what a real server sends - the guard below skips it
    // anyway and the two cannot be told apart: measured, dropping this one
    // alone passes. Whatever the collection answers with, it is not an object
    // in the collection, and the result it would produce is a search hit whose
    // href is the calendar.
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        multistatus(
          response(new URL(CALENDAR).pathname, { etag: '"c"', data: event('the-calendar', 'x') }),
          response('', { data: event('nameless', 'dentist') }),
          response(`${new URL(CALENDAR).pathname}found.ics`, {
            data: event('evt-9', 'dentist')
          })
        )
      )
    )
    fetchMock.mockImplementation(() => Promise.resolve(multistatus()))

    const found = await client().searchEvents(CALENDAR, 'dentist')

    expect(found.map((e) => e.uid)).toEqual(['evt-9'])
  })

  it('does not let an answer with no data hide the answer that has it', async () => {
    // Issue #240, the other `continue`: a server may answer for an object
    // without returning its data - a 404 propstat, or a property it will not
    // serve - and the same object comes back from more than one of the three
    // queries. Skipped, the empty answer costs nothing; kept, it is written
    // into the map as a result with no events, and the answer that does carry
    // the object is then dropped as a duplicate of it. The event exists, the
    // search matched it, and it is not in the result.
    const answers = [
      multistatus(response(`${new URL(CALENDAR).pathname}found.ics`, { etag: '"e"' })),
      multistatus(
        response(`${new URL(CALENDAR).pathname}found.ics`, {
          etag: '"e"',
          data: event('evt-11', 'dentist')
        })
      ),
      multistatus()
    ]
    let call = 0
    fetchMock.mockImplementation(() => Promise.resolve(answers[call++]))

    const found = await client().searchEvents(CALENDAR, 'dentist')

    expect(found.map((e) => e.uid)).toEqual(['evt-11'])
  })

  it('still knows the collection when its href comes without a trailing slash', async () => {
    // The caller passes whatever the calendar list holds, and a collection is
    // the same collection with or without its final slash. Compared as given,
    // the collection's own entry stops matching and comes back as a result -
    // which is why its answer carries data here too, for the reason spelled out
    // in the test above.
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        multistatus(
          response(new URL(CALENDAR).pathname, { etag: '"c"', data: event('the-calendar', 'x') }),
          response(`${new URL(CALENDAR).pathname}found.ics`, { data: event('evt-10', 'dentist') })
        )
      )
    )
    fetchMock.mockImplementation(() => Promise.resolve(multistatus()))

    const found = await client().searchEvents(CALENDAR.replace(/\/$/, ''), 'dentist')

    expect(found.map((e) => e.uid)).toEqual(['evt-10'])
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

describe('exporting a calendar out of a multistatus', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('leaves an object the server answered empty out of the file', async () => {
    // An export is concatenated into one .ics for the user to download, so an
    // entry with no calendar-data has to be dropped rather than joined in as an
    // empty string: what comes out otherwise is a file with blank stretches
    // between objects, which is not valid iCalendar.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}blank.ics`, { etag: '"e"' }),
        response(`${new URL(CALENDAR).pathname}real.ics`, {
          etag: '"e"',
          data: event('evt-real', 'Real')
        })
      )
    )
    const objects = await client().fetchCalendarObjects(CALENDAR)

    expect(objects).toHaveLength(1)
    expect(objects[0]).toContain('UID:evt-real')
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

// ---------------------------------------------------------------------------
// Issue #115: a daily series older than about 500 days was not drawn anywhere.
// Expansion ran two years back from today whatever window was asked for, and
// since the 500-occurrence cap is spent from the oldest end forward, the
// occurrences that came back were all from the far past. Asserted here, at the
// seam the view uses, because the defect is not in either half on its own: the
// range was in `fetchEvents` and the expansion was in `parseEvents`, and
// nothing carried it across.
// ---------------------------------------------------------------------------

describe('the window fetchEvents expands into', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  // A whole-second instant: an ICS stamp carries no milliseconds, so a DTSTART
  // built from a fractional one lands just outside a window built from the same
  // offset, and the first day goes missing.
  const base = Math.floor(Date.now() / 1000) * 1000
  const at = (daysAgo: number) => new Date(base - daysAgo * 86_400_000)
  const stamp = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '')

  function series(uid: string, startedDaysAgo: number, rrule: string): string {
    const start = stamp(at(startedDaysAgo))
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `SUMMARY:${uid}`,
      `DTSTART:${start}`,
      `DTEND:${start}`,
      `RRULE:${rrule}`,
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n')
  }

  it('draws a daily series that is older than the occurrence cap', async () => {
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}standup.ics`, {
          etag: '"e"',
          data: series('standup', 800, 'FREQ=DAILY')
        })
      )
    )

    const events = await client().fetchEvents(CALENDAR, at(15), at(-15))

    // Every day of the window asked for, where this returned 500 occurrences
    // ending 231 days ago and not one of them inside it.
    expect(events).toHaveLength(31)
    expect(events.every((e) => e.start >= at(15) && e.start <= at(-15))).toBe(true)
  })

  it('does not stop at a series that cannot reach that window', async () => {
    // #109 through the same seam: two series that never arrive used to spend
    // the budget shared by the whole fetch, and the ordinary meeting after them
    // came back empty. The order is the order the server answered in.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}n1.ics`, {
          etag: '"e"',
          data: series('noise1', 9000, 'FREQ=HOURLY')
        }),
        response(`${new URL(CALENDAR).pathname}n2.ics`, {
          etag: '"e"',
          data: series('noise2', 9000, 'FREQ=HOURLY')
        }),
        response(`${new URL(CALENDAR).pathname}w.ics`, {
          etag: '"e"',
          data: series('weekly', 7, 'FREQ=WEEKLY')
        })
      )
    )

    const events = await client().fetchEvents(CALENDAR, at(15), at(-15))

    expect([...new Set(events.map((e) => e.title))]).toEqual(['weekly'])
    // Four Mondays, or whichever weekday it is, in a 31-day window.
    expect(events).toHaveLength(4)
  })

  it('spends a dense series on the focus rather than on the padding', async () => {
    // #122 through the same seam. The caller fetches a month either side of the
    // days on screen and says which part is which; an hourly series starting at
    // the oldest edge used to fill all 500 of its occurrences there, three
    // weeks before the days being looked at.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}busy.ics`, {
          etag: '"e"',
          data: series('busy', 45, 'FREQ=HOURLY')
        })
      )
    )

    const events = await client().fetchEvents(CALENDAR, at(45), at(-45), undefined, undefined, {
      from: at(15),
      to: at(-15)
    })

    // The cap is unchanged - 500 occurrences - but they start at the focus
    // instead of 30 days before it, so the days on screen have events on them.
    expect(events).toHaveLength(500)
    expect(events[0].start.getTime()).toBe(at(15).getTime())
  })

  // #127: a search has no range of its own, so it expands two years either side
  // of now - and the cap was spent at the oldest end of that. Measured here,
  // through the method the search box reaches: a daily standup that happens
  // tomorrow was findable only in the past.
  it('finds a dense series near the dates being looked at, not two years ago', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        multistatus(
          response(`${new URL(CALENDAR).pathname}standup.ics`, {
            etag: '"e"',
            data: series('standup', 800, 'FREQ=DAILY')
          })
        )
      )
    )

    const events = await client().searchEvents(CALENDAR, 'standup', undefined, undefined, {
      from: at(15),
      to: at(-15)
    })

    // Before: 500 occurrences ending 231 days ago, none of them in the month
    // being looked at. The cap has not moved, only where it is spent.
    const onScreen = events.filter(
      (e) => e.start.getTime() >= at(15).getTime() && e.start.getTime() <= at(-15).getTime()
    )
    expect(events).toHaveLength(500)
    expect(onScreen).toHaveLength(31)
  })

  it('reports a search it had to cut short', async () => {
    const budget = newExpansionBudget()
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        multistatus(
          response(`${new URL(CALENDAR).pathname}standup.ics`, {
            etag: '"e"',
            data: series('standup', 800, 'FREQ=DAILY')
          })
        )
      )
    )

    await client().searchEvents(CALENDAR, 'standup', undefined, budget)

    // The budget was built and thrown away before #127, so the result list
    // announced a count for an answer it had truncated.
    expect(budget.truncated).toBe(true)
  })

  it('shares one budget between the objects of a collection', async () => {
    // The budget is the caller's (#118), and it is per fetch, not per object:
    // the point of passing it in is that the answer says afterwards whether
    // anything was dropped. Given one of its own, each object would quietly
    // expand to its own cap and the flag would stay down on an answer that is
    // 400 occurrences short.
    fetchMock.mockResolvedValue(
      multistatus(
        response(`${new URL(CALENDAR).pathname}busy-one.ics`, {
          etag: '"e"',
          data: series('busy-one', 45, 'FREQ=HOURLY')
        }),
        response(`${new URL(CALENDAR).pathname}busy-two.ics`, {
          etag: '"e"',
          data: series('busy-two', 45, 'FREQ=HOURLY')
        })
      )
    )

    const budget = { steps: 100_000, results: 600, truncated: false, unreadable: 0 }
    const events = await client().fetchEvents(CALENDAR, at(45), at(-45), undefined, budget)

    expect(events).toHaveLength(600)
    expect(budget.truncated).toBe(true)
  })

  it('leaves the budget alone when the whole series fits', async () => {
    const budget = newExpansionBudget()
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        multistatus(
          response(`${new URL(CALENDAR).pathname}standup.ics`, {
            etag: '"e"',
            data: series('standup', 7, 'FREQ=WEEKLY;COUNT=3')
          })
        )
      )
    )

    const events = await client().searchEvents(CALENDAR, 'standup', undefined, budget)

    expect(events).toHaveLength(3)
    expect(budget.truncated).toBe(false)
  })
})
