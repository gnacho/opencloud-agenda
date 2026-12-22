import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildIcs, type Calendar, type CalendarEvent, type CalendarTask } from '@/services/caldav'

const listCalendars = vi.fn()
const fetchEvents = vi.fn()
const saveEventFn = vi.fn()
const deleteEventFn = vi.fn()
const putCalendarObject = vi.fn()
const fetchCalendarObjects = vi.fn()
const searchEventsFn = vi.fn()
const fetchTasks = vi.fn()
const updateTask = vi.fn()
// The write half of the client. Without these the double is the ceiling of what
// the suite can reach: every branch inside a function that calls one of them
// survives the whole suite, because no test can get there at all (#182).
const updateEventFn = vi.fn()
const patchRecurringEvent = vi.fn()
const createCalendarFn = vi.fn()
const renameCalendarFn = vi.fn()
const setCalendarColorFn = vi.fn()
const deleteCalendarFn = vi.fn()
const deleteOccurrenceFn = vi.fn()
const deleteSeriesFromFn = vi.fn()
const updateInstanceFn = vi.fn()
const updateSeriesFromFn = vi.fn()
const saveTaskFn = vi.fn()
const deleteTaskFn = vi.fn()

// Every CalDavClient ever built, with the arguments it was built from. The
// methods below are shared across instances on purpose - a test asserting a
// call does not care which instance took it - so this is the only way to see
// that a second client was built at all, which is what #140 was about.
const constructed: Array<{ serverUrl: string; pathId: string; userId: string; token: string }> = []

// Which client took each request. The methods are shared across instances, so
// without this a request made through a stale client is indistinguishable from
// the same request made through the right one - which is how the gap in #140
// stayed invisible.
const servedBy: Array<{ method: string; userId: string }> = []

vi.mock('@/services/caldav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/caldav')>()
  return {
    ...actual,
    CalDavClient: class {
      owner: string
      constructor(serverUrl: string, pathId: string, userId: string, token: string) {
        constructed.push({ serverUrl, pathId, userId, token })
        this.owner = userId
      }
      listCalendars = (...args: unknown[]) => {
        servedBy.push({ method: 'listCalendars', userId: this.owner })
        return listCalendars(...args)
      }
      fetchEvents = (...args: unknown[]) => {
        servedBy.push({ method: 'fetchEvents', userId: this.owner })
        return fetchEvents(...args)
      }
      saveEvent = (...args: unknown[]) => {
        servedBy.push({ method: 'saveEvent', userId: this.owner })
        return saveEventFn(...args)
      }
      // Pure, and the real one is a one-line delegation to the helper this
      // module already exports, so the real helper is what it uses.
      newEventHref = (calendarHref: string, uid: string) => actual.newEventHref(calendarHref, uid)
      deleteEvent = deleteEventFn
      putCalendarObject = putCalendarObject
      fetchCalendarObjects = fetchCalendarObjects
      searchEvents = searchEventsFn
      fetchTasks = fetchTasks
      updateTask = updateTask
      updateEvent = updateEventFn
      patchRecurringEvent = patchRecurringEvent
      createCalendar = createCalendarFn
      renameCalendar = renameCalendarFn
      setCalendarColor = setCalendarColorFn
      deleteCalendar = deleteCalendarFn
      deleteOccurrence = deleteOccurrenceFn
      deleteSeriesFrom = deleteSeriesFromFn
      updateInstance = updateInstanceFn
      updateSeriesFrom = updateSeriesFromFn
      saveTask = saveTaskFn
      deleteTask = deleteTaskFn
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
  constructed.length = 0
  servedBy.length = 0
  listCalendars.mockReset()
  saveEventFn.mockReset()
  fetchEvents.mockReset()
  deleteEventFn.mockReset()
  putCalendarObject.mockReset()
  fetchCalendarObjects.mockReset()
  searchEventsFn.mockReset()
  fetchTasks.mockReset()
  updateTask.mockReset()
  updateEventFn.mockReset()
  patchRecurringEvent.mockReset()
  createCalendarFn.mockReset()
  renameCalendarFn.mockReset()
  setCalendarColorFn.mockReset()
  deleteCalendarFn.mockReset()
  deleteOccurrenceFn.mockReset()
  deleteSeriesFromFn.mockReset()
  updateInstanceFn.mockReset()
  updateSeriesFromFn.mockReset()
  saveTaskFn.mockReset()
  deleteTaskFn.mockReset()
})

describe('whose client the app is holding', () => {
  // The app is an extension inside OpenCloud, so a user switch happens without
  // a page load: the composable outlives it and the cached client is the one
  // thing that must not. Measured in #140: inverting the comparison that
  // decides whether to reuse it passed all 1029 tests, and the inverted version
  // hands the previous user's client - its app token and its calendar home - to
  // whoever is logged in now.

  it('reuses the one it has rather than building another', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    const { loadCalendars } = useCalendar()
    // The composable loads once by itself on creation, so this waits for that
    // to finish: what is being asserted is the cache, not the startup.
    await flush()
    const afterStartup = constructed.length

    await loadCalendars()
    await loadCalendars()
    await flush()

    expect(constructed.length).toBe(afterStartup)
  })

  it('builds one per user, not one per load', async () => {
    // Measured in #140 and left as it is: a load asked for while the startup
    // load is still in flight does build a second client, because the cache is
    // written after the token arrives. It costs an object and no request - two
    // callers share one token request, which useAuth already guarantees - and
    // both clients belong to the same user, so there is nothing to leak. What
    // matters is whose they are, which is what this asserts.
    listCalendars.mockResolvedValue([MUTTER])
    const { loadCalendars } = useCalendar()

    await loadCalendars()
    await flush()

    expect([...new Set(constructed.map((c) => c.userId))]).toEqual(['u1'])
  })

  it('builds a new one for the user who logged in after', async () => {
    listCalendars.mockResolvedValue([MUTTER])
    const { loadCalendars } = useCalendar()
    await loadCalendars()
    await flush()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    await flush()

    // In order, and nobody else: a client for u2 has to exist, and no client
    // may be built for u1 after the switch.
    expect([...new Set(constructed.map((c) => c.userId))]).toEqual(['u1', 'u2'])
    expect(constructed[constructed.length - 1].userId).toBe('u2')
  })

  it('sends a write made right after a switch to the new user', async () => {
    // The dangerous shape, asserted on who served the request rather than on
    // how many clients exist: a write that starts before the app has finished
    // reacting to a user switch must not be authenticated as the user who left.
    //
    // What guarantees it is the watcher, which nulls the client as part of
    // clearing the previous user's state - not the comparison in getClient.
    // That comparison survives every mutation (#140) because the watcher gets
    // there first on every path measured: a load needs a calendar list the
    // watcher has already emptied, and a write awaits before asking for a
    // client. It is a second line of defence and the code now says so.
    listCalendars.mockResolvedValue([MUTTER])
    saveEventFn.mockResolvedValue('"etag-new"')
    const { createEvent } = useCalendar()
    await flush()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    // Deliberately no flush: this is the gap. A save already under way does not
    // wait for a watcher.
    const { title, start, end, allDay } = makeEvent(MUTTER.href)
    await createEvent({ title, start, end, allDay }, MUTTER.href)

    // Asserted on who served the write rather than on how many clients exist,
    // because reusing the stale one builds nothing at all.
    expect(servedBy.filter((r) => r.method === 'saveEvent')).toEqual([
      { method: 'saveEvent', userId: 'u2' }
    ])
  })

  it('throws away the app token that belonged to the user who left', async () => {
    // The token is stored per path id, and leaving it behind leaves a
    // credential for an account nobody is using in this browser any more.
    listCalendars.mockResolvedValue([MUTTER])
    const { loadCalendars } = useCalendar()
    await loadCalendars()
    await flush()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    await flush()

    expect(refs.clearAppToken.mock.calls).toEqual([['p1']])
  })

  it('does not throw away a token on the first load, when nobody left', async () => {
    // There is no previous user to clear after, and clearing here would revoke
    // the token the load in flight is authenticating with.
    listCalendars.mockResolvedValue([MUTTER])
    const { loadCalendars } = useCalendar()

    await loadCalendars()
    await flush()

    const refs = __instances[__instances.length - 1]
    expect(refs.clearAppToken.mock.calls).toEqual([])
  })
})

