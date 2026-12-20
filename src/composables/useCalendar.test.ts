import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildIcs, type Calendar, type CalendarEvent, type CalendarTask } from '@/services/caldav'

const listCalendars = vi.fn()
const fetchEvents = vi.fn()
const deleteEventFn = vi.fn()
const putCalendarObject = vi.fn()
const fetchCalendarObjects = vi.fn()
const searchEventsFn = vi.fn()
const fetchTasks = vi.fn()
const updateTask = vi.fn()

vi.mock('@/services/caldav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/caldav')>()
  return {
    ...actual,
    CalDavClient: class {
      listCalendars = listCalendars
      fetchEvents = fetchEvents
      deleteEvent = deleteEventFn
      putCalendarObject = putCalendarObject
      fetchCalendarObjects = fetchCalendarObjects
      searchEvents = searchEventsFn
      fetchTasks = fetchTasks
      updateTask = updateTask
    }
  }
})

vi.mock('./useAuth', async () => {
  const { ref } = await import('vue')
  // One entry per useAuth() call, so a test can flip the refs of the instance
  // it created without disturbing watchers leaked by earlier instances.
  const instances: Array<{
    userId: ReturnType<typeof ref>
    accessToken: ReturnType<typeof ref>
    clearAppToken: ReturnType<typeof vi.fn>
  }> = []
  return {
    useAuth: () => {
      const userId = ref('u1')
      const accessToken = ref('tok')
      const entry = { userId, accessToken, clearAppToken: vi.fn() }
      instances.push(entry)
      return {
        userId,
        userPathId: ref('p1'),
        serverUrl: ref('https://example.org'),
        accessToken,
        getAppToken: async () => 'apptoken',
        clearAppToken: entry.clearAppToken
      }
    },
    __instances: instances
  }
})

const { useCalendar } = await import('./useCalendar')
// The mock factory adds this side channel; the real module does not have it.
const { __instances } = (await import('./useAuth')) as unknown as {
  __instances: Array<{
    userId: { value: string }
    accessToken: { value: string }
    clearAppToken: ReturnType<typeof vi.fn>
  }>
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
} {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const MUTTER: Calendar = {
  href: '/cal/mutter/',
  displayName: 'Mutter',
  color: '#e67e22',
  supportsEvents: true,
  supportsTasks: false
}
const PERSONAL: Calendar = {
  href: '/cal/personal/',
  displayName: 'Personal',
  color: '#0082c9',
  supportsEvents: true,
  supportsTasks: false
}

function makeEvent(href: string): CalendarEvent {
  return {
    uid: 'x1',
    title: 'Hinfahrt',
    start: new Date(2026, 7, 14, 8, 0),
    end: new Date(2026, 7, 14, 9, 0),
    allDay: false,
    calendarHref: href
  }
}

function makeTask(href: string): CalendarTask {
  return {
    uid: 't1',
    title: 'Report',
    status: 'NEEDS-ACTION',
    percentComplete: 0,
    calendarHref: href
  }
}

beforeEach(() => {
  listCalendars.mockReset()
  fetchEvents.mockReset()
  deleteEventFn.mockReset()
  putCalendarObject.mockReset()
  fetchCalendarObjects.mockReset()
  searchEventsFn.mockReset()
  fetchTasks.mockReset()
  updateTask.mockReset()
})

describe('loadEvents — calendar colour must not touch the event', () => {
  // Regression: the calendar colour used to be copied onto every loaded event.
  // CalendarEvent.color is written out as a COLOR property by buildIcs, so the
  // colour ended up inside the stored .ics — and an event moved from an orange
  // calendar to a blue one stayed orange for good.
  it('leaves event.color untouched when loading from a coloured calendar', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    fetchEvents.mockResolvedValue([makeEvent('/cal/mutter/x1.ics')])

    const { loadCalendars, loadEvents, events } = useCalendar()
    await loadCalendars()
    await loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 31))

    expect(events.value).toHaveLength(1)
    expect(events.value[0].color ?? undefined).toBeUndefined()
  })

  it('does not write a COLOR property when such an event is saved', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    fetchEvents.mockResolvedValue([makeEvent('/cal/mutter/x1.ics')])

    const { loadCalendars, loadEvents, events } = useCalendar()
    await loadCalendars()
    await loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 31))

    // Moving the event is a plain PUT of the same object to the new calendar
    const moved = { ...events.value[0], calendarHref: '/cal/personal/x1.ics' }
    expect(buildIcs(moved)).not.toContain('COLOR:')
  })

  it('still preserves a COLOR set by another client', async () => {
    listCalendars.mockResolvedValue([PERSONAL])
    fetchEvents.mockResolvedValue([{ ...makeEvent('/cal/personal/x1.ics'), color: '#ff00ff' }])

    const { loadCalendars, loadEvents, events } = useCalendar()
    await loadCalendars()
    await loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 31))

    expect(events.value[0].color).toBe('#ff00ff')
    expect(buildIcs(events.value[0])).toContain('COLOR:#ff00ff')
  })
})

