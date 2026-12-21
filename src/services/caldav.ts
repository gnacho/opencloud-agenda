// This file is the CalDAV client, and the single entry point the rest of the
// app imports from. The ICS work it used to carry now lives in the modules
// below, re-exported by name rather than with `export *` so that this list is
// the public surface of the service and adding to it has to be deliberate:
// nothing a module exports for its neighbours leaks out of here by accident.

export type {
  Attendee,
  Calendar,
  CalendarEvent,
  CalendarTask,
  CalendarUser,
  TaskStatus
} from './calendarTypes'
export { escapeIcs, escapeXml, safeColor, safeRrule } from './icsEscape'
export { displayEmail, normalizeEmail } from './attendees'
export { paddedRange, utcStamp } from './vevent'
export { buildIcs } from './eventIcs'
export { mergeIcs } from './mergeIcs'
export { newExpansionBudget, defaultExpansionWindow, parseEvents } from './parseEvents'
export type { ExpansionBudget, ExpansionWindow } from './parseEvents'
export { buildTaskIcs, mergeTaskIcs, parseTasks } from './taskIcs'
export {
  excludeOccurrenceIcs,
  overrideInstanceIcs,
  patchSeriesIcs,
  splitSeriesIcs,
  truncateSeriesIcs
} from './series'
export type { SeriesFields, SplitSeries } from './series'
export { collectionOf, newEventHref, resolveHref } from './davHref'

import type { Calendar, CalendarEvent, CalendarTask } from './calendarTypes'
import { collectionOf, newEventHref, resolveHref } from './davHref'
import { getTagText, parseXml, xmlText } from './davXml'
import { buildIcs } from './eventIcs'
import { escapeXml, safeColor } from './icsEscape'
import { mergeIcs } from './mergeIcs'
import {
  defaultExpansionWindow,
  newExpansionBudget,
  parseEvents,
  type ExpansionBudget,
  type ExpansionWindow
} from './parseEvents'
import {
  excludeOccurrenceIcs,
  overrideInstanceIcs,
  patchSeriesIcs,
  splitSeriesIcs,
  truncateSeriesIcs
} from './series'
import type { SeriesFields, SplitSeries } from './series'
import { buildTaskIcs, mergeTaskIcs, parseTasks } from './taskIcs'
import { utcStamp } from './vevent'

/**
 * The properties a search looks in. DESCRIPTION is included because a meeting
 * link or an agenda lives there, which is exactly what people look for.
 */
const SEARCHED_PROPERTIES = ['SUMMARY', 'LOCATION', 'DESCRIPTION'] as const
// A PROPFIND response for a calendar carries the component types the collection
// accepts (VEVENT, VTODO, VJOURNAL, ...). Reading it lets a task list be queried
// only for VTODO and skipped by the event view, and vice versa.
//
// When the property is absent, both are true. That is not a guess: RFC 4791
// 5.2.3 says "In the absence of this property, the server MUST accept all
// component types, and the client can assume that all component types are
// accepted." Defaulting tasks to false instead would hide the task view on
// every server that simply does not advertise the property, even though it
// would have accepted the VTODO.
function supportedComponents(block: string): { events: boolean; tasks: boolean } {
  const names = [...block.matchAll(/<[^>]*:?comp[^>]*\bname\s*=\s*["']([^"']+)["']/gi)].map((m) =>
    m[1].toUpperCase()
  )
  if (names.length === 0) return { events: true, tasks: true }
  return { events: names.includes('VEVENT'), tasks: names.includes('VTODO') }
}

export class CalDavClient {
  private baseUrl: string
  private origin: string
  private authHeader: string

  constructor(serverUrl: string, pathId: string, authUsername: string, appToken: string) {
    this.baseUrl = `${serverUrl.replace(/\/$/, '')}/caldav/${encodeURIComponent(pathId)}/`
    this.origin = new URL(this.baseUrl).origin
    this.authHeader = `Basic ${btoa(`${authUsername}:${appToken}`)}`
  }

  private async request(
    method: string,
    url: string,
    body?: string,
    extraHeaders: Record<string, string> = {},
    signal?: AbortSignal
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      ...extraHeaders
    }
    if (body && !headers['Content-Type']) headers['Content-Type'] = 'text/calendar; charset=utf-8'