describe('which calendar the app writes to by default', () => {
  // The two rules are deliberately asymmetric and both were unasserted (#140):
  // a server that declares no component types means "anything goes" for events
  // and nothing for tasks, because a VTODO written into a collection that
  // rejects them is a task the user loses.
  const UNDECLARED: Calendar = {
    href: '/cal/undeclared/',
    displayName: 'Undeclared',
    color: '#777777'
  } as Calendar
  const TASKS_ONLY: Calendar = {
    href: '/cal/tasks/',
    displayName: 'Tasks',
    color: '#888888',
    supportsEvents: false,
    supportsTasks: true
  }

  it('picks a calendar that declares nothing, because that means anything', async () => {
    // RFC 4791 §5.2.3: a collection with no supported-calendar-component-set
    // accepts every component. Requiring the property instead would leave such
    // a server with no active calendar and an app that cannot save at all.
    listCalendars.mockResolvedValue([UNDECLARED, MUTTER])
    const { loadCalendars, activeCalendarHref } = useCalendar()

    await loadCalendars()
    await flush()

    expect(activeCalendarHref.value).toBe(UNDECLARED.href)
  })

  it('skips a calendar that says it holds no events', async () => {
    listCalendars.mockResolvedValue([TASKS_ONLY, MUTTER])
    const { loadCalendars, activeCalendarHref } = useCalendar()

    await loadCalendars()
    await flush()

    expect(activeCalendarHref.value).toBe(MUTTER.href)
  })

  it('sends tasks only to a calendar that says it takes them', async () => {
    // The mirror image of the rule above, and the reason it is not the same
    // rule: silence is a yes for events and a no for tasks.
    listCalendars.mockResolvedValue([UNDECLARED, MUTTER, TASKS_ONLY])
    const { loadCalendars, activeTaskCalendarHref } = useCalendar()

    await loadCalendars()
    await flush()

    expect(activeTaskCalendarHref.value).toBe(TASKS_ONLY.href)
  })

  it('leaves the task calendar unset when no calendar takes tasks', async () => {
    // Better than guessing: the task dialog refuses to save without one, which
    // is an error the user can act on, rather than a write that is rejected.
    listCalendars.mockResolvedValue([UNDECLARED, MUTTER])
    const { loadCalendars, activeTaskCalendarHref } = useCalendar()

    await loadCalendars()
    await flush()

    expect(activeTaskCalendarHref.value).toBeNull()
  })
})

describe('hiding and showing a calendar', () => {
  it('shows it again when the user reticks it', async () => {
    // The toggle is the only way back: with it stuck on hide, a calendar the
    // user unticks stays gone for the rest of the session and the tick box does
    // nothing when clicked again.
    const c = await loadedWithCalendar(MUTTER)

    c.toggleCalendar(MUTTER.href)
    expect(c.hiddenCalendars.value.has(MUTTER.href)).toBe(true)
    c.toggleCalendar(MUTTER.href)

    expect(c.hiddenCalendars.value.has(MUTTER.href)).toBe(false)
  })
})

describe('what a reload must not change', () => {
  /** Two calendars that both serve events and both take tasks, so that the
   *  default and the user's pick are never the same href. */
  async function withBoth() {
    const c = useCalendar()
    listCalendars.mockResolvedValue([
      { ...MUTTER, supportsTasks: true },
      { ...PERSONAL, supportsTasks: true }
    ])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    return c
  }

  it('keeps the calendar the user picked', async () => {
    // The default is for the first load, when there is nothing to respect.
    // Applied on every load, a refresh - which the view does on focus - moves
    // the selection back to the first calendar, and the next event the user
    // creates is written somewhere they did not choose.
    const c = await withBoth()
    c.activeCalendarHref.value = PERSONAL.href

    await c.loadCalendars()

    expect(c.activeCalendarHref.value).toBe(PERSONAL.href)
  })

  it('keeps the task list the user picked', async () => {
    const c = await withBoth()
    c.activeTaskCalendarHref.value = PERSONAL.href

    await c.loadCalendars()

    expect(c.activeTaskCalendarHref.value).toBe(PERSONAL.href)
  })

  it('leaves the grid and the error alone when there is nothing to load from', async () => {
    // A moment with no calendars is an ordinary one: a user switch, or a list
    // that failed. Measured - the guard keeps the events already drawn and the
    // message already shown; without it both are replaced by an empty load that
    // reports success.
    const c = useCalendar()
    listCalendars.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.events.value = [makeEvent(MUTTER.href)]
    c.error.value = 'Could not reach the server'

    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.events.value).toHaveLength(1)
    expect(c.error.value).toBe('Could not reach the server')
  })
})