// Regression for issue #5: no session or generation guard, so stale responses
// could win. A clock-based epoch also tied when two loads started in the same
// millisecond, and a discarded load cleared the shared loading flag.
describe('stale-response guards (issue #5)', () => {
  it('discards a slow older loadEvents when a newer one already wrote', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    const slow = deferred<CalendarEvent[]>()
    fetchEvents.mockImplementationOnce(() => slow.promise)
    fetchEvents.mockResolvedValueOnce([makeEvent('/cal/mutter/b.ics')])

    const { loadCalendars, loadEvents, events, loading, error } = useCalendar()
    await loadCalendars()

    void loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 2)) // older, slow
    await loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 3)) // newer, fast
    expect(events.value[0].calendarHref).toBe('/cal/mutter/b.ics')

    slow.resolve([makeEvent('/cal/mutter/a.ics')])
    await flush()

    expect(events.value[0].calendarHref).toBe('/cal/mutter/b.ics')
    expect(loading.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('does not let a discarded older load clear the loading flag', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    const slow1 = deferred<CalendarEvent[]>()
    const slow2 = deferred<CalendarEvent[]>()
    fetchEvents.mockImplementationOnce(() => slow1.promise)
    fetchEvents.mockImplementationOnce(() => slow2.promise)

    const { loadCalendars, loadEvents, events, loading } = useCalendar()
    await loadCalendars()

    const p1 = loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 2))
    void loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 3))
    await flush()

    slow1.resolve([makeEvent('/cal/mutter/a.ics')])
    await p1
    await flush()

    // The current load (#2) is still running: the discarded #1 must not have
    // cleared the flag, and its data must not be visible.
    expect(loading.value).toBe(true)
    expect(events.value).toHaveLength(0)

    slow2.resolve([makeEvent('/cal/mutter/b.ics')])
    await flush()

    expect(loading.value).toBe(false)
    expect(events.value[0].calendarHref).toBe('/cal/mutter/b.ics')
  })

  it('aborts the in-flight fetchEvents of a superseded load', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    const signals: AbortSignal[] = []
    fetchEvents.mockImplementation((_href: string, _f: Date, _t: Date, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<CalendarEvent[]>(() => {}) // never settles
    })

    const { loadCalendars, loadEvents } = useCalendar()
    await loadCalendars()

    void loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 2))
    await flush()
    void loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 3))
    await flush()

    expect(signals).toHaveLength(2)
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
  })

  it('discards an in-flight loadCalendars when the user switches', async () => {
    const first = deferred<Calendar[]>()
    // call 1: the mount watcher's load; call 2: the explicit load under test
    listCalendars.mockResolvedValueOnce([])
    listCalendars.mockImplementationOnce(() => first.promise)
    listCalendars.mockResolvedValue([PERSONAL])

    const { loadCalendars, calendars } = useCalendar()
    void loadCalendars() // call 2 — hangs on the deferred reply
    await flush()
    expect(calendars.value).toEqual([])

    // Simulate a user switch: the watcher must bump the session, clear state
    // and load for the new user; the old in-flight reply must be discarded.
    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()

    first.resolve([MUTTER])
    await flush()
    await flush()

    expect(calendars.value).toEqual([PERSONAL])
  })

  it('does not refresh the client (revoke the token) for a superseded 401', async () => {
    const slow401 = deferred<never>()
    listCalendars.mockResolvedValueOnce([])
    listCalendars.mockImplementationOnce(() => slow401.promise)
    listCalendars.mockResolvedValue([PERSONAL])

    const { loadCalendars, calendars } = useCalendar()
    void loadCalendars() // call 2 — hangs on the deferred 401
    await flush()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()

    // The 401 lands after the switch: refreshing now would revoke the token
    // the new user's load is already using.
    slow401.reject(new Error('CalDAV PROPFIND /caldav/ → 401 Unauthorized'))
    await flush()
    await flush()

    expect(calendars.value).toEqual([PERSONAL])
    const zeroArgCalls = refs.clearAppToken.mock.calls.filter((c: unknown[]) => c.length === 0)
    expect(zeroArgCalls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #39: the REPORT used to ignore the requested range and the parsed ctag
// was never compared, so every view change downloaded the whole calendar.
// ---------------------------------------------------------------------------

const TAGGED = {
  href: '/cal/tagged/',
  displayName: 'Tagged',
  color: '#0082c9',
  ctag: 'ctag-1',
  supportsEvents: true,
  supportsTasks: true
}
const MARCH = { from: new Date(Date.UTC(2026, 2, 1)), to: new Date(Date.UTC(2026, 3, 1)) }
const APRIL = { from: new Date(Date.UTC(2026, 3, 1)), to: new Date(Date.UTC(2026, 4, 1)) }

async function loadedWithCalendar(cal: Calendar) {
  const c = useCalendar()
  listCalendars.mockResolvedValue([cal])
  fetchEvents.mockResolvedValue([])
  await c.loadCalendars()
  return c
}

describe('fetchEvents is asked for a window, not for everything', () => {
  it('passes a padded range to the client', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(1)
    const [, from, to] = fetchEvents.mock.calls[0]
    // One month on each side of the visible months, so the neighbouring month
    // is already covered and arrow navigation hits the cache.
    expect((from as Date).toISOString()).toBe('2026-02-01T00:00:00.000Z')
    expect((to as Date).toISOString()).toBe('2026-05-01T00:00:00.000Z')
  })
})

// Issue #118: the expansion guards drop occurrences without a word, and the
// budget they write to was created inside fetchEvents and thrown away. Nothing
// above it could tell a quiet day from a cut-short one.
// Issue #122: the range fetched is a month wider on each side than the range on
// screen, and a series' occurrence cap used to be spent from the oldest end of
// it. The expansion has to be told which part is padding.
describe('naming the part of the fetched range that is on screen', () => {
  it('asks for the padded range but points at the visible one', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)

    const [, from, to, , , focus] = fetchEvents.mock.calls[0]
    expect((focus as { from: Date; to: Date }).from.getTime()).toBe(MARCH.from.getTime())
    expect((focus as { from: Date; to: Date }).to.getTime()).toBe(MARCH.to.getTime())
    // And it really is narrower than what was fetched, or there would be
    // nothing to prefer it over.
    expect((from as Date).getTime()).toBeLessThan(MARCH.from.getTime())
    expect((to as Date).getTime()).toBeGreaterThan(MARCH.to.getTime())
  })
})