    // Last line of defence: the app token never leaves the OpenCloud origin.
    if (new URL(url, this.baseUrl).origin !== this.origin) {
      throw new Error(`CalDAV ${method} refused: ${url} is outside ${this.origin}`)
    }

    const res = await fetch(url, { method, headers, body, signal })
    // 207 is inside 200-299, so `res.ok` is already true for it and this term
    // cannot be reached through its right-hand side (measured in #139:
    // `new Response('x', { status: 207 }).ok === true`). Kept as documentation
    // of what a multistatus is, not as a branch anything can exercise.
    if (!res.ok && res.status !== 207) {
      throw new Error(`CalDAV ${method} ${url} → ${res.status} ${res.statusText}`)
    }
    return res
  }

  // PROPFIND: discover calendars
  async listCalendars(signal?: AbortSignal): Promise<Calendar[]> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:oc="http://owncloud.org/ns">
  <prop>
    <resourcetype/>
    <displayname/>
    <cs:getctag/>
    <oc:calendar-color/>
    <x:calendar-color xmlns:x="http://apple.com/ns/ical/"/>
    <c:supported-calendar-component-set/>
  </prop>
</propfind>`

    const res = await this.request(
      'PROPFIND',
      this.baseUrl,
      body,
      {
        'Content-Type': 'application/xml; charset=utf-8',
        Depth: '1'
      },
      signal
    )

    const xml = await res.text()
    const calendars: Calendar[] = []

    // parse <response> blocks
    const responseBlocks = xml.match(/<[^>]*:?response[^>]*>[\s\S]*?<\/[^>]*:?response>/gi) || []
    for (const block of responseBlocks) {
      const rawHref = xmlText(block, 'href')
      const href = rawHref && resolveHref(rawHref, this.baseUrl, this.baseUrl)
      if (!href || href === this.baseUrl) continue

      // only include proper CalDAV calendar collections (resourcetype contains "calendar")
      if (!block.match(/<[^>]*:?calendar\s*\/>/i)) continue

      // The last resort is unreachable and kept as a type-level one: href got
      // past the guard above, so it resolves inside the home and is not the
      // home, which means its path always has a final segment to name it.
      const displayName =
        xmlText(block, 'displayname') ||
        new URL(href).pathname.split('/').filter(Boolean).pop() ||
        'Calendar'
      const color = safeColor(xmlText(block, 'calendar-color'))
      const ctag = xmlText(block, 'getctag') || undefined
      const { events, tasks } = supportedComponents(block)

      calendars.push({
        href,
        displayName,
        color,
        ctag,
        supportsEvents: events,
        supportsTasks: tasks
      })
    }

    return calendars
  }

  // REPORT: list the objects of one component type in a collection. Kept as a
  // shared helper so VEVENT and VTODO each get their own comp-filter rather than
  // a widened one: widening would return both types to both callers and each
  // parser would have to skip what it does not understand.
  private async reportObjects(
    calendarHref: string,
    component: 'VEVENT' | 'VTODO',
    signal?: AbortSignal,
    timeRange?: { from: Date; to: Date }
  ): Promise<Array<{ href: string; etag: string; icsData: string }>> {
    // RFC 4791 9.9: a time-range on VEVENT matches an event whose period
    // overlaps the window, and the server evaluates recurrence, so a series
    // whose master starts years earlier still comes back when one of its
    // instances falls inside. A task list has no window to ask for, so it is
    // queried without one.
    const filter = timeRange
      ? `<comp-filter name="${component}">
        <time-range start="${utcStamp(timeRange.from)}" end="${utcStamp(timeRange.to)}"/>
      </comp-filter>`
      : `<comp-filter name="${component}"/>`

    const body = `<?xml version="1.0" encoding="utf-8"?>
<calendar-query xmlns="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <calendar-data/>
  </d:prop>
  <filter>
    <comp-filter name="VCALENDAR">
      ${filter}
    </comp-filter>
  </filter>