describe('loadEvents - calendar colour must not touch the event', () => {
  // Regression: the calendar colour used to be copied onto every loaded event.
  // CalendarEvent.color is written out as a COLOR property by buildIcs, so the
  // colour ended up inside the stored .ics - and an event moved from an orange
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
// The same guards `loadEvents` has, on the two loads that had none (#189).
describe('stale-response guards on the other two loads', () => {
  /** An instance past the load its immediate watcher fires on construction. */
  async function settled() {
    listCalendars.mockResolvedValue([MUTTER])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()
    await flush()
    listCalendars.mockReset()
    return c
  }

  it('discards a slow older list when a newer one has already written', async () => {
    // Two loads race on every ordinary refresh: the view reloads on focus and
    // the user can hit refresh over it. The later answer is the current one;
    // without the id, whichever the server happens to answer last wins and the
    // sidebar can end up showing a list from before a calendar was created.
    const c = await settled()
    const slow = deferred<Calendar[]>()
    listCalendars.mockImplementationOnce(() => slow.promise)
    listCalendars.mockResolvedValue([PERSONAL])

    const older = c.loadCalendars()
    await c.loadCalendars()
    expect(c.calendars.value.map((cal) => cal.href)).toEqual([PERSONAL.href])

    slow.resolve([MUTTER])
    await older
    await flush()

    expect(c.calendars.value.map((cal) => cal.href)).toEqual([PERSONAL.href])
  })

  it('does not let a discarded older list clear the loading flag', async () => {
    // The newer load is still running. A flag cleared by the one that was
    // thrown away takes the progress bar down over a sidebar that is still
    // empty, which reads as an account with no calendars.
    const c = await settled()
    const slow1 = deferred<Calendar[]>()
    const slow2 = deferred<Calendar[]>()
    listCalendars.mockImplementationOnce(() => slow1.promise)
    listCalendars.mockImplementationOnce(() => slow2.promise)

    const older = c.loadCalendars()
    void c.loadCalendars()
    await flush()
    slow1.resolve([MUTTER])
    await older
    await flush()

    expect(c.loading.value).toBe(true)

    slow2.resolve([PERSONAL])
    await flush()
    expect(c.loading.value).toBe(false)
  })

  it('never shows the calendars of a user who has logged out', async () => {
    // Logging out is what the load id cannot see: it starts no new load, so the
    // id never moves and the session counter is the only thing between the
    // previous user's calendars and the screen. Measured: the list arrives
    // after the logout and `listCalendars` is never called again.
    const c = await settled()
    const slow = deferred<Calendar[]>()
    listCalendars.mockImplementationOnce(() => slow.promise)

    const inFlight = c.loadCalendars()
    __instances[__instances.length - 1].userId.value = ''
    await flush()
    slow.resolve([MUTTER])
    await inFlight
    await flush()

    expect(c.calendars.value).toEqual([])
    expect(listCalendars).toHaveBeenCalledTimes(1)
  })

  it('stays silent when a load that was superseded fails', async () => {
    // Its result is obsolete, not something the user did wrong: an error banner
    // from it sits over the data the current load just put on screen.
    listCalendars.mockResolvedValue([MUTTER])
    const slow = deferred<CalendarEvent[]>()
    fetchEvents.mockImplementationOnce(() => slow.promise)
    fetchEvents.mockResolvedValueOnce([])
    const c = useCalendar()
    await c.loadCalendars()
    await flush()

    const older = c.loadEvents(MARCH.from, MARCH.to)
    await c.loadEvents(APRIL.from, APRIL.to)
    slow.reject(new Error('REPORT failed'))
    await older.catch(() => {})
    await flush()

    expect(c.error.value).toBeNull()
  })

  it('does not let a discarded older task load clear its flag', async () => {
    const slow1 = deferred<CalendarTask[]>()
    const slow2 = deferred<CalendarTask[]>()
    fetchTasks.mockImplementationOnce(() => slow1.promise)
    fetchTasks.mockImplementationOnce(() => slow2.promise)
    const c = await loadedWithCalendar(TAGGED)

    const older = c.loadTasks()
    void c.loadTasks()
    await flush()
    slow1.resolve([])
    await older
    await flush()

    expect(c.tasksLoading.value).toBe(true)

    slow2.resolve([])
    await flush()
    expect(c.tasksLoading.value).toBe(false)
  })
})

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
    void loadCalendars() // call 2 - hangs on the deferred reply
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
    void loadCalendars() // call 2 - hangs on the deferred 401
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

// Issue #228: the three writes a series edit can be, measured as never executed
// by any test. The view was already asserted to call the right one of the three
// (#224) and the ICS surgery underneath them is covered to the last branch
// (#218); this is the link in between, which decides what the surgery is asked
// to do and where the request goes.

describe('what each series write sends', () => {
  /** An occurrence of a series, as the grid hands it over after an edit. */
  function anOccurrence(over: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      uid: 'series-1-20260314T080000Z',
      seriesUid: 'series-1',
      title: 'Standup',
      description: 'Daily',
      location: 'Room 2',
      start: new Date(Date.UTC(2026, 2, 14, 8, 0)),
      end: new Date(Date.UTC(2026, 2, 14, 8, 30)),
      allDay: false,
      rrule: 'FREQ=WEEKLY;COUNT=10',
      etag: 'etag-7',
      calendarHref: `${TAGGED.href}series-1.ics`,
      ...over
    }
  }

  // The seven fields this app owns on an event. Any one of them left out of the
  // object the surgery is given is silently dropped from what gets stored: the
  // helpers below write the fields they are handed and nothing else, so a
  // missing `rrule` unrolls a series into a single event and a missing `allDay`
  // turns an all-day event into one that starts at midnight.
  const EVERY_FIELD = {
    title: 'Standup',
    description: 'Daily',
    location: 'Room 2',
    start: new Date(Date.UTC(2026, 2, 14, 8, 0)),
    end: new Date(Date.UTC(2026, 2, 14, 8, 30)),
    allDay: false,
    rrule: 'FREQ=WEEKLY;COUNT=10'
  }

  it('hands "this occurrence" the object, and every field of it', async () => {
    const c = await loadedWithCalendar(TAGGED)

    await c.updateInstance(anOccurrence())

    expect(updateInstanceFn).toHaveBeenCalledTimes(1)
    const [href, event, fields] = updateInstanceFn.mock.calls[0]
    expect(href).toBe(`${TAGGED.href}series-1.ics`)
    expect((event as CalendarEvent).uid).toBe('series-1-20260314T080000Z')
    expect(fields).toEqual(EVERY_FIELD)
  })

  it('hands "this and following" the same fields, plus a UID for the new half', async () => {
    // Splitting a series leaves two objects on the server and the second one
    // needs a UID of its own. Reusing the old one makes the two halves the same
    // object as far as CalDAV is concerned, and the second PUT overwrites the
    // first.
    const c = await loadedWithCalendar(TAGGED)

    await c.updateSeriesFrom(anOccurrence())

    const [href, , fields, newUid] = updateSeriesFromFn.mock.calls[0]
    expect(href).toBe(`${TAGGED.href}series-1.ics`)
    expect(fields).toEqual(EVERY_FIELD)
    expect(newUid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(newUid).not.toBe('series-1')
  })

  it('gives a different UID to every split, not one per session', async () => {
    const c = await loadedWithCalendar(TAGGED)

    await c.updateSeriesFrom(anOccurrence())
    await c.updateSeriesFrom(anOccurrence({ start: new Date(Date.UTC(2026, 2, 21, 8, 0)) }))

    const [first, second] = updateSeriesFromFn.mock.calls.map((call) => call[3])
    expect(first).not.toBe(second)
  })

  it('patches the series by its own UID, not by the UID of the occurrence', async () => {
    // The UID of an occurrence is synthetic - the series UID with its start
    // stuck on the end - and there is no object on the server by that name. Sent
    // as it is, the whole-series move is a PUT to something that does not exist.
    const c = await loadedWithCalendar(TAGGED)

    await c.moveSeries(anOccurrence(), new Date(Date.UTC(2026, 2, 14, 7, 0)))

    const [href, seriesUid, fields, originalStart] = patchRecurringEvent.mock.calls[0]
    expect(href).toBe(`${TAGGED.href}series-1.ics`)
    expect(seriesUid).toBe('series-1')
    expect(fields).toEqual(EVERY_FIELD)
    // Where the event was before the drag, which is what the offset is measured
    // from: handed the new start instead, the series moves by nothing at all.
    expect((originalStart as Date).toISOString()).toBe('2026-03-14T07:00:00.000Z')
  })

  it('falls back to the event UID when there is no series UID', async () => {
    // An event with an RRULE and no overrides is its own series: it is the
    // master object, so its own UID is the one to patch. Without the fallback
    // the request goes to `undefined` and the series is never touched.
    const c = await loadedWithCalendar(TAGGED)

    await c.moveSeries(
      anOccurrence({ uid: 'weekly-1', seriesUid: undefined }),
      new Date(Date.UTC(2026, 2, 14, 7, 0))
    )

    expect(patchRecurringEvent.mock.calls[0][1]).toBe('weekly-1')
  })

  it('leaves out what the server owns and this app does not edit', async () => {
    // The etag, the colour and the attendees are not part of a series edit: sent
    // as fields, they would be written back into the stored object from whatever
    // the grid happened to be holding.
    const c = await loadedWithCalendar(TAGGED)

    await c.updateInstance(
      anOccurrence({ color: '#ff0000', organizer: { email: 'mailto:a@example.org' } })
    )

    expect(Object.keys(updateInstanceFn.mock.calls[0][2] as object).sort()).toEqual(
      ['allDay', 'description', 'end', 'location', 'rrule', 'start', 'title'].sort()
    )
  })
})

// Issue #229: a series write cannot be patched into the list - it can create or
// remove whole objects - so each of the three ends with a re-read. Which range
// that re-read asks for was never asserted, and it was the wrong one.

describe('the range a series edit re-reads', () => {
  /** The visible range of the last fetch, which is what the grid is showing. */
  function lastFocus() {
    const [, , , , , focus] = fetchEvents.mock.calls[fetchEvents.mock.calls.length - 1]
    return focus as { from: Date; to: Date }
  }

  const aSeriesEvent = { ...makeEvent(TAGGED.href), seriesUid: 'series-1' }

  it.each([
    { what: 'one occurrence', write: 'updateInstance' as const },
    { what: 'this and following', write: 'updateSeriesFrom' as const },
    { what: 'the whole series', write: 'moveSeries' as const }
  ])('reads back the month on screen after editing $what', async ({ write }) => {
    // `loadEvents` replaces the list rather than merging into it, so a reload of
    // the wrong range does not just waste a request: it empties the month the
    // user is looking at, and leaves it empty until the view is navigated away
    // and back. On the current month the padding hides it, which is why this
    // went unreported for as long as it did.
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    fetchEvents.mockClear()

    if (write === 'moveSeries') await c.moveSeries(aSeriesEvent, new Date(Date.UTC(2026, 2, 2)))
    else await c[write](aSeriesEvent)

    expect(fetchEvents).toHaveBeenCalledTimes(1)
    expect(lastFocus().from.toISOString()).toBe(MARCH.from.toISOString())
    expect(lastFocus().to.toISOString()).toBe(MARCH.to.toISOString())
  })

  it('follows the grid when the user moves to another month first', async () => {
    // The range is whatever was asked for last, not whatever was asked for
    // first: a reload pinned to the first render is the same bug one month out.
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)
    await c.loadEvents(APRIL.from, APRIL.to)
    fetchEvents.mockClear()

    await c.updateInstance(aSeriesEvent)

    expect(lastFocus().from.toISOString()).toBe(APRIL.from.toISOString())
  })

  it('has nothing to read back before the grid has said which dates it shows', async () => {
    // Reachable: the dialog can be opened from a search result, and a reload of
    // a range nobody asked for is a request whose answer has nowhere to go.
    const c = await loadedWithCalendar(TAGGED)
    fetchEvents.mockClear()

    await c.updateSeriesFrom(aSeriesEvent)

    expect(fetchEvents).not.toHaveBeenCalled()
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

describe('reporting an object the calendar could not read', () => {
  /** A client that meets a malformed VEVENT, the way parseEvents does. */
  const unreadable = (n: number) =>
    fetchEvents.mockImplementation(
      (href: string, from: Date, to: Date, signal: unknown, budget: { unreadable: number }) => {
        budget.unreadable += n
        return Promise.resolve([makeEvent(href)])
      }
    )

  it('says nothing when every object parsed', async () => {
    const c = await loadedWithCalendar(TAGGED)
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.eventsUnreadable.value).toBe(0)
  })

  it('adds up what every calendar could not read', async () => {
    // Added rather than or-ed, unlike the truncation flag: two calendars with a
    // broken object each have two missing events, and a count that collapsed to
    // "some" would be no better than the silence it replaces (#112).
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    unreadable(1)
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.eventsUnreadable.value).toBe(2)
  })

  it('keeps saying so for a window served from cache', async () => {
    // A malformed object stays malformed until the ctag changes, so the notice
    // has to survive a month that is answered without a request.
    const c = await loadedWithCalendar(TAGGED)
    unreadable(1)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(c.eventsUnreadable.value).toBe(1)

    await c.loadEvents(APRIL.from, APRIL.to)

    expect(fetchEvents).toHaveBeenCalledTimes(1)
    expect(c.eventsUnreadable.value).toBe(1)
  })

  it('does not double count the same calendar across loads', async () => {
    // The count is of what this load found, not a running total: re-reading the
    // same calendar four times is still one broken object.
    const c = await loadedWithCalendar(TAGGED)
    unreadable(1)
    await c.loadEvents(MARCH.from, MARCH.to)
    await c.loadEvents(APRIL.from, APRIL.to)
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.eventsUnreadable.value).toBe(1)
  })

  it('takes it back when a later load reads everything', async () => {
    const c = await loadedWithCalendar(TAGGED)
    unreadable(1)
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(c.eventsUnreadable.value).toBe(1)

    fetchEvents.mockImplementation(() => Promise.resolve([]))
    await c.loadEvents(new Date(Date.UTC(2026, 9, 1)), new Date(Date.UTC(2026, 10, 1)))

    expect(c.eventsUnreadable.value).toBe(0)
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

// The write half of the composable, which nothing reached until the double
// grew the methods it was missing (#182).
// ---------------------------------------------------------------------------

describe('creating an event', () => {
  it('keeps the etag the server answered with', async () => {
    // The etag is the If-Match of the next write. Dropped here, the next edit
    // of a freshly created event either overwrites blind or comes back 412,
    // depending on which the server prefers.
    const c = await loadedWithCalendar(TAGGED)
    saveEventFn.mockResolvedValue('"etag-from-server"')

    const made = await c.createEvent({
      title: 'Neu',
      start: new Date(2026, 2, 6, 9, 0),
      end: new Date(2026, 2, 6, 10, 0),
      allDay: false
    })

    expect(made.etag).toBe('"etag-from-server"')
    expect(c.events.value.at(-1)!.etag).toBe('"etag-from-server"')
  })

  it('writes to the calendar the user has selected', async () => {
    // With two calendars loaded, ignoring the active one means every event the
    // user creates lands in whichever collection the server listed first.
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.activeCalendarHref.value = PERSONAL.href
    saveEventFn.mockResolvedValue('"e1"')

    const made = await c.createEvent({
      title: 'Neu',
      start: new Date(2026, 2, 6, 9, 0),
      end: new Date(2026, 2, 6, 10, 0),
      allDay: false
    })

    expect(made.calendarHref.startsWith(PERSONAL.href)).toBe(true)
  })

  it('takes an explicit calendar over the active one', async () => {
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.activeCalendarHref.value = PERSONAL.href
    saveEventFn.mockResolvedValue('"e1"')

    const made = await c.createEvent(
      {
        title: 'Neu',
        start: new Date(2026, 2, 6, 9, 0),
        end: new Date(2026, 2, 6, 10, 0),
        allDay: false
      },
      MUTTER.href
    )

    expect(made.calendarHref.startsWith(MUTTER.href)).toBe(true)
  })

  it('falls back to the first calendar when none is active', async () => {
    // Which is what the first render looks like: the collections have arrived
    // and the user has not picked anything yet.
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.activeCalendarHref.value = null
    saveEventFn.mockResolvedValue('"e1"')

    const made = await c.createEvent({
      title: 'Neu',
      start: new Date(2026, 2, 6, 9, 0),
      end: new Date(2026, 2, 6, 10, 0),
      allDay: false
    })

    expect(made.calendarHref.startsWith(MUTTER.href)).toBe(true)
  })

  it('refuses to invent a destination when there is no calendar at all', async () => {
    // Without the guard the href is undefined, the PUT goes to a URL built from
    // it, and what the user sees is a save that reports success and an event
    // that is nowhere.
    const c = useCalendar()
    listCalendars.mockResolvedValue([])
    await c.loadCalendars()
    await flush()

    await expect(
      c.createEvent({
        title: 'Neu',
        start: new Date(2026, 2, 6, 9, 0),
        end: new Date(2026, 2, 6, 10, 0),
        allDay: false
      })
    ).rejects.toThrow('No calendar available')
    expect(saveEventFn).not.toHaveBeenCalled()
  })

  it('shows the event without waiting for a reload', async () => {
    // The optimistic update is the whole reason a creation feels instant; the
    // alternative is a grid that stays empty until the next fetch.
    const c = await loadedWithCalendar(TAGGED)
    saveEventFn.mockResolvedValue('"e1"')

    await c.createEvent({
      title: 'Neu',
      start: new Date(2026, 2, 6, 9, 0),
      end: new Date(2026, 2, 6, 10, 0),
      allDay: false
    })

    expect(c.events.value.map((e) => e.title)).toContain('Neu')
  })
})

describe('writing a task', () => {
  const TASKS_OK = {
    ...TAGGED,
    href: '/cal/withtasks/',
    displayName: 'With tasks',
    supportsTasks: true
  }
  const EVENTS_ONLY = {
    ...TAGGED,
    href: '/cal/eventsonly/',
    displayName: 'Events only',
    supportsTasks: false
  }

  function aTask(uid: string, href: string): CalendarTask {
    return {
      uid,
      title: uid,
      status: 'NEEDS-ACTION',
      percentComplete: 0,
      calendarHref: `${href}${uid}.ics`
    }
  }

  it('never puts a task in a collection that says it takes none', async () => {
    // A VTODO written into an events-only collection is either rejected or
    // accepted and never shown again, depending on the server. Picking the
    // first calendar instead of the first one that takes tasks is how that
    // happens.
    const c = useCalendar()
    listCalendars.mockResolvedValue([EVENTS_ONLY, TASKS_OK])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.activeTaskCalendarHref.value = null
    saveTaskFn.mockResolvedValue('"t1"')

    const made = await c.createTask({ title: 'Report', status: 'NEEDS-ACTION', percentComplete: 0 })

    expect(made.calendarHref.startsWith(TASKS_OK.href)).toBe(true)
  })

  it('writes to the task calendar the user selected, not the first that takes tasks', async () => {
    // With two collections that both take tasks, ignoring the selection sends
    // every task to whichever one the server listed first. The test above
    // cannot see it: there the selection is empty on purpose, so the fallback
    // is the right answer either way (#182).
    const SECOND_TASKS = { ...TASKS_OK, href: '/cal/moretasks/', displayName: 'More tasks' }
    const c = useCalendar()
    listCalendars.mockResolvedValue([TASKS_OK, SECOND_TASKS])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.activeTaskCalendarHref.value = SECOND_TASKS.href
    saveTaskFn.mockResolvedValue('"t1"')

    const made = await c.createTask({ title: 'Report', status: 'NEEDS-ACTION', percentComplete: 0 })

    expect(made.calendarHref.startsWith(SECOND_TASKS.href)).toBe(true)
  })

  it('deletes the task it was given and no other', async () => {
    // Inverted, the list keeps exactly the task the server just deleted and
    // drops the rest, so a tick on one task empties the view.
    const c = await loadedWithCalendar(TASKS_OK)
    deleteTaskFn.mockResolvedValue(undefined)
    c.tasks.value = [aTask('t1', TASKS_OK.href), aTask('t2', TASKS_OK.href)]

    await c.deleteTask(aTask('t1', TASKS_OK.href))

    expect(c.tasks.value.map((t) => t.uid)).toEqual(['t2'])
  })
})

describe('editing one occurrence of a series', () => {
  /** A weekly series with two occurrences loaded, 08:00 to 09:00. */
  async function withSeries() {
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o1',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 14, 8, 0),
        end: new Date(2026, 7, 14, 9, 0)
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'o2',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 21, 8, 0),
        end: new Date(2026, 7, 21, 9, 0)
      }
    ]
    return c
  }

  /** The dragged occurrence: two hours later and half an hour longer. */
  function dragged() {
    return {
      ...makeEvent(TAGGED.href),
      uid: 'o1',
      seriesUid: 's1',
      calendarHref: `${TAGGED.href}s.ics`,
      start: new Date(2026, 7, 14, 10, 0),
      end: new Date(2026, 7, 14, 11, 30)
    }
  }

  it('tells the server where the occurrence was, so the series moves BY that much', async () => {
    // Without the original start, patchRecurringEvent has nothing to measure
    // the move against and moves the series TO that date instead: a weekly
    // meeting dragged one hour becomes a weekly meeting that only ever happens
    // on the day the user dragged.
    const c = await withSeries()
    patchRecurringEvent.mockResolvedValue('"patched"')

    await c.updateEvent(dragged())

    expect(patchRecurringEvent).toHaveBeenCalledWith(
      `${TAGGED.href}s.ics`,
      's1',
      expect.objectContaining({ start: new Date(2026, 7, 14, 10, 0) }),
      new Date(2026, 7, 14, 8, 0)
    )
  })

  it('shifts every occurrence on screen by the same amount', async () => {
    // The optimistic half of the same move. Without it the drag snaps back to
    // where it was until a refetch; with only the start shifted, every
    // occurrence of a resized series keeps its old end and the one the user
    // dragged is the only one the right length.
    const c = await withSeries()
    patchRecurringEvent.mockResolvedValue('"patched"')

    await c.updateEvent(dragged())

    expect(
      c.events.value.map((e) => [e.uid, e.start.getHours(), e.end.getHours(), e.end.getMinutes()])
    ).toEqual([
      ['o1', 10, 11, 30],
      ['o2', 10, 11, 30]
    ])
  })
})

describe('deleting part of a series', () => {
  /** Three weekly occurrences on the 7th, 14th and 21st, all with an etag. */
  async function withThree(recurrenceIds = false) {
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [7, 14, 21].map((day, i) => ({
      ...makeEvent(TAGGED.href),
      uid: `o${i + 1}`,
      seriesUid: 's1',
      calendarHref: `${TAGGED.href}s.ics`,
      start: new Date(2026, 7, day, 8, 0),
      end: new Date(2026, 7, day, 9, 0),
      recurrenceId: recurrenceIds ? new Date(2026, 7, day, 8, 0) : undefined,
      etag: '"e1"'
    }))
    return c
  }

  it('clears the etags of the occurrences that survive one deletion', async () => {
    // Deleting an occurrence adds an EXDATE to the master ICS, so its etag
    // changes. Kept, the next "delete series" sends a stale If-Match and comes
    // back 412 - which is the failure the comment on that line exists to
    // prevent, and which nothing was checking.
    const c = await withThree()
    deleteOccurrenceFn.mockResolvedValue(undefined)
    c.events.value = [
      ...c.events.value,
      { ...makeEvent(TAGGED.href), uid: 'z1', calendarHref: `${TAGGED.href}z.ics`, etag: '"z"' }
    ]

    await c.deleteOccurrence({ ...c.events.value[0] })

    expect(c.events.value.map((e) => [e.uid, e.etag ?? null])).toEqual([
      ['o2', null],
      ['o3', null],
      ['z1', '"z"']
    ])
  })

  it('cuts the series at the occurrence, taking it with the rest', async () => {
    // "Delete this and everything after" includes this one: left out, the
    // occurrence the user asked to remove is the one that stays behind.
    const c = await withThree()
    deleteSeriesFromFn.mockResolvedValue(undefined)

    await c.deleteSeriesFrom({ ...c.events.value[1] })

    expect(c.events.value.map((e) => e.uid)).toEqual(['o1'])
  })

  it('cuts at the slot the occurrence belongs to, not where it was dragged', async () => {
    // An occurrence moved to a later date still belongs to its original slot,
    // which is what RECURRENCE-ID records and what the server cuts at. Using
    // the visible start instead cuts later than the user asked and leaves
    // occurrences the server has already deleted on the grid.
    const c = await withThree(true)
    deleteSeriesFromFn.mockResolvedValue(undefined)

    await c.deleteSeriesFrom({
      ...c.events.value[1],
      start: new Date(2026, 7, 28, 8, 0),
      end: new Date(2026, 7, 28, 9, 0)
    })

    expect(c.events.value.map((e) => e.uid)).toEqual(['o1'])
  })

  it('clears the etags of what survives the cut and nothing else', async () => {
    // The same reasoning as one deletion - the master ICS changed, so the etag
    // the surviving occurrences are holding is stale - applied to the other
    // half of the decision, measured as never taken (#228). An event from
    // somewhere else has no reason to lose its etag: cleared, the next edit of
    // it writes with no If-Match and overwrites whatever another client did.
    const c = await withThree()
    deleteSeriesFromFn.mockResolvedValue(undefined)
    c.events.value = [
      ...c.events.value,
      { ...makeEvent(TAGGED.href), uid: 'z1', calendarHref: `${TAGGED.href}z.ics`, etag: '"z"' }
    ]

    await c.deleteSeriesFrom({ ...c.events.value[1] })

    expect(c.events.value.map((e) => [e.uid, e.etag ?? null])).toEqual([
      ['o1', null],
      ['z1', '"z"']
    ])
  })
})

describe('a token the server no longer knows', () => {
  /** An instance past the load the immediate watcher fires on construction. */
  async function fresh() {
    listCalendars.mockResolvedValue([MUTTER])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()
    await flush()
    listCalendars.mockReset()
    return c
  }

  it('fetches a new token and retries once', async () => {
    // The app token can be revoked from OpenCloud settings at any time. The
    // retry is what turns that into a blink rather than an error the user has
    // to react to.
    const c = await fresh()
    listCalendars.mockRejectedValueOnce(new Error('401 Unauthorized')).mockResolvedValue([MUTTER])

    await c.loadCalendars()

    expect(listCalendars).toHaveBeenCalledTimes(2)
    expect(c.error.value).toBeNull()
  })

  it('recognises a 401 wherever it sits in the message', async () => {
    // The text comes from whichever layer raised it, so anchoring the match to
    // the start of the message turns the retry off for every wrapper that
    // prefixes it - and the user is shown a bare "HTTP 401" they can do nothing
    // about.
    const c = await fresh()
    listCalendars
      .mockRejectedValueOnce(new Error('HTTP 401 on PROPFIND'))
      .mockResolvedValue([MUTTER])

    await c.loadCalendars()

    expect(listCalendars).toHaveBeenCalledTimes(2)
    expect(c.error.value).toBeNull()
  })

  it('does not retry a refusal that a new token cannot fix', async () => {
    // A 403 is the server saying this user may not have it, and asking again
    // with a fresh token spends a round trip to be told the same thing while
    // the real reason is hidden from the user.
    const c = await fresh()
    listCalendars.mockRejectedValueOnce(new Error('403 Forbidden')).mockResolvedValue([MUTTER])

    await c.loadCalendars()

    expect(listCalendars).toHaveBeenCalledTimes(1)
    expect(c.error.value).toBe('403 Forbidden')
  })
})

describe('the calendars themselves', () => {
  /** Two calendars loaded, the first active, one event in each. */
  async function withTwo() {
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.events.value = [
      { ...makeEvent(MUTTER.href), uid: 'm1', calendarHref: `${MUTTER.href}m1.ics` },
      { ...makeEvent(PERSONAL.href), uid: 'p1', calendarHref: `${PERSONAL.href}p1.ics` }
    ]
    return c
  }

  it('recolours the calendar the user picked and leaves the others alone', async () => {
    // Inverted, the colour is painted on every calendar except the one the user
    // was editing - and since the server was told the right one, a reload puts
    // it back, which makes it look like the app simply lost the change.
    const c = await withTwo()
    setCalendarColorFn.mockResolvedValue(undefined)

    await c.setCalendarColor(PERSONAL.href, '#8e44ad')

    expect(c.calendars.value.map((cal) => [cal.href, cal.color])).toEqual([
      [MUTTER.href, MUTTER.color],
      [PERSONAL.href, '#8e44ad']
    ])
  })

  it('takes the events of a deleted calendar off the grid', async () => {
    // Event hrefs live inside the collection, so the comparison has to be a
    // prefix: matched exactly, nothing is ever removed and the events of a
    // calendar that no longer exists stay drawn until the next reload.
    const c = await withTwo()
    deleteCalendarFn.mockResolvedValue(undefined)

    await c.deleteCalendar(MUTTER.href)

    expect(c.calendars.value.map((cal) => cal.href)).toEqual([PERSONAL.href])
    expect(c.events.value.map((e) => e.uid)).toEqual(['p1'])
  })

  it('moves the selection to a calendar that still exists', async () => {
    // Left pointing at a deleted collection, every write the user makes next
    // goes to a URL the server has no collection for.
    const c = await withTwo()
    deleteCalendarFn.mockResolvedValue(undefined)
    c.activeCalendarHref.value = MUTTER.href

    await c.deleteCalendar(MUTTER.href)

    expect(c.activeCalendarHref.value).toBe(PERSONAL.href)
  })

  it('leaves nothing selected when the last calendar is gone', async () => {
    const c = useCalendar()
    listCalendars.mockResolvedValue([MUTTER])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    deleteCalendarFn.mockResolvedValue(undefined)

    await c.deleteCalendar(MUTTER.href)

    expect(c.activeCalendarHref.value).toBeNull()
  })

  it('does not let a deleted calendar hand its hidden flag to the next one', async () => {
    // The flag is keyed by href, and a server reuses hrefs: create a calendar
    // after deleting a hidden one and it can arrive invisible, with the only
    // cure being a checkbox the user does not know to look at.
    const c = await withTwo()
    deleteCalendarFn.mockResolvedValue(undefined)
    c.toggleCalendar(MUTTER.href)
    expect(c.hiddenCalendars.value.has(MUTTER.href)).toBe(true)

    await c.deleteCalendar(MUTTER.href)

    expect(c.hiddenCalendars.value.has(MUTTER.href)).toBe(false)
  })

  it('leaves the other calendars hidden when one of them is deleted', async () => {
    // The guard is not "clear the set": the user's other choices stay.
    const c = await withTwo()
    deleteCalendarFn.mockResolvedValue(undefined)
    c.toggleCalendar(PERSONAL.href)

    await c.deleteCalendar(MUTTER.href)

    expect(c.hiddenCalendars.value.has(PERSONAL.href)).toBe(true)
  })
})

describe('moving an event to another calendar', () => {
  /** The composable with two tagged calendars and one event in the first. */
  async function withEventIn(href: string) {
    const c = useCalendar()
    listCalendars.mockResolvedValue([
      { ...TAGGED, href: '/cal/a/', displayName: 'A' },
      { ...TAGGED, href: '/cal/b/', displayName: 'B' }
    ])
    fetchEvents.mockResolvedValue([])
    await c.loadCalendars()
    await flush()
    c.events.value = [{ ...makeEvent(href), calendarHref: `${href}x1.ics`, etag: '"old"' }]
    return c
  }

  it('writes the event to the new calendar and deletes the old object', async () => {
    // CalDAV has no move: the only honest implementation is write-then-delete,
    // and skipping the delete leaves the user with the same event twice, on two
    // calendars, for good.
    const c = await withEventIn('/cal/a/')
    updateEventFn.mockResolvedValue('"moved"')

    await c.updateEvent({ ...makeEvent('/cal/b/'), calendarHref: '/cal/b/x1.ics', etag: '"old"' })

    expect(updateEventFn).toHaveBeenCalledWith(
      '/cal/a/x1.ics',
      expect.objectContaining({ calendarHref: '/cal/b/x1.ics' })
    )
    expect(deleteEventFn).toHaveBeenCalledWith(
      expect.objectContaining({ calendarHref: '/cal/a/x1.ics' })
    )
    expect(c.events.value.map((e) => [e.calendarHref, e.etag])).toEqual([
      ['/cal/b/x1.ics', '"moved"']
    ])
  })

  it('tells a move apart from an edit in place', async () => {
    // Inverted, an ordinary edit is treated as a move: the same object is
    // written back over itself and then deleted, so saving a title erases the
    // event.
    const c = await withEventIn('/cal/a/')
    updateEventFn.mockResolvedValue('"edited"')

    await c.updateEvent({
      ...makeEvent('/cal/a/'),
      calendarHref: '/cal/a/x1.ics',
      title: 'Hinfahrt, später',
      etag: '"old"'
    })

    expect(deleteEventFn).not.toHaveBeenCalled()
    expect(c.events.value.map((e) => e.title)).toEqual(['Hinfahrt, später'])
  })

  it('drops the cached events of both calendars, not just the destination', async () => {
    // Two collections change in one write. The ctag the app holds for the
    // source was read before it, so the source would keep serving the moved
    // event from cache - the view shows it in both places until a ctag moves
    // for some unrelated reason.
    const c = await withEventIn('/cal/a/')
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(fetchEvents).toHaveBeenCalledTimes(2)
    // After the load, because loadEvents replaces `events` with what the fetch
    // returned: left before it, the event is gone by the time updateEvent looks
    // for the original and the move is taken for an edit in place.
    c.events.value = [{ ...makeEvent('/cal/a/'), calendarHref: '/cal/a/x1.ics', etag: '"old"' }]

    updateEventFn.mockResolvedValue('"moved"')
    await c.updateEvent({ ...makeEvent('/cal/b/'), calendarHref: '/cal/b/x1.ics', etag: '"old"' })
    await c.loadEvents(MARCH.from, MARCH.to)

    expect(fetchEvents).toHaveBeenCalledTimes(4)
  })
})

describe('deleting an event', () => {
  it('takes every occurrence when the object held a series', async () => {
    // Deleting the master ICS deletes the whole series on the server. Removing
    // only the occurrence that was clicked leaves the rest drawn on a grid
    // where they no longer exist, until something forces a refetch.
    const c = await loadedWithCalendar(TAGGED)
    deleteEventFn.mockResolvedValue(undefined)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o1',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'o2',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`
      },
      { ...makeEvent(TAGGED.href), uid: 'z1', calendarHref: `${TAGGED.href}z.ics` }
    ]

    await c.deleteEvent({
      ...makeEvent(TAGGED.href),
      uid: 'o1',
      seriesUid: 's1',
      calendarHref: `${TAGGED.href}s.ics`
    })

    expect(c.events.value.map((e) => e.uid)).toEqual(['z1'])
  })

  it('takes only the event asked for when it stands alone', async () => {
    // The other half of the same decision, measured as never executed (#228):
    // the tests that delete a single event all do it with an empty list, so the
    // filter ran and its predicate never did. Matched too widely - on the
    // calendar, or on the title - deleting one event clears several, and the
    // grid only tells the truth again after a refetch.
    // Measured equivalent: matching on `calendarHref` instead passes, because a
    // standalone event is the only thing in its own .ics, so the two are the
    // same comparison. Matching on `seriesUid`, or keeping instead of dropping,
    // is caught.
    const c = await loadedWithCalendar(TAGGED)
    deleteEventFn.mockResolvedValue(undefined)
    c.events.value = [
      { ...makeEvent(TAGGED.href), uid: 'a1', calendarHref: `${TAGGED.href}a.ics` },
      { ...makeEvent(TAGGED.href), uid: 'b1', calendarHref: `${TAGGED.href}b.ics` },
      { ...makeEvent(TAGGED.href), uid: 'c1', calendarHref: `${TAGGED.href}c.ics` }
    ]

    await c.deleteEvent({
      ...makeEvent(TAGGED.href),
      uid: 'b1',
      calendarHref: `${TAGGED.href}b.ics`
    })

    expect(c.events.value.map((e) => e.uid)).toEqual(['a1', 'c1'])
  })
})

// Issue #228: the two calendar writes, measured as never executed. Each one
// repairs the local list afterwards instead of reloading it, which is what the
// sidebar redraws from.

describe('adding and renaming a calendar', () => {
  it('shows the calendar the server came back with, keeping the ones it had', async () => {
    // The server owns the href, and nothing else can be written to. Built from
    // the name and colour the user typed, the new row looks right and every
    // write to it goes nowhere - there is no collection at a made-up href.
    const c = await loadedWithCalendar(TAGGED)
    createCalendarFn.mockResolvedValue({
      href: '/cal/new-one/',
      displayName: 'Trips',
      color: '#16a085',
      supportsEvents: true,
      supportsTasks: false
    })

    await c.createCalendar('Trips', '#16a085')

    expect(createCalendarFn).toHaveBeenCalledWith('Trips', '#16a085')
    expect(c.calendars.value.map((cal) => cal.href)).toEqual([TAGGED.href, '/cal/new-one/'])
    expect(c.calendars.value[1].displayName).toBe('Trips')
  })

  it('renames the calendar asked for and leaves the rest alone', async () => {
    listCalendars.mockResolvedValue([TAGGED, MUTTER])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()
    await c.loadCalendars()
    renameCalendarFn.mockResolvedValue(undefined)

    await c.renameCalendar(MUTTER.href, 'Reisen')

    expect(renameCalendarFn).toHaveBeenCalledWith(MUTTER.href, 'Reisen')
    expect(c.calendars.value.map((cal) => cal.displayName)).toEqual(['Tagged', 'Reisen'])
  })

  it('shows the trimmed name, the same one it stored', async () => {
    // The field does not trim, and the client does: shown untrimmed, the sidebar
    // and the server disagree about the name until the next load, and a rename
    // of what is on screen writes the spaces back.
    const c = await loadedWithCalendar(TAGGED)
    renameCalendarFn.mockResolvedValue(undefined)

    await c.renameCalendar(TAGGED.href, '  Arbeit  ')

    expect(c.calendars.value[0].displayName).toBe('Arbeit')
  })

  it('keeps everything else the renamed calendar had', async () => {
    // The row is rebuilt, not patched: a colour or a ctag dropped here makes the
    // calendar grey and its cached events look fresh when they are not.
    const c = await loadedWithCalendar(TAGGED)
    renameCalendarFn.mockResolvedValue(undefined)

    await c.renameCalendar(TAGGED.href, 'Arbeit')

    expect(c.calendars.value[0]).toEqual({ ...TAGGED, displayName: 'Arbeit' })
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

// Issue #228: the branches left once every function in this file runs. An etag
// is how CalDAV refuses a write that would overwrite a change this client never
// saw, and every write in here keeps one. The half that was never taken is the
// one where the server answers without an etag at all, which is what a bare 204
// is - normal, and the moment the app has to decide what to hold on to.

describe('a server that answers a write without an etag', () => {
  /** One event in the list, with an etag from the load it arrived in. */
  async function withEvent() {
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'x1',
        etag: '"from-the-load"',
        calendarHref: `${TAGGED.href}x1.ics`
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'other',
        etag: '"untouched"',
        calendarHref: `${TAGGED.href}other.ics`
      }
    ]
    return c
  }

  const edited = {
    ...makeEvent(TAGGED.href),
    uid: 'x1',
    title: 'Hinfahrt, später',
    etag: '"from-the-load"',
    calendarHref: `${TAGGED.href}x1.ics`
  }

  it('keeps the etag it already had after a plain edit', async () => {
    // Thrown away, the next edit of the same event has no If-Match to send: the
    // write either goes through blind, overwriting whatever another client did
    // in between, or comes back 412 with nothing to retry from.
    const c = await withEvent()
    updateEventFn.mockResolvedValue(undefined)

    await c.updateEvent(edited)

    expect(c.events.value.find((e) => e.uid === 'x1')!.etag).toBe('"from-the-load"')
  })

  it('keeps the etag it already had after a move to another calendar', async () => {
    const c = await withEvent()
    updateEventFn.mockResolvedValue(undefined)
    deleteEventFn.mockResolvedValue(undefined)

    // The move is recognised by comparing against the copy in the list, which
    // still has the old calendar on it.
    await c.updateEvent({ ...edited, calendarHref: `${MUTTER.href}x1.ics` })

    expect(c.events.value.find((e) => e.uid === 'x1')!.etag).toBe('"from-the-load"')
  })

  it('keeps the etag of each occurrence after a series edit', async () => {
    // One object, many rows: the etag belongs to the object, so every occurrence
    // in the list carries the same one and each row keeps its own if the server
    // sent nothing back.
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o1',
        seriesUid: 's1',
        etag: '"series-etag"',
        calendarHref: `${TAGGED.href}s.ics`
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'o2',
        seriesUid: 's1',
        etag: '"series-etag"',
        calendarHref: `${TAGGED.href}s.ics`
      }
    ]
    patchRecurringEvent.mockResolvedValue(undefined)

    await c.updateEvent({
      ...makeEvent(TAGGED.href),
      uid: 'o1',
      seriesUid: 's1',
      title: 'Standup, kürzer',
      etag: '"series-etag"',
      calendarHref: `${TAGGED.href}s.ics`
    })

    expect(c.events.value.map((e) => e.etag)).toEqual(['"series-etag"', '"series-etag"'])
  })

  it('keeps the etag it already had after creating an event', async () => {
    const c = await loadedWithCalendar(TAGGED)
    saveEventFn.mockResolvedValue(undefined)

    const made = await c.createEvent({
      title: 'Neu',
      start: new Date(2026, 2, 6, 9, 0),
      end: new Date(2026, 2, 6, 10, 0),
      allDay: false
    })

    // Nothing to keep on a brand new object, which is the point: undefined, not
    // the string "undefined" or a crash on the way to the list.
    expect(made.etag).toBeUndefined()
    expect(c.events.value.at(-1)!.etag).toBeUndefined()
  })

  it('keeps the etag it already had after editing a task', async () => {
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    c.tasks.value = [{ ...makeTask(TAGGED.href), uid: 't1', etag: '"task-etag"' }]
    updateTask.mockResolvedValue(undefined)

    await c.updateTask({ ...makeTask(TAGGED.href), uid: 't1', etag: '"task-etag"' })

    expect(c.tasks.value[0].etag).toBe('"task-etag"')
  })

  it('leaves every other row of the list alone', async () => {
    // The repair rebuilds the list, so the rows it is not meant to touch are
    // rebuilt too. Matched too widely, one edit writes the edited event over
    // its neighbours.
    const c = await withEvent()
    updateEventFn.mockResolvedValue('"new-etag"')

    await c.updateEvent(edited)

    expect(c.events.value.find((e) => e.uid === 'other')).toEqual({
      ...makeEvent(TAGGED.href),
      uid: 'other',
      etag: '"untouched"',
      calendarHref: `${TAGGED.href}other.ics`
    })
  })
})

describe('deleting a calendar that is not the one being written to', () => {
  it('leaves the active calendar where it is', async () => {
    // Moved anyway, the next event the user creates is written into whichever
    // calendar happens to be first in the list instead of the one they have
    // selected - and nothing on screen says so.
    // The selected calendar is deliberately not the first one left standing,
    // or "keep it" and "fall back to the first" are the same answer and the
    // test holds nothing.
    listCalendars.mockResolvedValue([TAGGED, MUTTER, PERSONAL])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()
    await c.loadCalendars()
    c.activeCalendarHref.value = PERSONAL.href
    deleteCalendarFn.mockResolvedValue(undefined)

    await c.deleteCalendar(TAGGED.href)

    expect(c.activeCalendarHref.value).toBe(PERSONAL.href)
    expect(c.calendars.value.map((cal) => cal.href)).toEqual([MUTTER.href, PERSONAL.href])
  })
})

describe('what a write leaves standing in the lists', () => {
  it('leaves an unrelated event where it is during a series edit', async () => {
    // The series repair rebuilds every row of the list. Matched too widely -
    // on the calendar, or on nothing at all - an edit to one series rewrites
    // the times and the title of everything else on the grid.
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o1',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 14, 8, 0),
        end: new Date(2026, 7, 14, 9, 0)
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'solo',
        title: 'Zahnarzt',
        calendarHref: `${TAGGED.href}solo.ics`,
        start: new Date(2026, 7, 15, 11, 0),
        end: new Date(2026, 7, 15, 12, 0)
      }
    ]
    patchRecurringEvent.mockResolvedValue('"etag-2"')

    await c.updateEvent({
      ...makeEvent(TAGGED.href),
      uid: 'o1',
      seriesUid: 's1',
      title: 'Standup',
      start: new Date(2026, 7, 14, 10, 0),
      end: new Date(2026, 7, 14, 11, 0),
      calendarHref: `${TAGGED.href}s.ics`
    })

    expect(c.events.value.find((e) => e.uid === 'solo')).toEqual({
      ...makeEvent(TAGGED.href),
      uid: 'solo',
      title: 'Zahnarzt',
      calendarHref: `${TAGGED.href}solo.ics`,
      start: new Date(2026, 7, 15, 11, 0),
      end: new Date(2026, 7, 15, 12, 0)
    })
  })

  it('leaves an unrelated event alone when an occurrence is deleted', async () => {
    // Deleting one occurrence clears the etag of the rest of that series,
    // because the object they all come from has changed underneath them. An
    // event from another series, or none, has no reason to lose its etag: the
    // next edit of it would then write without an If-Match.
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o2',
        seriesUid: 's1',
        etag: '"series-etag"',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 21, 8, 0)
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'solo',
        etag: '"solo-etag"',
        calendarHref: `${TAGGED.href}solo.ics`,
        start: new Date(2026, 7, 15, 11, 0)
      }
    ]
    deleteOccurrenceFn.mockResolvedValue(undefined)

    await c.deleteOccurrence({
      ...makeEvent(TAGGED.href),
      uid: 'o1',
      seriesUid: 's1',
      etag: '"series-etag"',
      calendarHref: `${TAGGED.href}s.ics`,
      start: new Date(2026, 7, 14, 8, 0)
    })

    expect(c.events.value.map((e) => [e.uid, e.etag])).toEqual([
      ['o2', undefined],
      ['solo', '"solo-etag"']
    ])
  })

  it('keeps the etag the server answered a new task with', async () => {
    // The mirror of the event case, and measured as missing: a task created and
    // then edited without this sends no If-Match, so the edit overwrites blind.
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    saveTaskFn.mockResolvedValue('"task-from-server"')

    const made = await c.createTask({
      title: 'Report',
      status: 'NEEDS-ACTION',
      percentComplete: 0
    })

    expect(made.etag).toBe('"task-from-server"')
    expect(c.tasks.value.at(-1)!.etag).toBe('"task-from-server"')
  })

  it('keeps the etag of a task the server answered about without one', async () => {
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    saveTaskFn.mockResolvedValue(undefined)

    const made = await c.createTask({
      title: 'Report',
      status: 'NEEDS-ACTION',
      percentComplete: 0
    })

    expect(made.etag).toBeUndefined()
  })

  it('leaves the other tasks alone when one is edited', async () => {
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    c.tasks.value = [
      { ...makeTask(TAGGED.href), uid: 't1', etag: '"one"' },
      { ...makeTask(TAGGED.href), uid: 't2', title: 'Invoice', etag: '"two"' }
    ]
    updateTask.mockResolvedValue('"one-new"')

    await c.updateTask({ ...makeTask(TAGGED.href), uid: 't1', title: 'Report, revised' })

    expect(c.tasks.value.map((t) => [t.uid, t.title, t.etag])).toEqual([
      ['t1', 'Report, revised', '"one-new"'],
      ['t2', 'Invoice', '"two"']
    ])
  })

  it('refuses to create a task when no calendar can hold one', async () => {
    // Every calendar is an events-only collection. Writing the task anyway puts
    // it at a href no collection answers to, and the task is lost with a success
    // on screen.
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: false })

    await expect(
      c.createTask({ title: 'Report', status: 'NEEDS-ACTION', percentComplete: 0 })
    ).rejects.toThrow('No task calendar available')
    expect(saveTaskFn).not.toHaveBeenCalled()
  })

  it('asks for no tasks at all before any calendar is known', async () => {
    const c = useCalendar()
    fetchTasks.mockClear()

    await c.loadTasks()

    expect(fetchTasks).not.toHaveBeenCalled()
  })
})