describe('reporting that the calendar came back incomplete', () => {
  /** A client that drops something, the way a guard in parseEvents does. */
  const truncating = () =>
    fetchEvents.mockImplementation(
      (href: string, from: Date, to: Date, signal: unknown, budget: { truncated: boolean }) => {
        budget.truncated = true
        return Promise.resolve([makeEvent(href)])
      }
    )

  it('says nothing when every calendar came back whole', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.eventsTruncated.value).toBe(false)
  })

  it('reports it when any one calendar dropped something', async () => {
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    // The second of the two, so a flag that only survived the last calendar of
    // the loop would still look right.
    fetchEvents.mockImplementation(
      (href: string, from: Date, to: Date, signal: unknown, budget: { truncated: boolean }) => {
        if (href === MUTTER.href) budget.truncated = true
        return Promise.resolve([])
      }
    )
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.eventsTruncated.value).toBe(true)
  })

  it('keeps saying so for a window served from cache', async () => {
    const c = await loadedWithCalendar(TAGGED)
    truncating()
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(c.eventsTruncated.value).toBe(true)

    // April is inside the padded window already fetched, so no request is made
    // and the only thing that can answer is the cache entry itself.
    await c.loadEvents(APRIL.from, APRIL.to)

    expect(fetchEvents).toHaveBeenCalledTimes(1)
    expect(c.eventsTruncated.value).toBe(true)
  })

  it('takes it back when a later load has everything', async () => {
    const c = await loadedWithCalendar(TAGGED)
    truncating()
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(c.eventsTruncated.value).toBe(true)

    // A different window, so the cache cannot answer, and this time nothing is
    // dropped: a notice that never goes away is as useless as none at all.
    fetchEvents.mockImplementation(() => Promise.resolve([]))
    await c.loadEvents(new Date(Date.UTC(2026, 9, 1)), new Date(Date.UTC(2026, 10, 1)))

    expect(c.eventsTruncated.value).toBe(false)
  })
})