</calendar-query>`

    const res = await this.request(
      'REPORT',
      calendarHref,
      body,
      {
        'Content-Type': 'application/xml; charset=utf-8',
        Depth: '1'
      },
      signal
    )

    const xml = await res.text()
    const doc = parseXml(xml)
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const objects: Array<{ href: string; etag: string; icsData: string }> = []
    const scope = calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`

    for (const response of responses) {
      const rawHref = getTagText(response, 'href')
      const href = rawHref && resolveHref(rawHref, calendarHref, scope)
      // Any member of the collection, whatever its name: other clients do not
      // always end object names in .ics, and those events used to be skipped.
      if (!href || href === scope) continue

      const etag = unquoteEtag(getTagText(response, 'getetag'))
      const icsData = getTagText(response, 'calendar-data')
      if (!icsData) continue
      objects.push({ href, etag, icsData })
    }

    return objects
  }

  // REPORT: the events of a collection that fall in the requested window.
  async fetchEvents(
    calendarHref: string,
    from: Date,
    to: Date,
    signal?: AbortSignal,
    // Passed in by a caller that wants to know afterwards whether anything was
    // dropped: the guards are silent, and `budget.truncated` is the only trace
    // they leave (#118). Left out, one is made here and thrown away as before.
    budget: ExpansionBudget = newExpansionBudget(),
    // Which part of [from, to] is the part being looked at, for a caller that
    // padded the range to fill its cache. Without it a dense series spends its
    // occurrence cap in the padding and the visible days come out empty (#122).
    focus?: ExpansionWindow['focus']
  ): Promise<CalendarEvent[]> {
    const objects = await this.reportObjects(calendarHref, 'VEVENT', signal, { from, to })
    const events: CalendarEvent[] = []
    for (const object of objects) {
      // The window the view asked for, not a window of this function's own: the
      // per-event occurrence cap is spent from the oldest end forward, so
      // expanding two years of history meant a daily series filled its 500
      // before reaching the month being drawn and vanished from it (#115).
      events.push(
        ...parseEvents(object.icsData, object.href, object.etag, budget, { from, to, focus })
      )
    }
    return events
  }

  // REPORT: fetch all tasks in a collection.
  async fetchTasks(calendarHref: string, signal?: AbortSignal): Promise<CalendarTask[]> {
    const objects = await this.reportObjects(calendarHref, 'VTODO', signal)
    const tasks: CalendarTask[] = []
    for (const object of objects) {
      tasks.push(...parseTasks(object.icsData, object.href, object.etag))
    }
    return tasks
  }

  /**
   * Every object in a collection, as the raw iCalendar the server stores.
   *
   * Export has to take the stored body rather than rebuild it from
   * CalendarEvent, which models a fraction of what an event can carry: an
   * export that dropped alarms, attendees or X- properties would not be a
   * backup.
   */
  async fetchCalendarObjects(calendarHref: string, signal?: AbortSignal): Promise<string[]> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<calendar-query xmlns="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:">
  <d:prop>
    <calendar-data/>
  </d:prop>
  <filter>
    <comp-filter name="VCALENDAR">
      <comp-filter name="VEVENT"/>
    </comp-filter>
  </filter>