describe('a new token for the same user', () => {
  it('keeps what is on the grid and reloads it', async () => {
    // The access token is renewed while the app is open, and the watcher fires
    // on it as well as on the user. Treated as a switch, every calendar and
    // every event is thrown away and the grid blanks out for as long as the
    // reload takes - on a token refresh the user never asked for and cannot
    // see. The same user is still signed in: nothing has to be forgotten.
    listCalendars.mockResolvedValue([TAGGED])
    fetchEvents.mockResolvedValue([makeEvent(TAGGED.href)])
    const c = useCalendar()
    await flush()
    await c.loadEvents(MARCH.from, MARCH.to)
    expect(c.events.value).toHaveLength(1)

    const refs = __instances[__instances.length - 1]
    refs.accessToken.value = 'tok-2'
    await flush()

    expect(c.calendars.value.map((cal) => cal.href)).toEqual([TAGGED.href])
    expect(c.events.value).toHaveLength(1)
    expect(c.activeCalendarHref.value).toBe(TAGGED.href)
  })
})

describe('an answer that arrives after the user changed', () => {
  // The app is an extension inside OpenCloud, so a user switch happens without a
  // page load. A request already in flight belongs to whoever started it, and
  // its answer must never be written into the state of whoever is signed in now:
  // that is somebody else's calendar list, drawn in this user's sidebar.

  it('drops a calendar list that was asked for by the user who left', async () => {
    const stale = deferred<Calendar[]>()
    listCalendars.mockReturnValueOnce(stale.promise)
    listCalendars.mockResolvedValue([PERSONAL])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    stale.resolve([MUTTER])
    await flush()

    expect(c.calendars.value.map((cal) => cal.href)).toEqual([PERSONAL.href])
  })

  it('keeps quiet about a failure the user who left ran into', async () => {
    // An error message belongs to the request that produced it. Shown after the
    // switch, the new user is told their calendars failed to load while they are
    // looking at calendars that loaded perfectly well.
    const stale = deferred<Calendar[]>()
    listCalendars.mockReturnValueOnce(stale.promise)
    listCalendars.mockResolvedValue([PERSONAL])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    // Deliberately not a 401: that one has a retry path of its own, with its own
    // guard, asserted below.
    stale.reject(new Error('503 Service Unavailable'))
    await flush()

    expect(c.error.value).toBeNull()
  })

  it('drops the retry of a 401 that was answered after the switch', async () => {
    // A 401 means the app token was revoked on the server, so the load asks for
    // a new one and retries once. The retry belongs to the user who started it
    // just as much as the first attempt did, and it finishes later still.
    const retry = deferred<Calendar[]>()
    listCalendars.mockRejectedValueOnce(new Error('401 Unauthorized'))
    listCalendars.mockReturnValueOnce(retry.promise)
    listCalendars.mockResolvedValue([PERSONAL])
    fetchEvents.mockResolvedValue([])
    const c = useCalendar()
    await flush()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    retry.resolve([MUTTER])
    await flush()

    expect(c.calendars.value.map((cal) => cal.href)).toEqual([PERSONAL.href])
  })

  it('drops a task list that was asked for by the user who left', async () => {
    const stale = deferred<CalendarTask[]>()
    listCalendars.mockResolvedValue([{ ...TAGGED, supportsTasks: true }])
    fetchEvents.mockResolvedValue([])
    fetchTasks.mockReturnValueOnce(stale.promise)
    fetchTasks.mockResolvedValue([{ ...makeTask(TAGGED.href), uid: 'mine' }])
    const c = useCalendar()
    await flush()
    const inFlight = c.loadTasks()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    stale.resolve([{ ...makeTask(TAGGED.href), uid: 'theirs' }])
    await inFlight
    await flush()

    expect(c.tasks.value.map((t) => t.uid)).not.toContain('theirs')
  })

  it('keeps quiet about a task failure the user who left ran into', async () => {
    const stale = deferred<CalendarTask[]>()
    listCalendars.mockResolvedValue([{ ...TAGGED, supportsTasks: true }])
    fetchEvents.mockResolvedValue([])
    fetchTasks.mockReturnValueOnce(stale.promise)
    fetchTasks.mockResolvedValue([])
    const c = useCalendar()
    await flush()
    const inFlight = c.loadTasks()

    const refs = __instances[__instances.length - 1]
    refs.userId.value = 'u2'
    await flush()
    stale.reject(new Error('503 Service Unavailable'))
    await inFlight
    await flush()

    expect(c.error.value).toBeNull()
  })
})