describe('the ctag decides whether a refetch is needed', () => {
  it('serves a covered window from cache while the ctag is unchanged', async () => {
    const c = await loadedWithCalendar(TAGGED)
    fetchEvents.mockResolvedValue([makeEvent(TAGGED.href)])
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(1)

    // April sits inside the padded February-to-May window already fetched.
    await c.loadEvents(APRIL.from, APRIL.to)
    expect(fetchEvents).toHaveBeenCalledTimes(1)
    expect(c.events.value).toHaveLength(1)
  })

  it('refetches a window the cache does not cover', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    await c.loadEvents(new Date(Date.UTC(2026, 9, 1)), new Date(Date.UTC(2026, 10, 1)))
    expect(fetchEvents).toHaveBeenCalledTimes(2)
  })

  it('refetches when the server ctag moved', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(1)

    listCalendars.mockResolvedValue([{ ...TAGGED, ctag: 'ctag-2' }])
    await c.loadCalendars()
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(2)
  })

  it('never caches a calendar the server reports without a ctag', async () => {
    const c = await loadedWithCalendar(PERSONAL)
    await c.loadEvents(MARCH.from, MARCH.to)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(2)
  })

  it('drops the cache of the calendar a write touched', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(1)

    // A real write, not a manual invalidation: the ctag the app holds was read
    // before it, so it still looks unchanged and the cache would serve a
    // deleted event back to the view.
    deleteEventFn.mockResolvedValue(undefined)
    await c.deleteEvent({ ...makeEvent(TAGGED.href), calendarHref: `${TAGGED.href}x1.ics` })
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(2)
  })

  it('invalidateEvents() with no argument drops everything', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    c.invalidateEvents()
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(2)
  })
})

// Issue #47: a file of three hundred events where two already exist must
// import the other 298 and say which two it skipped.
// ---------------------------------------------------------------------------

function file(...uids: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Other Client//EN',
    ...uids.flatMap((uid) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260306T090000Z',
      'DTEND:20260306T100000Z',
      `SUMMARY:${uid}`,
      'END:VEVENT'
    ]),
    'END:VCALENDAR'
  ].join('\r\n')
}

describe('importIcs', () => {
  it('writes one object per UID', async () => {
    const c = useCalendar()
    putCalendarObject.mockResolvedValue(undefined)
    const res = await c.importIcs('/cal/personal/', file('a', 'b', 'c'))
    expect(res.imported).toBe(3)
    expect(res.failed).toEqual([])
    expect(putCalendarObject).toHaveBeenCalledTimes(3)
    expect(putCalendarObject.mock.calls.map((call) => call[1]).sort()).toEqual(['a', 'b', 'c'])
  })

  it('keeps going past an event the server refuses', async () => {
    const c = useCalendar()
    putCalendarObject.mockImplementation(async (_href: string, uid: string) => {
      if (uid === 'b') throw new Error('CalDAV PUT /cal/personal/b.ics → 412 Precondition Failed')
    })
    const res = await c.importIcs('/cal/personal/', file('a', 'b', 'c'))
    expect(res.imported).toBe(2)
    // 412 is the If-None-Match guard, reported as what it means to the user
    // rather than as a status code.
    expect(res.failed).toEqual([{ uid: 'b', reason: 'already exists' }])
  })

  it('reports a network failure with the message it came with', async () => {
    const c = useCalendar()
    putCalendarObject.mockRejectedValue(new Error('Failed to fetch'))
    const res = await c.importIcs('/cal/personal/', file('a'))
    expect(res.imported).toBe(0)
    expect(res.failed).toEqual([{ uid: 'a', reason: 'Failed to fetch' }])
  })

  it('reports events the file itself cannot provide', async () => {
    const c = useCalendar()
    putCalendarObject.mockResolvedValue(undefined)
    const broken = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Other Client//EN',
      'BEGIN:VEVENT',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260306T090000Z',
      'SUMMARY:no uid',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n')
    const res = await c.importIcs('/cal/personal/', broken)
    expect(res.imported).toBe(0)
    expect(res.skipped).toEqual([{ reason: 'missing UID', summary: 'no uid' }])
    expect(putCalendarObject).not.toHaveBeenCalled()
  })
})