</calendar-query>`
    const res = await this.request(
      'REPORT',
      calendarHref,
      body,
      {
        'Content-Type': 'application/xml; charset=utf-8',
        Depth: '1'
      },
      signal
    )
    const doc = parseXml(await res.text())
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const out: string[] = []
    for (const response of responses) {
      const data = getTagText(response, 'calendar-data')
      if (data) out.push(data)
    }
    return out
  }

  /**
   * PUT one imported object under its own name.
   *
   * `If-None-Match: *` means an object already stored under that UID is left
   * alone and the server answers 412: re-importing the same file reports
   * duplicates instead of overwriting whatever the calendar holds today.
   */
  async putCalendarObject(calendarHref: string, uid: string, ics: string): Promise<void> {
    const href = newEventHref(calendarHref, uid)
    await this.request('PUT', href, ics, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'If-None-Match': '*'
    })
  }

  /**
   * Find events whose summary, location or description contains `query`.
   *
   * One REPORT per property, run concurrently and merged by href. That looks
   * wasteful until you read the grammar: RFC 4791 9.7 defines no `test`
   * attribute on comp-filter or prop-filter, so sibling filters are ANDed and
   * there is no way to ask one query for "summary OR location OR description".
   * The CardDAV `test="anyof"` of RFC 6352 has no CalDAV counterpart.
   *
   * `collation="i;ascii-casemap"` is stated rather than left to the default
   * because it is the one collation RFC 4791 7.5.1 requires every server to
   * support. It folds ASCII case only, so "Reunion" does not find "Reunión":
   * that is a server-side limit, not something the client can paper over.
   */
  async searchEvents(
    calendarHref: string,
    query: string,
    signal?: AbortSignal,
    // Shared with the other calendars of the same search when the caller
    // provides one, and read back afterwards to find out whether the answer is
    // complete - a search that truncated a series used to report its count as
    // if it stood behind it (#127).
    budget: ExpansionBudget = newExpansionBudget(),
    // Which dates matter, within the two years the search expands. A search has
    // no range of its own, so without this the per-series cap was spent from
    // two years ago forward and a daily series was findable only in the past.
    focus?: { from: Date; to: Date }
  ): Promise<CalendarEvent[]> {
    const trimmed = query.trim()
    if (!trimmed) return []

    const scope = calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`
    const byHref = new Map<string, CalendarEvent[]>()
    const window = { ...defaultExpansionWindow(), focus }

    const queries = SEARCHED_PROPERTIES.map(async (prop) => {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<calendar-query xmlns="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <calendar-data/>
  </d:prop>
  <filter>
    <comp-filter name="VCALENDAR">
      <comp-filter name="VEVENT">
        <prop-filter name="${prop}">
          <text-match collation="i;ascii-casemap">${escapeXml(trimmed)}</text-match>
        </prop-filter>
      </comp-filter>
    </comp-filter>
  </filter>
</calendar-query>`
      const res = await this.request(
        'REPORT',
        calendarHref,
        body,
        {
          'Content-Type': 'application/xml; charset=utf-8',
          Depth: '1'
        },
        signal
      )
      return parseXml(await res.text())
    })

    for (const doc of await Promise.all(queries)) {
      for (const response of Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))) {
        const rawHref = getTagText(response, 'href')
        const href = rawHref && resolveHref(rawHref, calendarHref, scope)
        if (!href || href === scope) continue
        // The same object comes back from more than one of the three queries
        // when the text appears in more than one property.
        //
        // Not what makes the result unique - `byHref` is a Map read through its
        // values, so a second write would simply overwrite the first. What this
        // saves is parsing the same object twice, and with it a second bite out
        // of the shared expansion budget (#128). An equivalent mutant with a
        // cost behind it, measured in #139.
        if (byHref.has(href)) continue
        const icsData = getTagText(response, 'calendar-data')
        if (!icsData) continue
        const etag = unquoteEtag(getTagText(response, 'getetag'))
        byHref.set(href, parseEvents(icsData, href, etag, budget, window))
      }
    }

    return Array.from(byHref.values()).flat()
  }

  // PUT: create or update an event; returns the new etag from the server.
  // No If-Match on PUT - Radicale ETag formats can differ between REPORT and PUT,
  // causing spurious 412s. If-Match is still used on DELETE where it matters most.
  async saveEvent(event: CalendarEvent): Promise<string | undefined> {
    const ics = buildIcs(event)
    // A new event never replaces an object that already sits at that name.
    const res = await this.request('PUT', event.calendarHref, ics, { 'If-None-Match': '*' })
    return unquoteEtag(res.headers.get('ETag'))
  }

  // Edit an existing object: GET + merge + PUT, so properties this app does
  // not model (VALARM, ATTENDEE, X-*, …) survive. `sourceHref` differs from
  // event.calendarHref when the event moves to another calendar: the body is
  // read from the old location and written to the new one.
  async updateEvent(sourceHref: string, event: CalendarEvent): Promise<string | undefined> {
    let existing: string | undefined
    let etag: string | null = null
    try {
      const got = await this.request('GET', sourceHref)
      etag = got.headers.get('ETag')
      existing = await got.text()
    } catch {
      // Nothing readable to merge with (moved or deleted elsewhere): create.
      existing = undefined
    }
    const body = existing === undefined ? buildIcs(event) : mergeIcs(existing, event)
    const res = await this.request(
      'PUT',
      event.calendarHref,
      body,
      conditionalWrite(sourceHref === event.calendarHref ? etag : null)
    )
    return unquoteEtag(res.headers.get('ETag'))
  }

  // PUT: create a task; returns the new etag. A new task is always NEEDS-ACTION.
  async saveTask(task: CalendarTask): Promise<string | undefined> {
    const ics = buildTaskIcs(task)
    const res = await this.request('PUT', task.calendarHref, ics, { 'If-None-Match': '*' })
    return unquoteEtag(res.headers.get('ETag'))
  }

  // Edit a task: GET + merge + PUT, so VALARM, X-* and any other property this
  // app does not model survive, exactly like updateEvent for events.
  async updateTask(task: CalendarTask): Promise<string | undefined> {
    let existing: string | undefined
    let etag: string | null = null
    try {
      const got = await this.request('GET', task.calendarHref)
      etag = got.headers.get('ETag')
      existing = await got.text()
    } catch {
      // Nothing readable to merge with: create.
      existing = undefined
    }
    const body = existing === undefined ? buildTaskIcs(task) : mergeTaskIcs(existing, task)
    const res = await this.request('PUT', task.calendarHref, body, conditionalWrite(etag))
    return unquoteEtag(res.headers.get('ETag'))
  }

  // DELETE: remove a task.
  async deleteTask(task: CalendarTask): Promise<void> {
    const headers: Record<string, string> = {}
    if (task.etag) headers['If-Match'] = `"${task.etag}"`
    await this.request('DELETE', task.calendarHref, undefined, headers)
  }

  // MKCALENDAR: create a new calendar collection
  async createCalendar(name: string, color: string): Promise<Calendar> {
    const slug =
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'calendar'
    // The colour goes in both namespaces: ownCloud's, which this app reads,
    // and Apple's, which Thunderbird, DAVx5 and iOS read (Radicale stores it
    // as ICAL:calendar-color).
    const body = `<?xml version="1.0" encoding="utf-8"?>
<mkcalendar xmlns="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:x="http://apple.com/ns/ical/">
  <d:set>
    <d:prop>
      <d:displayname>${escapeXml(name.trim())}</d:displayname>
      <oc:calendar-color>${escapeXml(color)}</oc:calendar-color>
      <x:calendar-color>${escapeXml(color)}</x:calendar-color>
    </d:prop>
  </d:set>
</mkcalendar>`
    // Two calendars whose names slug alike ("Trabajo", "trabajo!") or any
    // non-Latin name (which slugs to "calendar") used to fail on the second
    // one: the collection exists (405). Retry once under a suffixed name.
    let href = `${this.baseUrl}${slug}/`
    try {
      await this.request('MKCALENDAR', href, body, {
        'Content-Type': 'application/xml; charset=utf-8'
      })
    } catch (e) {
      if (!(e instanceof Error && /\b405\b/.test(e.message))) throw e
      href = `${this.baseUrl}${slug}-${Math.random().toString(36).slice(2, 8)}/`
      await this.request('MKCALENDAR', href, body, {
        'Content-Type': 'application/xml; charset=utf-8'
      })
    }
    // The MKCALENDAR above sets no supported-calendar-component-set, so by RFC
    // 4791 5.2.3 the new collection accepts every component type. Both flags
    // are therefore true, and the next PROPFIND replaces them with whatever the
    // server actually decided to advertise.
    return { href, displayName: name.trim(), color, supportsEvents: true, supportsTasks: true }
  }

  // Edit a recurring series from one of its occurrences: GET, patch the master
  // (see patchSeriesIcs), PUT back with If-Match so a change made meanwhile on
  // another device is not overwritten (412 instead).
  async patchRecurringEvent(
    href: string,
    seriesUid: string,
    fields: SeriesFields,
    originalStart?: Date
  ): Promise<string | undefined> {
    const getRes = await this.request('GET', href)
    const etag = getRes.headers.get('ETag')
    const icsText = await getRes.text()
    let modifiedIcs: string
    try {
      modifiedIcs = patchSeriesIcs(icsText, seriesUid, fields, originalStart)
    } catch {
      throw new Error('Failed to parse existing calendar data')
    }
    const putRes = await this.request('PUT', href, modifiedIcs, conditionalWrite(etag))
    return unquoteEtag(putRes.headers.get('ETag'))
  }

  // PROPPATCH: rename a calendar collection
  async renameCalendar(href: string, newName: string): Promise<void> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<d:propertyupdate xmlns:d="DAV:">
  <d:set>
    <d:prop>
      <d:displayname>${escapeXml(newName.trim())}</d:displayname>
    </d:prop>
  </d:set>
</d:propertyupdate>`
    await this.request('PROPPATCH', href, body, {
      'Content-Type': 'application/xml; charset=utf-8'
    })
  }

  /**
   * PROPPATCH the colour of an existing calendar.
   *
   * Both namespaces are written, for the same reason createCalendar writes
   * both: ownCloud's is what this app reads, Apple's is what Thunderbird,
   * DAVx5 and iOS read.
   */
  async setCalendarColor(href: string, color: string): Promise<void> {
    const safe = safeColor(color)
    if (!safe) throw new Error(`Refusing to write an unsafe calendar colour: ${color}`)
    const body = `<?xml version="1.0" encoding="utf-8"?>
<d:propertyupdate xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:x="http://apple.com/ns/ical/">
  <d:set>
    <d:prop>
      <oc:calendar-color>${escapeXml(safe)}</oc:calendar-color>
      <x:calendar-color>${escapeXml(safe)}</x:calendar-color>
    </d:prop>
  </d:set>
</d:propertyupdate>`
    await this.request('PROPPATCH', href, body, {
      'Content-Type': 'application/xml; charset=utf-8'
    })
  }

  /**
   * DELETE a calendar collection and everything in it.
   *
   * The href is checked against the user's own calendar home first: a DELETE
   * is not recoverable, and the origin guard in request() alone would still
   * allow a path inside this origin but outside the user's collection.
   */
  async deleteCalendar(href: string): Promise<void> {
    const resolved = resolveHref(href, this.baseUrl, this.baseUrl)
    if (!resolved)
      throw new Error(`Refusing to delete a calendar outside the user collection: ${href}`)
    if (resolved.replace(/\/$/, '') === this.baseUrl.replace(/\/$/, '')) {
      throw new Error('Refusing to delete the calendar home itself')
    }
    // DELETEing `resolved` rather than `href` is equivalent on the wire -
    // measured (#199), request() resolves a relative href against baseUrl to
    // the same URL byte for byte. It is the guards above that need the
    // resolution, and this keeps the request on the value they checked.
    await this.request('DELETE', resolved)
  }

  // Build URL for a new event in a given calendar
  newEventHref(calendarHref: string, uid: string): string {
    return newEventHref(calendarHref, uid)
  }

  // DELETE: remove an event (or entire recurring series)
  async deleteEvent(event: CalendarEvent): Promise<void> {
    const headers: Record<string, string> = {}
    if (event.etag) headers['If-Match'] = `"${event.etag}"`
    await this.request('DELETE', event.calendarHref, undefined, headers)
  }

  // The four operations below read `event.seriesUid ?? event.uid` and
  // `event.recurrenceId ?? event.start`, and both fallbacks are unreachable
  // through any caller this app has, measured (#240): parseEvents writes
  // seriesUid and recurrenceId into the same object literal, so an occurrence
  // always carries both, and every path that routes an event here asks
  // `if (ev.seriesUid)` first - CalendarView for the scope answers, EventDialog
  // for whether to ask at all. Instrumented across the whole suite: 1 hit in
  // 1,430 tests, from a fixture that omitted recurrenceId in a test about a
  // 412, now carrying one like the real thing does.
  //
  // They stay because the type requires them: both fields are optional on
  // CalendarEvent and the series functions take them as required, so removing
  // one is `error TS2345: 'string | undefined' is not assignable to 'string'`.
  // Narrowing the parameter instead would push the same two checks into every
  // caller, which is more code in more places for the same guarantee.

  // Remove a single occurrence (see excludeOccurrenceIcs), conditionally.
  async deleteOccurrence(href: string, event: CalendarEvent): Promise<void> {
    const getRes = await this.request('GET', href)
    const etag = getRes.headers.get('ETag')
    const icsText = await getRes.text()
    let modifiedIcs: string
    try {
      modifiedIcs = excludeOccurrenceIcs(
        icsText,
        event.seriesUid ?? event.uid,
        event.recurrenceId ?? event.start,
        event.allDay
      )
    } catch {
      throw new Error('Failed to parse existing calendar data')
    }
    await this.request('PUT', href, modifiedIcs, conditionalWrite(etag))
  }

  // "This event": write an override for the event's slot, master untouched.
  async updateInstance(href: string, event: CalendarEvent, fields: SeriesFields): Promise<void> {
    const getRes = await this.request('GET', href)
    const etag = getRes.headers.get('ETag')
    const icsText = await getRes.text()
    let modified: string
    try {
      modified = overrideInstanceIcs(
        icsText,
        event.seriesUid ?? event.uid,
        event.recurrenceId ?? event.start,
        fields
      )
    } catch {
      throw new Error('Failed to parse existing calendar data')
    }
    await this.request('PUT', href, modified, conditionalWrite(etag))
  }

  // "This and following": split the series at the event. Cutting at the first
  // event leaves nothing behind, so that case is a plain series edit. `href` is
  // the event's resource, so the collection the new object goes in is its
  // parent path (a series object for an event of a series, a collection for a
  // single one).
  async updateSeriesFrom(
    href: string,
    event: CalendarEvent,
    fields: SeriesFields,
    newUid: string
  ): Promise<void> {
    const getRes = await this.request('GET', href)
    const etag = getRes.headers.get('ETag')
    const icsText = await getRes.text()
    let split: SplitSeries
    try {
      split = splitSeriesIcs(
        icsText,
        event.seriesUid ?? event.uid,
        event.recurrenceId ?? event.start,
        fields,
        newUid
      )
    } catch {
      throw new Error('Failed to parse existing calendar data')
    }
    // A cut at the first occurrence leaves nothing behind to keep, so the edit
    // is an ordinary series edit. Both halves are measured (#199) to be null
    // together and never one without the other, so the second is a redundant
    // guard against a future splitSeriesIcs, not a second case: a test can only
    // break the pair, not either side of it.
    if (split.truncated === null || split.created === null) {
      await this.request(
        'PUT',
        href,
        patchSeriesIcs(icsText, event.seriesUid ?? event.uid, fields, event.start),
        conditionalWrite(etag)
      )
      return
    }
    await this.request('PUT', href, split.truncated, conditionalWrite(etag))
    await this.request('PUT', newEventHref(collectionOf(href), newUid), split.created, {
      'If-None-Match': '*'
    })
  }

  // "This and following": truncate the series before the occurrence, or delete
  // the whole object when the occurrence is the first instance.
  async deleteSeriesFrom(href: string, event: CalendarEvent): Promise<void> {
    const getRes = await this.request('GET', href)
    const etag = getRes.headers.get('ETag')
    const icsText = await getRes.text()
    let truncated: string | null
    try {
      truncated = truncateSeriesIcs(
        icsText,
        event.seriesUid ?? event.uid,
        event.recurrenceId ?? event.start
      )
    } catch {
      throw new Error('Failed to parse existing calendar data')
    }
    if (truncated === null) {
      await this.request('DELETE', href, undefined, conditionalWrite(etag))
      return
    }
    await this.request('PUT', href, truncated, conditionalWrite(etag))
  }
}

// If-Match with the ETag the server sent with the GET the edit is based on.
// It is the same resource read moments before, so its ETag is exactly what the
// server compares against (unlike an ETag remembered from an earlier REPORT).
/**
 * An ETag without its quotes.
 *
 * A server returns it quoted (RFC 9110 section 8.8.3) while this app stores it,
 * compares it and sends it back unquoted, and seven call sites were each doing
 * that strip themselves. The two overloads keep the distinction those callers
 * rely on: a multistatus response always has a string to strip, while a PUT or
 * a DELETE may not have sent the header at all.
 */
function unquoteEtag(value: string): string
function unquoteEtag(value: string | null | undefined): string | undefined
function unquoteEtag(value: string | null | undefined): string | undefined {
  return value?.replace(/"/g, '')
}

function conditionalWrite(etag: string | null): Record<string, string> {
  return etag ? { 'If-Match': etag } : {}
}