describe('a rejection that is not an Error', () => {
  // Everything this app throws is an Error, but a library underneath it, or a
  // `throw` of a bare string, is not: shown as it is, the user gets
  // "[object Object]" where the reason should be, and the app cannot tell a
  // failed load from an empty one.
  it.each([
    { load: 'loadCalendars' as const, from: listCalendars },
    { load: 'loadTasks' as const, from: fetchTasks }
  ])('reports the string a rejected $load came back with', async ({ load, from }) => {
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    from.mockReset()
    from.mockRejectedValue('Service Unavailable')

    await c[load]()

    expect(c.error.value).toBe('Service Unavailable')
  })

  it('reports the message of a load that failed with an Error', async () => {
    // The ordinary case, and the one the branch above is measured against: a
    // 503 from the proxy arrives as an Error and the message is what it says.
    const c = await loadedWithCalendar(TAGGED)
    fetchEvents.mockReset()
    fetchEvents.mockRejectedValue(new Error('503 Service Unavailable'))

    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.error.value).toBe('503 Service Unavailable')
  })

  it('reports the message of a task load that failed with an Error', async () => {
    const c = await loadedWithCalendar({ ...TAGGED, supportsTasks: true })
    fetchTasks.mockReset()
    fetchTasks.mockRejectedValue(new Error('500 Internal Server Error'))

    await c.loadTasks()

    expect(c.error.value).toBe('500 Internal Server Error')
  })

  it('reports the string a rejected loadEvents came back with', async () => {
    const c = await loadedWithCalendar(TAGGED)
    fetchEvents.mockReset()
    fetchEvents.mockRejectedValue('Gateway Timeout')

    await c.loadEvents(MARCH.from, MARCH.to)

    expect(c.error.value).toBe('Gateway Timeout')
  })

  it('names the object an import could not write', async () => {
    const c = useCalendar()
    putCalendarObject.mockRejectedValueOnce('disk full')

    const res = await c.importIcs('/cal/personal/', file('a'))

    expect(res.failed).toEqual([{ uid: 'a', reason: 'disk full' }])
  })
})