describe('exportIcs', () => {
  it('joins what the server stores into one file', async () => {
    const c = useCalendar()
    fetchCalendarObjects.mockResolvedValue([file('a'), file('b')])
    const out = await c.exportIcs('/cal/personal/')
    expect(out.match(/BEGIN:VCALENDAR/g)).toHaveLength(1)
    expect(out).toContain('UID:a')
    expect(out).toContain('UID:b')
  })
})

// Issue #49: searching one calendar is the client's job; deciding which ones to
// search, and what to do when one of them fails, is the composable's.
// ---------------------------------------------------------------------------

describe('searchEvents', () => {
  async function withCalendars() {
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    return c
  }

  it('searches every visible calendar', async () => {
    const c = await withCalendars()
    searchEventsFn.mockResolvedValue([])
    await c.searchEvents('dentist')
    expect(searchEventsFn).toHaveBeenCalledTimes(2)
    expect(searchEventsFn.mock.calls.map((call) => call[0]).sort()).toEqual([
      MUTTER.href,
      PERSONAL.href
    ])
  })

  it('leaves out a calendar the user has unticked', async () => {
    // A result from a calendar that is not in the grid is a result whose origin
    // the user has to work out.
    const c = await withCalendars()
    c.toggleCalendar(MUTTER.href)
    searchEventsFn.mockResolvedValue([])
    await c.searchEvents('dentist')
    expect(searchEventsFn).toHaveBeenCalledTimes(1)
    expect(searchEventsFn.mock.calls[0][0]).toBe(PERSONAL.href)
  })

  it('reports the calendars that failed instead of showing fewer results', async () => {
    const c = await withCalendars()
    searchEventsFn.mockImplementation(async (href: string) => {
      if (href === MUTTER.href) throw new Error('CalDAV REPORT → 500 Internal Server Error')
      return [makeEvent(PERSONAL.href)]
    })
    const { events, failed } = await c.searchEvents('dentist')
    expect(events).toHaveLength(1)
    expect(failed).toEqual([MUTTER.displayName])
  })

  it('returns results in chronological order across calendars', async () => {
    const c = await withCalendars()
    const later = {
      ...makeEvent(MUTTER.href),
      uid: 'later',
      start: new Date(2026, 8, 1),
      end: new Date(2026, 8, 1, 1)
    }
    const earlier = {
      ...makeEvent(PERSONAL.href),
      uid: 'earlier',
      start: new Date(2026, 0, 1),
      end: new Date(2026, 0, 1, 1)
    }
    searchEventsFn.mockImplementation(async (href: string) =>
      href === MUTTER.href ? [later] : [earlier]
    )
    const { events } = await c.searchEvents('dentist')
    expect(events.map((e) => e.uid)).toEqual(['earlier', 'later'])
  })

  it('does not reach the server for an empty query', async () => {
    const c = await withCalendars()
    expect(await c.searchEvents('   ')).toEqual({ events: [], failed: [], truncated: false })
    expect(searchEventsFn).not.toHaveBeenCalled()
  })

  // A search expands two years either side of now and has no range of its own,
  // so the per-series cap was spent two years in the past (#127).
  it('passes the dates being looked at down to every calendar', async () => {
    const c = await withCalendars()
    searchEventsFn.mockResolvedValue([])
    const focus = { from: new Date(2026, 2, 1), to: new Date(2026, 3, 1) }

    await c.searchEvents('dentist', undefined, focus)

    expect(searchEventsFn.mock.calls.map((call) => call[4])).toEqual([focus, focus])
  })

  it('shares one budget across the calendars of a search', async () => {
    // The caps exist to stop one calendar starving the others, which only
    // works if they draw on the same budget - a budget each means every
    // calendar gets the whole of it.
    const c = await withCalendars()
    searchEventsFn.mockResolvedValue([])

    await c.searchEvents('dentist')

    const budgets = searchEventsFn.mock.calls.map((call) => call[3])
    expect(budgets[0]).toBeDefined()
    expect(budgets[1]).toBe(budgets[0])
  })

  it('reports that the search was cut short, from whichever calendar cut it', async () => {
    const c = await withCalendars()
    // The second calendar is the one that runs out, so a check that only looked
    // at the first would miss it.
    searchEventsFn.mockImplementation(
      async (href: string, _q: string, _s: unknown, budget: { truncated: boolean }) => {
        if (href === PERSONAL.href) budget.truncated = true
        return []
      }
    )

    expect((await c.searchEvents('dentist')).truncated).toBe(true)
  })

  it('does not claim a complete search was cut short', async () => {
    const c = await withCalendars()
    searchEventsFn.mockResolvedValue([makeEvent(PERSONAL.href)])

    expect((await c.searchEvents('dentist')).truncated).toBe(false)
  })
})

