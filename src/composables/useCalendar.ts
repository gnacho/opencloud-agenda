import { ref, watch } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import {
  CalDavClient,
  newEventHref,
  newExpansionBudget,
  paddedRange,
  type Calendar,
  type CalendarEvent,
  type CalendarTask,
  type SeriesFields
} from '@/services/caldav'
import { useAuth } from './useAuth'
import { splitCalendarObjects, joinCalendarObjects, type SplitResult } from '@/services/icsTransfer'

export function useCalendar() {
  const { userId, userPathId, serverUrl, accessToken, getAppToken, clearAppToken } = useAuth()

  const loading = ref(false)
  const error = ref<string | null>(null)
  // Some occurrences that belong in the drawn range were dropped by a guard, so
  // a day shown empty is not necessarily empty. Nothing used to say so (#118).
  const eventsTruncated = ref(false)
  // How many objects of the collection could not be read at all. Counted apart
  // from the guard above because nothing was too big to expand here: the parse
  // threw on the object itself, and the two cannot share one sentence without
  // one of them lying (#112).
  const eventsUnreadable = ref(0)
  const calendars = ref<Calendar[]>([])
  const events = ref<CalendarEvent[]>([])
  const tasks = ref<CalendarTask[]>([])
  const tasksLoading = ref(false)
  const activeCalendarHref = ref<string | null>(null)
  const activeTaskCalendarHref = ref<string | null>(null)
  const hiddenCalendars = ref<Set<string>>(new Set())

  function toggleCalendar(href: string) {
    const next = new Set(hiddenCalendars.value)
    if (next.has(href)) next.delete(href)
    else next.add(href)
    hiddenCalendars.value = next
  }

  let client: CalDavClient | null = null
  let lastLoadedUserId = ''
  let lastLoadedPathId = ''

  // Incremented on every logout or user-switch. Each load captures the value
  // at start and bails silently before ANY state write if it has changed by
  // the time a response arrives - same pattern as useSubscriptions, so a slow
  // reply from the previous user can never leak into the current session.
  let session = 0
  // Monotonic ids per load kind. Two loads started in the same millisecond tie
  // with a Date.now() epoch (the old guard), so a clock is not used: a higher
  // id always wins, regardless of timing.
  let calendarsLoadId = 0
  let eventsLoadId = 0
  let tasksLoadId = 0
  // In-flight CalDAV loads are aborted when a newer load supersedes them or on
  // user switch, so stale responses cannot even reach the parsing stage.
  let calendarsAborter: AbortController | null = null
  let eventsAborter: AbortController | null = null
  let tasksAborter: AbortController | null = null

  // current view range (set by CalendarView whenever the FC view changes)
  // The range the grid last asked for, so a series edit can re-read exactly
  // that one. Null until the first load: before the grid has said which dates it
  // is showing there is nothing to reload, and reloading "now to now" instead
  // replaced the month on screen with the events around today (#229).
  const viewStart = ref<Date | null>(null)
  const viewEnd = ref<Date | null>(null)

  // Per-calendar cache of what the last REPORT returned, keyed by href and
  // validated against the collection ctag: while the ctag is unchanged nothing
  // in the collection has changed, so a window already covered by a previous
  // fetch needs no round trip. Local writes invalidate their calendar through
  // invalidateEvents(), because the server ctag the app holds is the one read
  // by the last listCalendars() and does not know about the write yet.
  interface EventCacheEntry {
    ctag: string
    from: number
    to: number
    events: CalendarEvent[]
    // Carried with the events, or the notice would vanish the moment the user
    // navigated back to a month that is answered from cache (#118).
    truncated: boolean
    // Same reason, for the events the parse could not read at all (#112). A
    // malformed object stays malformed until the calendar's ctag changes, so a
    // cached answer that dropped it has to keep saying so.
    unreadable: number
  }
  const eventCache = new Map<string, EventCacheEntry>()

  /** Drop cached events for one calendar, or for all of them. */
  function invalidateEvents(href?: string) {
    if (href === undefined) {
      eventCache.clear()
      return
    }
    // Event hrefs live inside their calendar collection, so a write reports the
    // event href and the cache is keyed by the collection.
    for (const key of eventCache.keys()) {
      // The first half is redundant and kept for readability, measured (#182):
      // every string starts with itself, so `startsWith` already covers the
      // exact match. Dropping `startsWith` is caught; dropping `===` cannot be.
      if (href === key || href.startsWith(key)) eventCache.delete(key)
    }
  }

  /**
   * The client to use for a write, dropping the cached events of the calendar
   * it touches. Every mutation goes through this instead of getClient() so a
   * new write path cannot silently keep serving stale cached events: the ctag
   * the app holds was read before the write and still looks unchanged.
   */
  async function getMutatingClient(href?: string): Promise<CalDavClient> {
    invalidateEvents(href)
    return await getClient()
  }

  async function getClient(): Promise<CalDavClient> {
    // The user check is a second line of defence, deliberately kept: the watcher
    // below nulls `client` as part of clearing the previous user's state, and it
    // gets there first on every path measured in #140 - which is why inverting
    // this comparison fails tests while deleting it passes them. It stays
    // because what it guards against is handing one user's token to another,
    // and because it stops being redundant the moment anything reaches this
    // function without going through that watcher.
    if (client && lastLoadedUserId === userId.value) return client

    // Only clear token if the user actually changed (not on initial load)
    if (lastLoadedUserId && lastLoadedUserId !== userId.value) {
      clearAppToken(lastLoadedPathId)
    }
    const token = await getAppToken()
    client = new CalDavClient(serverUrl.value, userPathId.value, userId.value, token)
    lastLoadedUserId = userId.value
    lastLoadedPathId = userPathId.value
    return client
  }

  // Force a fresh token + client (called when the server returns 401,
  // e.g. after the user manually deleted the token in OpenCloud settings).
  async function refreshClient(): Promise<CalDavClient> {
    clearAppToken()
    client = null
    lastLoadedUserId = ''
    return await getClient()
  }

  function is401(e: unknown): boolean {
    return e instanceof Error && e.message.includes('401')
  }

  async function loadCalendars() {
    const mySession = session
    const id = ++calendarsLoadId
    calendarsAborter?.abort()
    calendarsAborter = new AbortController()
    const signal = calendarsAborter.signal
    loading.value = true
    error.value = null
    try {
      let c = await getClient()
      try {
        const list = await c.listCalendars(signal)
        if (mySession !== session || id !== calendarsLoadId) return
        calendars.value = list
      } catch (e: unknown) {
        if (!is401(e)) throw e
        // Superseded while the 401 arrived: do NOT refreshClient() - it would
        // revoke the app token an in-flight newer load is already using.
        if (mySession !== session || id !== calendarsLoadId) return
        // Token was deleted on the server - get a fresh one and retry once.
        c = await refreshClient()
        const list = await c.listCalendars(signal)
        if (mySession !== session || id !== calendarsLoadId) return
        calendars.value = list
      }
      if (calendars.value.length) {
        // Default each view to the first collection that actually serves it.
        if (!activeCalendarHref.value) {
          activeCalendarHref.value =
            calendars.value.find((cal) => cal.supportsEvents !== false)?.href ?? null
        }
        if (!activeTaskCalendarHref.value) {
          activeTaskCalendarHref.value =
            calendars.value.find((cal) => cal.supportsTasks === true)?.href ?? null
        }
      }
    } catch (e: unknown) {
      if (mySession !== session || id !== calendarsLoadId) return
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      // A discarded load must not clear the flag of the load that is current.
      if (mySession === session && id === calendarsLoadId) loading.value = false
    }
  }

  async function loadEvents(from: Date, to: Date) {
    if (!calendars.value.length) return
    viewStart.value = from
    viewEnd.value = to
    const mySession = session
    const id = ++eventsLoadId
    eventsAborter?.abort()
    eventsAborter = new AbortController()
    const signal = eventsAborter.signal
    loading.value = true
    error.value = null
    try {
      const c = await getClient()
      const { from: wantFrom, to: wantTo, focus } = paddedRange(from, to)
      const all: CalendarEvent[] = []
      let truncated = false
      let unreadable = 0
      for (const cal of calendars.value) {
        // A task list (VTODO-only) has no VEVENT to return: skip it instead of
        // sending a REPORT that can only come back empty.
        if (cal.supportsEvents === false) continue
        // The calendar colour is deliberately NOT copied onto the event here.
        // CalendarEvent.color is persisted as a COLOR property by buildIcs, so
        // baking it in wrote the calendar's colour into the stored .ics file -
        // after which the event kept that colour even when moved to a calendar
        // of a different colour. The view derives the colour from calendarHref.
        // Coverage is measured against the VISIBLE range, not the padded one:
        // padding exists so a neighbouring month is already in hand, and
        // requiring the padded window to be covered would defeat that.
        const cached = eventCache.get(cal.href)
        // `cal.ctag !== undefined` here and the same check around eventCache.set
        // below are a redundant PAIR, measured (#189): entries are only written
        // for a calendar that has a ctag, so `cached.ctag` is always a defined
        // string and the equality below is already false without one. Each half
        // survives alone; breaking both at once is caught, by the test named
        // "never caches a calendar that reports no ctag".
        const usable =
          cached !== undefined &&
          cal.ctag !== undefined &&
          cached.ctag === cal.ctag &&
          cached.from <= from.getTime() &&
          cached.to >= to.getTime()
        if (usable) {
          all.push(...cached.events)
          truncated = truncated || cached.truncated
          unreadable += cached.unreadable
          continue
        }
        // One budget per calendar, as before - sharing it between calendars
        // would let a noisy one starve the others. Reading it afterwards is
        // what turns a silent guard into something the view can show.
        const budget = newExpansionBudget()
        // The padded range is what gets fetched and cached; `focus` is the part
        // of it on screen, which is where the per-series cap has to be spent or
        // a dense series leaves those days empty (#122).
        const evs = await c.fetchEvents(cal.href, wantFrom, wantTo, signal, budget, focus)
        truncated = truncated || budget.truncated
        unreadable += budget.unreadable
        if (cal.ctag !== undefined) {
          eventCache.set(cal.href, {
            ctag: cal.ctag,
            from: wantFrom.getTime(),
            to: wantTo.getTime(),
            events: evs,
            truncated: budget.truncated,
            unreadable: budget.unreadable
          })
        }
        all.push(...evs)
      }
      // Discard if a newer load superseded this one or the user switched.
      if (mySession !== session || id !== eventsLoadId) return
      events.value = all
      eventsTruncated.value = truncated
      eventsUnreadable.value = unreadable
    } catch (e: unknown) {
      // Aborted or superseded loads stay silent: their result is obsolete, not
      // an error the user should see.
      if (mySession !== session || id !== eventsLoadId) return
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mySession === session && id === eventsLoadId) loading.value = false
    }
  }

  async function loadTasks() {
    if (!calendars.value.length) return
    const mySession = session
    const id = ++tasksLoadId
    tasksAborter?.abort()
    tasksAborter = new AbortController()
    const signal = tasksAborter.signal
    tasksLoading.value = true
    error.value = null
    try {
      const c = await getClient()
      const all: CalendarTask[] = []
      for (const cal of calendars.value) {
        // Only collections that announce VTODO are queried; a plain events
        // calendar has no tasks to return.
        if (cal.supportsTasks !== true) continue
        const list = await c.fetchTasks(cal.href, signal)
        all.push(...list)
      }
      if (mySession !== session || id !== tasksLoadId) return
      tasks.value = all
    } catch (e: unknown) {
      if (mySession !== session || id !== tasksLoadId) return
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mySession === session && id === tasksLoadId) tasksLoading.value = false
    }
  }

  async function saveEvent(event: CalendarEvent): Promise<CalendarEvent> {
    const c = await getMutatingClient(event.calendarHref)
    // No fallback to the event's own etag: the only caller is createEvent, whose
    // argument is typed without one, so there is never an etag to fall back to.
    return { ...event, etag: await c.saveEvent(event) }
  }

  async function createEvent(
    partial: Omit<CalendarEvent, 'uid' | 'calendarHref' | 'etag'>,
    calendarHref?: string
  ): Promise<CalendarEvent> {
    const c = await getClient()
    const uid = uuidv4()
    const href = calendarHref ?? activeCalendarHref.value ?? calendars.value[0]?.href
    if (!href) throw new Error('No calendar available')
    const eventHref = c.newEventHref(href, uid)
    const event: CalendarEvent = { ...partial, uid, calendarHref: eventHref }
    const saved = await saveEvent(event)
    // optimistic update
    events.value = [...events.value, saved]
    return saved
  }

  async function updateEvent(event: CalendarEvent): Promise<void> {
    const original = events.value.find((e) => e.uid === event.uid)

    if (original && original.calendarHref !== event.calendarHref) {
      // Calendar changed - move: read the old object, write the merged body to
      // the new location, then DELETE the old one.
      const c = await getMutatingClient(event.calendarHref)
      invalidateEvents(original.calendarHref)
      const newEtag = await c.updateEvent(original.calendarHref, event)
      await c.deleteEvent({ ...original })
      events.value = events.value.map((e) =>
        e.uid === event.uid ? { ...event, etag: newEtag ?? event.etag } : e
      )
    } else if (event.seriesUid) {
      // Recurring event occurrence - patch the master ICS, preserving properties we don't touch.
      const c = await getMutatingClient(event.calendarHref)
      // The occurrence as loaded tells patchRecurringEvent how far it moved,
      // so the whole series moves by that much (not to the occurrence's date).
      const newEtag = await c.patchRecurringEvent(
        event.calendarHref,
        event.seriesUid,
        {
          title: event.title,
          description: event.description,
          location: event.location,
          start: event.start,
          end: event.end,
          allDay: event.allDay,
          rrule: event.rrule
        },
        original?.start
      )
      // Apply time deltas so drag/resize is reflected immediately without a reload.
      const startDelta = original ? event.start.getTime() - original.start.getTime() : 0
      const endDelta = original ? event.end.getTime() - original.end.getTime() : 0
      events.value = events.value.map((e) =>
        e.seriesUid === event.seriesUid
          ? {
              ...e,
              title: event.title,
              description: event.description,
              location: event.location,
              allDay: event.allDay,
              rrule: event.rrule,
              start: new Date(e.start.getTime() + startDelta),
              end: new Date(e.end.getTime() + endDelta),
              etag: newEtag ?? e.etag
            }
          : e
      )
    } else {
      // Plain edit - GET + merge + PUT so alarms, attendees and any other
      // property set by another client are not dropped by the rewrite.
      const c = await getMutatingClient(event.calendarHref)
      const newEtag = await c.updateEvent(event.calendarHref, event)
      const saved = { ...event, etag: newEtag ?? event.etag }
      events.value = events.value.map((e) => (e.uid === event.uid ? saved : e))
    }
  }

  async function createCalendar(name: string, color: string): Promise<void> {
    const c = await getClient()
    const cal = await c.createCalendar(name, color)
    calendars.value = [...calendars.value, cal]
  }

  async function renameCalendar(href: string, newName: string): Promise<void> {
    const c = await getClient()
    await c.renameCalendar(href, newName)
    calendars.value = calendars.value.map((cal) =>
      cal.href === href ? { ...cal, displayName: newName.trim() } : cal
    )
  }

  /**
   * Search every visible calendar at once.
   *
   * Hidden calendars are left out: a result the user cannot see in the grid,
   * from a calendar they have unticked, is a result they have to work out the
   * origin of. A failing calendar does not take the search down with it; its
   * name is reported so the result list can say what is missing rather than
   * quietly showing less.
   */
  async function searchEvents(
    query: string,
    signal?: AbortSignal,
    // The dates the user is looking at. A search has no range of its own, so
    // without this the per-series cap was spent two years in the past and a
    // daily series could not be found anywhere near today (#127).
    focus?: { from: Date; to: Date }
  ): Promise<{ events: CalendarEvent[]; failed: string[]; truncated: boolean }> {
    const trimmed = query.trim()
    if (!trimmed) return { events: [], failed: [], truncated: false }
    const client = await getClient()
    const targets = calendars.value.filter((cal) => !hiddenCalendars.value.has(cal.href))

    // One budget for the whole search, as the grid does: the caps exist to keep
    // one calendar from starving the others, which only works if they share.
    const budget = newExpansionBudget()
    const results = await Promise.allSettled(
      targets.map((cal) => client.searchEvents(cal.href, trimmed, signal, budget, focus))
    )
    const events: CalendarEvent[] = []
    const failed: string[] = []
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') events.push(...r.value)
      else failed.push(targets[i].displayName)
    })
    events.sort((a, b) => a.start.getTime() - b.start.getTime())
    return { events, failed, truncated: budget.truncated }
  }

  /**
   * Import an iCalendar file into a calendar, one object per UID.
   *
   * A failure is reported per event rather than aborting the batch: a file of
   * three hundred events where two already exist should import the other
   * 298 and say which two it skipped.
   */
  async function importIcs(
    calendarHref: string,
    fileText: string
  ): Promise<{
    imported: number
    failed: Array<{ uid: string; reason: string }>
    skipped: SplitResult['skipped']
  }> {
    const { objects, skipped } = splitCalendarObjects(fileText)
    const c = await getClient()
    const failed: Array<{ uid: string; reason: string }> = []
    let imported = 0
    for (const obj of objects) {
      try {
        await c.putCalendarObject(calendarHref, obj.uid, obj.ics)
        imported++
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e)
        // 412 is the If-None-Match guard: the UID is already in the collection.
        failed.push({ uid: obj.uid, reason: /\b412\b/.test(message) ? 'already exists' : message })
      }
    }
    return { imported, failed, skipped }
  }

  /** The whole calendar as one iCalendar file, taken from what the server stores. */
  async function exportIcs(calendarHref: string): Promise<string> {
    const c = await getClient()
    return joinCalendarObjects(await c.fetchCalendarObjects(calendarHref))
  }

  async function setCalendarColor(href: string, color: string): Promise<void> {
    const c = await getClient()
    await c.setCalendarColor(href, color)
    calendars.value = calendars.value.map((cal) => (cal.href === href ? { ...cal, color } : cal))
  }

  /**
   * Delete a calendar and drop everything the app held about it.
   *
   * The events of a deleted collection cannot stay in `events`, and its cache
   * entry and hidden flag would otherwise outlive it and be inherited by a new
   * calendar that happened to reuse the href.
   */
  async function deleteCalendar(href: string): Promise<void> {
    const c = await getClient()
    await c.deleteCalendar(href)
    calendars.value = calendars.value.filter((cal) => cal.href !== href)
    events.value = events.value.filter((e) => !e.calendarHref.startsWith(href))
    if (activeCalendarHref.value === href)
      activeCalendarHref.value = calendars.value[0]?.href ?? null
    if (hiddenCalendars.value.has(href)) {
      const next = new Set(hiddenCalendars.value)
      next.delete(href)
      hiddenCalendars.value = next
    }
  }

  async function deleteEvent(event: CalendarEvent): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.deleteEvent(event)
    if (event.seriesUid) {
      // Deletes the master ICS - remove all occurrences of this series
      events.value = events.value.filter((e) => e.seriesUid !== event.seriesUid)
    } else {
      events.value = events.value.filter((e) => e.uid !== event.uid)
    }
  }

  async function deleteOccurrence(event: CalendarEvent): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.deleteOccurrence(event.calendarHref, event)
    // Remove this occurrence; clear ETags on remaining series occurrences
    // because the master ICS was modified (EXDATE added) and the ETag changed.
    // Without this, a subsequent "Delete series" would send a stale If-Match → 412.
    events.value = events.value
      .filter((e) => e.uid !== event.uid)
      .map((e) => (e.seriesUid === event.seriesUid ? { ...e, etag: undefined } : e))
  }

  async function deleteSeriesFrom(event: CalendarEvent): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.deleteSeriesFrom(event.calendarHref, event)
    // Everything from this occurrence on is gone (the series ends before it, or
    // the object was deleted when it was the first instance). The occurrences
    // that stay keep their ETag cleared: the master ICS changed under them.
    const cutoff = (event.recurrenceId ?? event.start).getTime()
    events.value = events.value
      .filter(
        (e) => e.seriesUid !== event.seriesUid || (e.recurrenceId ?? e.start).getTime() < cutoff
      )
      .map((e) => (e.seriesUid === event.seriesUid ? { ...e, etag: undefined } : e))
  }

  async function saveTask(task: CalendarTask): Promise<CalendarTask> {
    const c = await getClient()
    // Same as saveEvent: createTask is the only caller and it has no etag yet.
    return { ...task, etag: await c.saveTask(task) }
  }

  async function createTask(
    partial: Omit<CalendarTask, 'uid' | 'calendarHref' | 'etag'>,
    calendarHref?: string
  ): Promise<CalendarTask> {
    const uid = uuidv4()
    const href =
      calendarHref ??
      activeTaskCalendarHref.value ??
      calendars.value.find((cal) => cal.supportsTasks === true)?.href
    if (!href) throw new Error('No task calendar available')
    const task: CalendarTask = { ...partial, uid, calendarHref: newEventHref(href, uid) }
    const saved = await saveTask(task)
    tasks.value = [...tasks.value, saved]
    return saved
  }

  async function updateTask(task: CalendarTask): Promise<void> {
    const c = await getClient()
    const newEtag = await c.updateTask(task)
    tasks.value = tasks.value.map((t) =>
      t.uid === task.uid ? { ...task, etag: newEtag ?? task.etag } : t
    )
  }

  async function toggleTaskCompletion(task: CalendarTask): Promise<void> {
    // Completion is a model-level flip: the ICS consistency (STATUS:COMPLETED +
    // COMPLETED + PERCENT-COMPLETE:100) is enforced in mergeTaskIcs/buildTaskIcs.
    const complete = task.status !== 'COMPLETED'
    const updated: CalendarTask = {
      ...task,
      status: complete ? 'COMPLETED' : 'NEEDS-ACTION',
      percentComplete: complete ? 100 : 0,
      completedAt: complete ? new Date() : undefined
    }
    await updateTask(updated)
  }

  async function deleteTask(task: CalendarTask): Promise<void> {
    const c = await getClient()
    await c.deleteTask(task)
    tasks.value = tasks.value.filter((t) => t.uid !== task.uid)
  }

  // The fields this app owns on an event, in the shape the series helpers take.
  function seriesFields(event: CalendarEvent): SeriesFields {
    return {
      title: event.title,
      description: event.description,
      location: event.location,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      rrule: event.rrule
    }
  }

  // A series edit can create or remove objects, so the range is reloaded
  // instead of patched in place.
  async function reloadRange(): Promise<void> {
    if (viewStart.value && viewEnd.value) {
      await loadEvents(viewStart.value, viewEnd.value)
    }
  }

  async function updateInstance(event: CalendarEvent): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.updateInstance(event.calendarHref, event, seriesFields(event))
    await reloadRange()
  }

  // Move or resize the whole series, measured from the event as it was before
  // the change: the caller has it, so this does not depend on finding it again
  // in the list by id (a stale or renamed id would silently move the series to
  // the wrong place).
  async function moveSeries(event: CalendarEvent, originalStart: Date): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.patchRecurringEvent(
      event.calendarHref,
      event.seriesUid ?? event.uid,
      seriesFields(event),
      originalStart
    )
    await reloadRange()
  }

  async function updateSeriesFrom(event: CalendarEvent): Promise<void> {
    const c = await getMutatingClient(event.calendarHref)
    await c.updateSeriesFrom(event.calendarHref, event, seriesFields(event), uuidv4())
    await reloadRange()
  }

  // Load on mount and re-load when user or token changes.
  // immediate:true replaces the onMounted call in CalendarView so there is
  // exactly one initialisation path and no concurrent getAppToken() calls.
  watch(
    [userId, accessToken],
    async ([newUser], [oldUser]) => {
      if (newUser !== oldUser) {
        // Invalidate every in-flight load of the previous user before clearing:
        // their responses must never reach calendars.value / events.value.
        session++
        calendarsAborter?.abort()
        eventsAborter?.abort()
        tasksAborter?.abort()
        client = null
        calendars.value = []
        events.value = []
        tasks.value = []
        activeCalendarHref.value = null
        activeTaskCalendarHref.value = null
      }
      if (newUser) {
        await loadCalendars()
      }
    },
    { immediate: true }
  )

  return {
    loading,
    error,
    eventsTruncated,
    eventsUnreadable,
    calendars,
    events,
    tasks,
    tasksLoading,
    activeCalendarHref,
    activeTaskCalendarHref,
    hiddenCalendars,
    toggleCalendar,
    viewStart,
    viewEnd,
    loadCalendars,
    loadEvents,
    invalidateEvents,
    loadTasks,
    createCalendar,
    createEvent,
    updateEvent,
    updateInstance,
    updateSeriesFrom,
    moveSeries,
    deleteEvent,
    deleteOccurrence,
    deleteSeriesFrom,
    renameCalendar,
    searchEvents,
    setCalendarColor,
    deleteCalendar,
    importIcs,
    exportIcs,
    createTask,
    updateTask,
    toggleTaskCompletion,
    deleteTask
  }
}