describe('editing an occurrence the list does not hold', () => {
  it('changes the fields of the series and moves nothing', async () => {
    // How far the series moved is measured against the copy of the occurrence in
    // the list, found by uid - and the dialog can be opened on an occurrence
    // that is not in it: from a search result, or after a reload narrowed the
    // range. With nothing to measure against the offset has to be zero, or every
    // occurrence of the series slides by whatever the arithmetic produced out of
    // a date that was never there.
    const c = await loadedWithCalendar(TAGGED)
    c.events.value = [
      {
        ...makeEvent(TAGGED.href),
        uid: 'o1',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 14, 8, 0),
        end: new Date(2026, 7, 14, 9, 0)
      },
      {
        ...makeEvent(TAGGED.href),
        uid: 'o2',
        seriesUid: 's1',
        calendarHref: `${TAGGED.href}s.ics`,
        start: new Date(2026, 7, 21, 8, 0),
        end: new Date(2026, 7, 21, 9, 0)
      }
    ]
    patchRecurringEvent.mockResolvedValue('"etag-2"')

    await c.updateEvent({
      ...makeEvent(TAGGED.href),
      uid: 'o3',
      seriesUid: 's1',
      title: 'Standup',
      location: 'Room 3',
      start: new Date(2026, 7, 28, 10, 0),
      end: new Date(2026, 7, 28, 11, 0),
      calendarHref: `${TAGGED.href}s.ics`
    })

    // Nothing moved, and the new fields reached both rows.
    expect(c.events.value.map((e) => e.start.getTime())).toEqual([
      new Date(2026, 7, 14, 8, 0).getTime(),
      new Date(2026, 7, 21, 8, 0).getTime()
    ])
    expect(c.events.value.map((e) => e.location)).toEqual(['Room 3', 'Room 3'])
    // And the server was told there is no previous start to measure from.
    expect(patchRecurringEvent.mock.calls[0][3]).toBeUndefined()
  })
})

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

  it('does not read a 412 out of the middle of another number', async () => {
    // Matched loosely, any message with 412 inside a longer number is filed as
    // a duplicate the user cannot find, and the reason they could have acted on
    // never reaches them. Measured with a shape a server really sends.
    const c = useCalendar()
    putCalendarObject.mockRejectedValue(new Error('Request body too large (4120 bytes)'))
    const res = await c.importIcs('/cal/personal/', file('a'))
    expect(res.failed).toEqual([{ uid: 'a', reason: 'Request body too large (4120 bytes)' }])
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