describe('component-set filtering', () => {
  const TASKS_CAL = {
    href: '/cal/tasks/',
    displayName: 'Tasks',
    supportsEvents: false,
    supportsTasks: true
  }

  it('loadEvents skips a VTODO-only calendar', async () => {
    listCalendars.mockResolvedValue([MUTTER, TASKS_CAL])
    fetchEvents.mockResolvedValue([])

    const { loadCalendars, loadEvents } = useCalendar()
    await loadCalendars()
    await loadEvents(new Date(2026, 7, 1), new Date(2026, 7, 31))

    expect(fetchEvents).toHaveBeenCalledTimes(1)
    expect(fetchEvents).toHaveBeenCalledWith(
      '/cal/mutter/',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      // The expansion budget, which is read back afterwards to find out whether
      // anything was dropped (#118). One per calendar, not one for all of them.
      expect.objectContaining({ truncated: false }),
      // And the part of the padded range that is on screen (#122).
      expect.objectContaining({ from: expect.any(Date), to: expect.any(Date) })
    )
  })

  it('loadTasks fetches only VTODO-capable calendars', async () => {
    listCalendars.mockResolvedValue([MUTTER, TASKS_CAL])
    fetchTasks.mockResolvedValue([])

    const { loadCalendars, loadTasks } = useCalendar()
    await loadCalendars()
    await loadTasks()

    expect(fetchTasks).toHaveBeenCalledTimes(1)
    expect(fetchTasks).toHaveBeenCalledWith('/cal/tasks/', expect.anything())
  })

  it('loadTasks aggregates tasks from every task calendar', async () => {
    const WORK_CAL = {
      href: '/cal/work/',
      displayName: 'Work',
      supportsEvents: true,
      supportsTasks: true
    }
    listCalendars.mockResolvedValue([TASKS_CAL, WORK_CAL, MUTTER])
    fetchTasks.mockImplementation(async (href: string) =>
      href === '/cal/tasks/' ? [makeTask('/cal/tasks/a.ics')] : [makeTask('/cal/work/b.ics')]
    )

    const { loadCalendars, loadTasks, tasks } = useCalendar()
    await loadCalendars()
    await loadTasks()

    expect(tasks.value).toHaveLength(2)
  })

  it('toggleTaskCompletion flips to completed with the consistent triplet', async () => {
    listCalendars.mockResolvedValue([TASKS_CAL])
    fetchTasks.mockResolvedValue([makeTask('/cal/tasks/a.ics')])
    updateTask.mockResolvedValue('etag-2')

    const { loadCalendars, loadTasks, toggleTaskCompletion, tasks } = useCalendar()
    await loadCalendars()
    await loadTasks()
    await toggleTaskCompletion(tasks.value[0])

    expect(tasks.value[0].status).toBe('COMPLETED')
    expect(tasks.value[0].percentComplete).toBe(100)
    expect(tasks.value[0].completedAt).toBeDefined()
    expect(updateTask).toHaveBeenCalledTimes(1)
  })

  it('toggleTaskCompletion reopens a completed task', async () => {
    listCalendars.mockResolvedValue([TASKS_CAL])
    const done: CalendarTask = {
      ...makeTask('/cal/tasks/a.ics'),
      status: 'COMPLETED',
      percentComplete: 100,
      completedAt: new Date('2026-12-20T10:00:00Z')
    }
    fetchTasks.mockResolvedValue([done])
    updateTask.mockResolvedValue('etag-2')

    const { loadCalendars, loadTasks, toggleTaskCompletion, tasks } = useCalendar()
    await loadCalendars()
    await loadTasks()
    await toggleTaskCompletion(tasks.value[0])

    expect(tasks.value[0].status).toBe('NEEDS-ACTION')
    expect(tasks.value[0].percentComplete).toBe(0)
    expect(tasks.value[0].completedAt).toBeUndefined()
  })
})
