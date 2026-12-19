import ICAL from 'ical.js'
import { PRODID } from '@/constants'
import { buildVTimeZone, localCompact, userTimeZone } from '@/utils/timezone'

export interface CalendarEvent {
  uid: string
  seriesUid?: string // original UID of a recurring series (uid is synthetic for occurrences)
  title: string
  start: Date
  end: Date
  allDay: boolean
  description?: string
  location?: string
  color?: string
  calendarHref: string // full URL of the .ics resource
  etag?: string
  rrule?: string
  /** Minutes before the start when a reminder fires; 0 = at event time. Only
   *  the preset offsets (0, 10, 60, 1440) are modelled. */
  reminderMinutes?: number
  /** True when the stored object carries a VALARM this app cannot model (an
   *  ACTION other than DISPLAY, an absolute trigger, RELATED=END, or an offset
   *  outside the presets). Such alarms are preserved verbatim and shown in the
   *  dialog as "not editable here". */
  foreignAlarm?: boolean
  // Original start of an occurrence (its RECURRENCE-ID): differs from `start`
  // when the occurrence was moved. EXDATE and overrides are keyed on it.
  recurrenceId?: Date
  organizer?: CalendarUser
  attendees?: Attendee[]
}

/**
 * The ORGANIZER of an event (RFC 5545 §3.8.4.3): the calendar user who owns it.
 * Only the address and display name are modelled; the app never edits it.
 */
export interface CalendarUser {
  /** CAL-ADDRESS value, e.g. "mailto:ana@example.org". */
  email: string
  /** CN parameter: the display name. */
  cn?: string
}

/**
 * An ATTENDEE (RFC 5545 §3.8.4.1). The address is the editable part; the
 * remaining fields are read and shown, and preserved on write.
 */
export interface Attendee {
  /** CAL-ADDRESS value, e.g. "mailto:luis@example.org". */
  email: string
  cn?: string
  /** ROLE: CHAIR, REQ-PARTICIPANT, OPT-PARTICIPANT or NON-PARTICIPANT. */
  role?: string
  /** PARTSTAT: NEEDS-ACTION, ACCEPTED, DECLINED, TENTATIVE or DELEGATED. */
  partstat?: string
  /** RSVP=TRUE when the attendee is asked to reply (RFC default is FALSE). */
  rsvp?: boolean
  /** CUTYPE: INDIVIDUAL, GROUP, RESOURCE, ROOM or UNKNOWN. */
  cutype?: string
}

export type TaskStatus = 'NEEDS-ACTION' | 'IN-PROCESS' | 'COMPLETED' | 'CANCELLED'

export interface CalendarTask {
  uid: string
  title: string
  description?: string
  /** DUE, written as a date (VALUE=DATE). A date-time DUE from another client
   *  is read and shown as its date; editing rewrites it as a date. */
  due?: Date
  /** PRIORITY 1..9 (1 = highest). 0 or absent means no priority (RFC 5545 §3.8.1.9). */
  priority?: number
  status: TaskStatus
  /** PERCENT-COMPLETE 0..100. 100 whenever STATUS is COMPLETED (RFC 5545 §3.8.1.8). */
  percentComplete: number
  /** COMPLETED: the UTC instant the task was done. Present only when completed. */
  completedAt?: Date
  calendarHref: string
  etag?: string
}

export interface Calendar {
  href: string
  displayName: string
  color?: string
  ctag?: string
  /** Whether the collection accepts VEVENT, from supported-calendar-component-set. */
  supportsEvents: boolean
  /** Whether the collection accepts VTODO. A task list is events=false, tasks=true. */
  supportsTasks: boolean
}

// ---------- helpers ----------

// Escape XML special characters in element text content.
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// Escape iCalendar TEXT values per RFC 5545 §3.3.11. A bare CR counts as a
// line break too — some parsers split on it, and a value read from a foreign
// feed can carry one without the LF.
export function escapeIcs(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

// Colours come from server data (calendar-color, ICS COLOR, subscriptions.json)
// and end up in style bindings. Only hex values and plain colour names pass —
// anything else (url(...), var(...), expressions) falls back to the default.
export function safeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim()
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || /^[a-z]{3,30}$/i.test(v)
    ? v
    : undefined
}

// Re-serialise an RRULE through ical.js so only well-formed rule parts are
// written back; a rule that does not parse (or still carries a line break) is dropped.
export function safeRrule(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const recur = ICAL.Recur.fromString(value)
    if (!recur.freq) return undefined // ical.js turns unparsable input into FREQ=null
    const rule = recur.toString()
    return /[\r\n]/.test(rule) ? undefined : rule
  } catch {
    return undefined
  }
}

// ---------- reminders (VALARM) ----------

// The reminder offsets the dialog offers, in minutes before the start
// (0 = at event time). A VALARM whose offset is outside this list is foreign:
// the app cannot model it, so it is preserved verbatim and shown in the dialog
// as "not editable here".
const REMINDER_PRESETS: readonly number[] = [0, 10, 60, 1440]

// The preset offset a VALARM models, or undefined when the alarm is foreign.
// Only a DISPLAY alarm with a negative-or-zero relative trigger (related to
// the start) whose offset matches a preset is modelled. An absolute trigger
// (VALUE=DATE-TIME), another ACTION (AUDIO, EMAIL), RELATED=END or an offset
// outside the presets all count as foreign.
function modelledReminderMinutes(alarm: ICAL.Component): number | undefined {
  if (alarm.getFirstPropertyValue('action') !== 'DISPLAY') return undefined
  const trigger = alarm.getFirstProperty('trigger')
  if (!trigger || trigger.type !== 'duration') return undefined
  if (trigger.getParameter('related') === 'END') return undefined
  const seconds = (trigger.getFirstValue() as ICAL.Duration).toSeconds()
  if (seconds > 0) return undefined
  // Math.abs also normalises a PT0S trigger, whose negated seconds is -0.
  const minutes = Math.abs(seconds) / 60
  return REMINDER_PRESETS.includes(minutes) ? minutes : undefined
}

// A DISPLAY VALARM for a preset offset.
function displayAlarm(minutes: number): ICAL.Component {
  const alarm = new ICAL.Component('valarm')
  alarm.updatePropertyWithValue('action', 'DISPLAY')
  alarm.updatePropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60))
  return alarm
}

// The reminder fields of a VEVENT: the first modelled preset alarm, plus a flag
// when any foreign alarm is present (so the dialog does not claim "no reminder"
// and silently overwrite it).
function readReminder(
  vevent: ICAL.Component
): Pick<CalendarEvent, 'reminderMinutes' | 'foreignAlarm'> {
  let reminderMinutes: number | undefined
  let foreignAlarm = false
  for (const alarm of vevent.getAllSubcomponents('valarm')) {
    const preset = modelledReminderMinutes(alarm)
    if (preset === undefined) foreignAlarm = true
    else if (reminderMinutes === undefined) reminderMinutes = preset
  }
  return {
    ...(reminderMinutes === undefined ? {} : { reminderMinutes }),
    ...(foreignAlarm ? { foreignAlarm: true } : {})
  }
}

// ---------- attendees and organizer ----------

// Strip a leading "mailto:" for display. A CAL-ADDRESS of any other scheme
// (urn:, https:, ...) has no friendlier form and is shown as it is.
export function displayEmail(calAddress: string): string {
  return /^mailto:/i.test(calAddress) ? calAddress.slice(7) : calAddress
}

// A CAL-ADDRESS must be a URI (RFC 5545 §3.3.3). The dialog edits a bare email
// address, so a value without a scheme gets the mailto: it means; a value that
// already is a URI is kept untouched.
export function normalizeEmail(input: string): string {
  const value = input.trim()
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `mailto:${value}`
}

function textParam(prop: ICAL.Property, name: string): string | undefined {
  const value = prop.getParameter(name)
  return typeof value === 'string' && value ? value : undefined
}

// ical.js reads RSVP=TRUE as the string "TRUE"; any other value means the RFC
// default (FALSE) and is treated as absent.
function rsvpParam(prop: ICAL.Property): boolean | undefined {
  const value = prop.getParameter('rsvp')
  return typeof value === 'string' && value.toUpperCase() === 'TRUE' ? true : undefined
}

function calendarAddressValue(prop: ICAL.Property): string {
  const value = prop.getFirstValue()
  return typeof value === 'string' ? value : ''
}

function parseOrganizer(vevent: ICAL.Component): CalendarUser | undefined {
  const prop = vevent.getFirstProperty('organizer')
  if (!prop) return undefined
  const email = calendarAddressValue(prop)
  if (!email) return undefined
  return { email, cn: textParam(prop, 'cn') }
}

function parseAttendees(vevent: ICAL.Component): Attendee[] | undefined {
  const props = vevent.getAllProperties('attendee')
  if (props.length === 0) return undefined
  return props.map((prop) => ({
    email: calendarAddressValue(prop),
    cn: textParam(prop, 'cn'),
    role: textParam(prop, 'role'),
    partstat: textParam(prop, 'partstat'),
    rsvp: rsvpParam(prop),
    cutype: textParam(prop, 'cutype')
  }))
}

// Serialise an ATTENDEE through ical.js, which quotes and escapes the CN and
// address exactly as RFC 5545 requires. Hand-rolled lines would drop or corrupt
// a name containing a comma or semicolon.
function attendeeProperty(attendee: Attendee): ICAL.Property {
  const prop = new ICAL.Property('attendee')
  prop.setValue(normalizeEmail(attendee.email))
  if (attendee.cn) prop.setParameter('cn', attendee.cn)
  if (attendee.role) prop.setParameter('role', attendee.role)
  if (attendee.partstat) prop.setParameter('partstat', attendee.partstat)
  if (attendee.rsvp) prop.setParameter('rsvp', 'TRUE')
  if (attendee.cutype) prop.setParameter('cutype', attendee.cutype)
  return prop
}

function organizerProperty(organizer: CalendarUser): ICAL.Property {
  const prop = new ICAL.Property('organizer')
  prop.setValue(normalizeEmail(organizer.email))
  if (organizer.cn) prop.setParameter('cn', organizer.cn)
  return prop
}

// ATTENDEE parameters the model does not expose. They must survive an edit
// (RFC 5545 §3.8.4.1 allows SENT-BY, DIR, LANGUAGE, DELEGATED-TO/FROM, MEMBER,
// X-* and more), so they are read off the stored property and re-applied to the
// attendee that keeps the same address.
const MODELLED_ATTENDEE_PARAMS = new Set(['cn', 'role', 'partstat', 'rsvp', 'cutype'])

function applyAttendees(vevent: ICAL.Component, attendees: Attendee[]): void {
  const carried = new Map<string, Record<string, string | string[]>>()
  for (const prop of vevent.getAllProperties('attendee')) {
    const email = calendarAddressValue(prop)
    if (!email) continue
    const extra: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(prop.jCal[1] as Record<string, string | string[]>)) {
      if (!MODELLED_ATTENDEE_PARAMS.has(name.toLowerCase())) extra[name] = value
    }
    // Keyed by the normalised address, to match what the write side accepts.
    // attendeeProperty() runs every address through normalizeEmail(), so a
    // bare "luis@example.org" is a valid input to this function; if the lookup
    // compared raw values it would miss for exactly those inputs and silently
    // drop their unmodelled parameters. EventDialog happens to normalise before
    // it emits, so this is not reachable from the UI today, but a write path
    // that accepts bare addresses and a lookup that does not is the kind of
    // mismatch that only shows up once someone adds a second caller.
    carried.set(normalizeEmail(email).toLowerCase(), extra)
  }
  vevent.removeAllProperties('attendee')
  for (const attendee of attendees) {
    if (!attendee.email.trim()) continue
    const prop = attendeeProperty(attendee)
    const extra = carried.get(normalizeEmail(attendee.email).toLowerCase())
    if (extra) {
      for (const [name, value] of Object.entries(extra)) prop.setParameter(name, value)
    }
    vevent.addProperty(prop)
  }
}

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml')
}

function getTagText(el: Element, localName: string): string {
  const found = el.getElementsByTagNameNS('*', localName)[0] ?? el.querySelector(localName)
  return found?.textContent?.trim() ?? ''
}

// Legacy regex helper (still used for PROPFIND calendar listing)
function xmlText(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<[^>]*:?${tag}[^>]*>([\\s\\S]*?)<\\/[^>]*:?${tag}>`, 'i'))
  return m ? m[1].trim() : ''
}

export function buildIcs(event: Omit<CalendarEvent, 'calendarHref' | 'etag'>): string {
  // DTSTAMP always UTC datetime; date-only format for all-day DTSTART/DTEND
  const fmtUtc = (d: Date) => d.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
  const fmtDate = (d: Date) => {
    // Use local date parts to avoid timezone-shift (YYYY-MM-DD → YYYYMMDD)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}${m}${day}`
  }

  // Timed events are written in the device zone together with a VTIMEZONE.
  // A UTC DTSTART anchors a recurring series to an absolute instant, so the
  // RRULE (expanded in UTC) drifts by an hour at every DST change: "every
  // Tuesday at 10:00" quietly becomes 09:00. UTC itself is kept in the plain
  // Z form, which is unambiguous and has no DST to lose.
  const zone = event.allDay ? '' : userTimeZone()
  const usesZone = zone !== '' && zone !== 'UTC'

  const lines: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`]
  if (usesZone) lines.push(...buildVTimeZone(zone))
  lines.push(
    'BEGIN:VEVENT',
    // UID is a TEXT value (RFC 5545 §3.8.4.7). Escaping keeps a UID read from
    // foreign ICS data — which may contain a line break — from adding properties.
    `UID:${escapeIcs(event.seriesUid ?? event.uid)}`,
    `DTSTAMP:${fmtUtc(new Date())}`,
    event.allDay
      ? `DTSTART;VALUE=DATE:${fmtDate(event.start)}`
      : usesZone
        ? `DTSTART;TZID=${zone}:${localCompact(zone, event.start.getTime())}`
        : `DTSTART:${fmtUtc(event.start)}`,
    event.allDay
      ? `DTEND;VALUE=DATE:${fmtDate(event.end)}`
      : usesZone
        ? `DTEND;TZID=${zone}:${localCompact(zone, event.end.getTime())}`
        : `DTEND:${fmtUtc(event.end)}`,
    `SUMMARY:${escapeIcs(event.title)}`
  )
  if (event.description) lines.push(`DESCRIPTION:${escapeIcs(event.description)}`)
  if (event.location) lines.push(`LOCATION:${escapeIcs(event.location)}`)
  if (event.organizer) lines.push(organizerProperty(event.organizer).toICALString())
  for (const attendee of event.attendees ?? []) {
    if (!attendee.email.trim()) continue
    lines.push(attendeeProperty(attendee).toICALString())
  }
  const color = safeColor(event.color)
  if (color) lines.push(`COLOR:${color}`)
  const rrule = safeRrule(event.rrule)
  if (rrule) lines.push(`RRULE:${rrule}`)
  if (event.reminderMinutes !== undefined) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:${ICAL.Duration.fromSeconds(-event.reminderMinutes * 60)}`,
      'END:VALARM'
    )
  }
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}

// Expansion window for recurring events (years back and forward from now)
const EXPAND_YEARS = 2

// ---------- editing an existing object without losing foreign data ----------

// Everything a stored .ics file may carry that this app has no field for:
// VALARM (the alarms other clients rely on), ATTENDEE, ORGANIZER, STATUS,
// TRANSP, SEQUENCE, CREATED, LAST-MODIFIED, CATEGORIES, URL, GEO, EXDATE and
// any X-*. Rewriting the object from the model dropped all of it, so an edit
// made here silently removed reminders and invitations set on the phone.
// mergeIcs() patches only the properties the model owns and leaves the rest.

/** The VEVENT an edit refers to: the series master, never an override. */
function editableEvent(comp: ICAL.Component, uid: string): ICAL.Component | undefined {
  const vevents = comp.getAllSubcomponents('vevent')
  const master = vevents.filter((v) => !v.getFirstPropertyValue('recurrence-id'))
  return master.find((v) => v.getFirstPropertyValue('uid') === uid) ?? master[0] ?? vevents[0]
}

/** Floating ICAL.Time from a compact wall-clock stamp (YYYYMMDDTHHMMSS). */
function floatingTime(stamp: string): ICAL.Time {
  return ICAL.Time.fromDateTimeString(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T` +
      `${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}`
  )
}

function localDateStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// Replacing the property (instead of updating its value) also drops a stale
// TZID or VALUE parameter when the event switches between timed all-day and
// between zones.
function setDateProperty(
  vevent: ICAL.Component,
  name: string,
  value: ICAL.Time,
  zone?: string | null
): void {
  const prop = new ICAL.Property(name)
  prop.setValue(value)
  if (zone) prop.setParameter('tzid', zone)
  vevent.removeProperty(name)
  vevent.addProperty(prop)
}

/** Add the VTIMEZONE for `zone` when the object does not define it yet. */
function ensureVTimeZone(comp: ICAL.Component, zone: string): void {
  const defined = comp
    .getAllSubcomponents('vtimezone')
    .some((tz) => tz.getFirstPropertyValue('tzid') === zone)
  if (defined) return
  const lines = buildVTimeZone(zone)
  if (lines.length === 0) return
  const wrapper = ICAL.parse(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n'))
  for (const tz of new ICAL.Component(wrapper).getAllSubcomponents('vtimezone')) {
    comp.addSubcomponent(tz)
  }
}

/**
 * Patch an existing calendar object with the fields this app edits, keeping
 * every other property and subcomponent untouched. Falls back to a fresh
 * object when the stored body cannot be parsed or has no VEVENT.
 */
export function mergeIcs(
  existingIcs: string,
  event: Omit<CalendarEvent, 'calendarHref' | 'etag'>
): string {
  let comp: ICAL.Component
  try {
    comp = new ICAL.Component(ICAL.parse(existingIcs))
  } catch {
    return buildIcs(event)
  }
  const vevent = editableEvent(comp, event.seriesUid ?? event.uid)
  if (!vevent) return buildIcs(event)

  const zone = event.allDay ? '' : userTimeZone()
  const usesZone = zone !== '' && zone !== 'UTC'

  vevent.updatePropertyWithValue('summary', event.title)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))

  if (event.allDay) {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromDateString(localDateStamp(event.start)))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromDateString(localDateStamp(event.end)))
  } else if (usesZone) {
    ensureVTimeZone(comp, zone)
    setDateProperty(
      vevent,
      'dtstart',
      floatingTime(localCompact(zone, event.start.getTime())),
      zone
    )
    setDateProperty(vevent, 'dtend', floatingTime(localCompact(zone, event.end.getTime())), zone)
  } else {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromJSDate(event.start, true))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromJSDate(event.end, true))
  }

  // Optional fields: a missing value in the model means the property must go.
  const color = safeColor(event.color)
  const rrule = safeRrule(event.rrule)
  const optional: Array<[string, string | undefined]> = [
    ['description', event.description],
    ['location', event.location],
    ['color', color],
    ['rrule', rrule]
  ]
  for (const [name, value] of optional) {
    if (!value) {
      vevent.removeProperty(name)
    } else if (name === 'rrule') {
      vevent.updatePropertyWithValue(name, ICAL.Recur.fromString(value))
    } else {
      vevent.updatePropertyWithValue(name, value)
    }
  }

  if (vevent.getFirstProperty('last-modified')) {
    vevent.updatePropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true))
  }

  // Reminder: the app owns at most one DISPLAY VALARM with a preset offset.
  // Writing the chosen preset updates that alarm's trigger (keeping any
  // DESCRIPTION), or adds a fresh one; "no reminder" removes it. Any other
  // VALARM (EMAIL/AUDIO, absolute trigger, RELATED=END, non-preset offset) is
  // foreign and left untouched, so a reminder set on another device survives.
  const owned = vevent
    .getAllSubcomponents('valarm')
    .filter((alarm) => modelledReminderMinutes(alarm) !== undefined)
  if (event.reminderMinutes === undefined) {
    for (const alarm of owned) vevent.removeSubcomponent(alarm)
  } else {
    const [keep, ...rest] = owned
    for (const alarm of rest) vevent.removeSubcomponent(alarm)
    if (!keep) {
      vevent.addSubcomponent(displayAlarm(event.reminderMinutes))
    } else if (modelledReminderMinutes(keep) !== event.reminderMinutes) {
      keep.updatePropertyWithValue(
        'trigger',
        ICAL.Duration.fromSeconds(-event.reminderMinutes * 60)
      )
    }
  }
  // ATTENDEE is now modelled: the list the dialog sends replaces the stored one.
  // Parameters the dialog does not show (DELEGATED-TO, SENT-BY, DIR, X-*, ...)
  // are carried over from the attendee with the same address, so an edit never
  // drops them. Undefined (a path that does not own attendees) leaves the stored
  // ATTENDEEs untouched.
  if (event.attendees !== undefined) applyAttendees(vevent, event.attendees)

  return comp.toString()
}

// Limits for recurrence expansion. One ical.js iterator step costs roughly
// 5–10 µs, so the per-event cap alone still let a feed with many
// FREQ=MINUTELY events from 1900 freeze the tab for minutes. The budget is
// shared across everything parsed for one feed or one calendar fetch.
const MAX_STEPS_PER_EVENT = 50_000
const MAX_OCCURRENCES_PER_EVENT = 500

export interface ExpansionBudget {
  steps: number // recurrence iterator steps left
  results: number // events/occurrences left to return
}

export function newExpansionBudget(): ExpansionBudget {
  return { steps: 100_000, results: 20_000 }
}

export function parseEvents(
  icsText: string,
  calendarHref: string,
  etag?: string,
  budget: ExpansionBudget = newExpansionBudget()
): CalendarEvent[] {
  let jcal: any
  try {
    jcal = ICAL.parse(icsText)
  } catch {
    return []
  }

  const comp = new ICAL.Component(jcal)
  const vevents = comp.getAllSubcomponents('vevent')
  const results: CalendarEvent[] = []

  for (const vevent of vevents) {
    if (budget.results <= 0) break
    try {
      // A VEVENT carrying RECURRENCE-ID is an exception of a series, not an
      // event of its own: the series iterator applies it (ical.js relates the
      // exceptions of a component automatically). Rendering it here as well
      // would show the same occurrence twice, once with the master's fields.
      if (vevent.getFirstPropertyValue('recurrence-id')) continue
      const ev = new ICAL.Event(vevent)
      const color = safeColor(vevent.getFirstPropertyValue('color'))

      if (ev.isRecurring()) {
        const now = Date.now()
        const rangeStart = ICAL.Time.fromJSDate(
          new Date(now - EXPAND_YEARS * 365 * 24 * 3600 * 1000),
          true
        )
        const rangeEnd = ICAL.Time.fromJSDate(
          new Date(now + EXPAND_YEARS * 365 * 24 * 3600 * 1000),
          true
        )
        const rruleStr = vevent.getFirstProperty('rrule')?.getFirstValue()?.toString() ?? undefined
        const reminder = readReminder(vevent)
        const iterator = ev.iterator()
        let next: ICAL.Time | null
        let inRange = 0
        let total = 0
        while (total < MAX_STEPS_PER_EVENT && budget.steps > 0 && (next = iterator.next())) {
          total++
          budget.steps--
          if (next.compare(rangeEnd) > 0) break
          if (next.compare(rangeStart) < 0) continue
          if (inRange++ >= MAX_OCCURRENCES_PER_EVENT || budget.results <= 0) break
          budget.results--
          const occurrence = ev.getOccurrenceDetails(next)
          const allDay = occurrence.startDate.isDate
          // An edited occurrence keeps its own SUMMARY, DESCRIPTION and
          // LOCATION, so read them from the occurrence details rather than
          // from the series master.
          const item = occurrence.item ?? ev
          results.push({
            uid: `${ev.uid}_${next.toUnixTime()}`,
            seriesUid: ev.uid,
            title: item.summary || '(no title)',
            start: occurrence.startDate.toJSDate(),
            end: occurrence.endDate.toJSDate(),
            allDay,
            description: item.description || undefined,
            location: item.location || undefined,
            color: safeColor(item.component.getFirstPropertyValue('color')) ?? color,
            rrule: rruleStr,
            calendarHref,
            etag,
            recurrenceId: next.toJSDate(),
            ...reminder,
            organizer: parseOrganizer(item.component),
            attendees: parseAttendees(item.component)
          })
        }
      } else {
        const dtstart = ev.startDate
        const dtend = ev.endDate
        const allDay = dtstart.isDate
        budget.results--
        results.push({
          uid: ev.uid,
          title: ev.summary || '(no title)',
          start: dtstart.toJSDate(),
          end: dtend.toJSDate(),
          allDay,
          description: ev.description || undefined,
          location: ev.location || undefined,
          color,
          rrule: vevent.getFirstProperty('rrule')?.getFirstValue()?.toString(),
          calendarHref,
          etag,
          ...readReminder(vevent),
          organizer: parseOrganizer(vevent),
          attendees: parseAttendees(vevent)
        })
      }
    } catch {
      // skip malformed events
    }
  }

  return results
}

// ---------- tasks (VTODO, RFC 5545 §3.6.2) ----------

/** Local date stamp YYYYMMDD (used for DUE;VALUE=DATE). */
function dateStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

/** PRIORITY 1..9; 0 (RFC 5545 "undefined priority") and non-numbers are dropped. */
function normalizePriority(value: unknown): number | undefined {
  return typeof value === 'number' && value >= 1 && value <= 9 ? value : undefined
}

/** PERCENT-COMPLETE clamped to 0..100; anything unparsable reads as 0. */
function normalizePercent(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}

export function parseTasks(icsText: string, calendarHref: string, etag?: string): CalendarTask[] {
  let jcal: any
  try {
    jcal = ICAL.parse(icsText)
  } catch {
    return []
  }

  const comp = new ICAL.Component(jcal)
  const vtodos = comp.getAllSubcomponents('vtodo')
  const results: CalendarTask[] = []

  for (const vtodo of vtodos) {
    try {
      const status = (vtodo.getFirstPropertyValue('status') as TaskStatus | null) ?? 'NEEDS-ACTION'
      const due = vtodo.getFirstPropertyValue('due') as ICAL.Time | null
      const completed = vtodo.getFirstPropertyValue('completed') as ICAL.Time | null
      results.push({
        uid: String(vtodo.getFirstPropertyValue('uid') ?? ''),
        title: (vtodo.getFirstPropertyValue('summary') as string | null) || '(no title)',
        description: (vtodo.getFirstPropertyValue('description') as string | null) || undefined,
        due: due ? due.toJSDate() : undefined,
        priority: normalizePriority(vtodo.getFirstPropertyValue('priority')),
        status,
        percentComplete: normalizePercent(vtodo.getFirstPropertyValue('percent-complete')),
        completedAt: completed ? completed.toJSDate() : undefined,
        calendarHref,
        etag
      })
    } catch {
      // skip malformed tasks
    }
  }

  return results
}

export function buildTaskIcs(task: Omit<CalendarTask, 'calendarHref' | 'etag'>): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'BEGIN:VTODO',
    `UID:${escapeIcs(task.uid)}`,
    `DTSTAMP:${utcStamp(new Date())}`,
    `SUMMARY:${escapeIcs(task.title)}`
  ]
  if (task.description) lines.push(`DESCRIPTION:${escapeIcs(task.description)}`)
  if (task.due) lines.push(`DUE;VALUE=DATE:${dateStamp(task.due)}`)
  if (task.priority) lines.push(`PRIORITY:${task.priority}`)
  // RFC 5545 §3.6.2: a completed task carries STATUS:COMPLETED, a COMPLETED
  // date-time and PERCENT-COMPLETE:100. Anything less and clients disagree about
  // whether it is done, so the three are written together or not at all.
  if (task.status === 'COMPLETED') {
    lines.push('STATUS:COMPLETED')
    lines.push(`COMPLETED:${utcStamp(task.completedAt ?? new Date())}`)
    lines.push('PERCENT-COMPLETE:100')
  } else if (task.status === 'IN-PROCESS' || task.status === 'CANCELLED') {
    lines.push(`STATUS:${task.status}`)
    if (task.percentComplete > 0) lines.push(`PERCENT-COMPLETE:${task.percentComplete}`)
  }
  lines.push('END:VTODO', 'END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}

/**
 * Patch an existing task object with the fields this app edits, keeping every
 * other property and subcomponent (VALARM, X-*, ATTENDEE, ...) untouched, the
 * same way mergeIcs does for events. Falls back to a fresh object when the
 * stored body cannot be parsed or has no VTODO.
 */
export function mergeTaskIcs(
  existingIcs: string,
  task: Omit<CalendarTask, 'calendarHref' | 'etag'>
): string {
  let comp: ICAL.Component
  try {
    comp = new ICAL.Component(ICAL.parse(existingIcs))
  } catch {
    return buildTaskIcs(task)
  }
  const vtodos = comp.getAllSubcomponents('vtodo')
  const vtodo = vtodos.find((v) => v.getFirstPropertyValue('uid') === task.uid) ?? vtodos[0]
  if (!vtodo) return buildTaskIcs(task)

  vtodo.updatePropertyWithValue('summary', task.title)
  vtodo.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))

  if (task.description) vtodo.updatePropertyWithValue('description', task.description)
  else vtodo.removeProperty('description')

  if (task.due) {
    setDateProperty(vtodo, 'due', ICAL.Time.fromDateString(localDateStamp(task.due)))
  } else {
    vtodo.removeProperty('due')
  }

  if (task.priority) vtodo.updatePropertyWithValue('priority', task.priority)
  else vtodo.removeProperty('priority')

  // The completion triplet must stay consistent (see buildTaskIcs): COMPLETED
  // only exists while STATUS is COMPLETED, and a completed task is always 100%.
  if (task.status === 'COMPLETED') {
    vtodo.updatePropertyWithValue('status', 'COMPLETED')
    vtodo.updatePropertyWithValue('percent-complete', 100)
    vtodo.updatePropertyWithValue(
      'completed',
      ICAL.Time.fromJSDate(task.completedAt ?? new Date(), true)
    )
  } else {
    vtodo.updatePropertyWithValue(
      'status',
      task.status === 'IN-PROCESS' || task.status === 'CANCELLED' ? task.status : 'NEEDS-ACTION'
    )
    vtodo.removeProperty('completed')
    vtodo.updatePropertyWithValue('percent-complete', normalizePercent(task.percentComplete))
  }

  if (vtodo.getFirstProperty('last-modified')) {
    vtodo.updatePropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true))
  }

  return comp.toString()
}

// ---------- editing a recurring series ----------

/** Shift a date or date-time by `ms`, keeping its zone and DATE-ness. */
function shiftTime(t: ICAL.Time, ms: number): ICAL.Time {
  const c = t.clone()
  if (t.isDate) {
    c.adjust(Math.round(ms / 86_400_000), 0, 0, 0)
  } else {
    c.adjust(0, 0, 0, Math.round(ms / 1000))
  }
  return c
}

/** Title, description and location: the fields this app owns on a VEVENT. */
function applyEditableFields(vevent: ICAL.Component, fields: SeriesFields): void {
  vevent.updatePropertyWithValue('summary', fields.title)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
  for (const [name, value] of [
    ['description', fields.description],
    ['location', fields.location]
  ] as const) {
    if (value) vevent.updatePropertyWithValue(name, value)
    else vevent.removeProperty(name)
  }
}

/** Write DTSTART/DTEND for an absolute start and end, zone and all-day aware. */
function applyAbsoluteTimes(
  comp: ICAL.Component,
  vevent: ICAL.Component,
  fields: SeriesFields
): void {
  const zone = fields.allDay ? '' : userTimeZone()
  const usesZone = zone !== '' && zone !== 'UTC'
  vevent.removeProperty('duration')
  if (fields.allDay) {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromDateString(localDateStamp(fields.start)))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromDateString(localDateStamp(fields.end)))
  } else if (usesZone) {
    ensureVTimeZone(comp, zone)
    setDateProperty(
      vevent,
      'dtstart',
      floatingTime(localCompact(zone, fields.start.getTime())),
      zone
    )
    setDateProperty(vevent, 'dtend', floatingTime(localCompact(zone, fields.end.getTime())), zone)
  } else {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromJSDate(fields.start, true))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromJSDate(fields.end, true))
  }
}

/** TZID parameter of a date property, when it has one. */
function tzidOf(prop: ICAL.Property | null | undefined): string | null {
  const raw = prop?.getParameter('tzid')
  return typeof raw === 'string' && raw ? raw : null
}

/** Instances the rule yields strictly before `cutoff`, capped for safety. */
function countInstancesBefore(recur: ICAL.Recur, start: ICAL.Time, cutoff: Date): number {
  const it = recur.iterator(start)
  let used = 0
  for (let i = 0; i < 10000; i++) {
    const next = it.next()
    if (!next) break
    if (next.toJSDate().getTime() >= cutoff.getTime()) break
    used++
  }
  return used
}

export interface SeriesFields {
  title: string
  description?: string
  location?: string
  start: Date
  end: Date
  allDay: boolean
  rrule?: string
}

/**
 * Apply an edit made on one occurrence to its series.
 *
 * `originalStart` is the start of the occurrence as it was loaded. The series
 * master moves by the same offset the user moved the occurrence; its own
 * DTSTART is not replaced by the occurrence's. Writing the occurrence start
 * into the master (the previous behaviour) made the series begin at the
 * occurrence that was edited, so renaming the tenth meeting of a weekly
 * series erased the nine before it. EXDATEs and the RECURRENCE-IDs of
 * overrides move with the series so they keep pointing at their instances.
 *
 * Times keep their TZID: the previous code put a UTC value under the old
 * TZID parameter ("DTSTART;TZID=Europe/Madrid:20260302T090000Z"), which RFC
 * 5545 forbids and other parsers reject.
 */
export function patchSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  fields: SeriesFields,
  originalStart?: Date
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  applyEditableFields(vevent, fields)

  const startProp = vevent.getFirstProperty('dtstart')
  const masterStart = startProp?.getFirstValue() as ICAL.Time | undefined
  if (startProp && masterStart) {
    const from = originalStart ?? masterStart.toJSDate()
    const delta = fields.start.getTime() - from.getTime()
    const duration = fields.end.getTime() - fields.start.getTime()
    const masterEnd = new ICAL.Event(vevent).endDate
    const oldDuration = masterEnd
      ? masterEnd.toJSDate().getTime() - masterStart.toJSDate().getTime()
      : duration

    if (fields.allDay !== masterStart.isDate) {
      // Switching between all-day and timed: rewrite both dates, as a single
      // event edit does. EXDATEs of the old kind can no longer match, so they
      // go with it.
      const newStart = new Date(masterStart.toJSDate().getTime() + delta)
      const newEnd = new Date(newStart.getTime() + duration)
      const zone = fields.allDay ? '' : userTimeZone()
      const usesZone = zone !== '' && zone !== 'UTC'
      vevent.removeProperty('duration')
      vevent.removeAllProperties('exdate')
      if (fields.allDay) {
        setDateProperty(vevent, 'dtstart', ICAL.Time.fromDateString(localDateStamp(newStart)))
        setDateProperty(vevent, 'dtend', ICAL.Time.fromDateString(localDateStamp(newEnd)))
      } else if (usesZone) {
        ensureVTimeZone(comp, zone)
        setDateProperty(
          vevent,
          'dtstart',
          floatingTime(localCompact(zone, newStart.getTime())),
          zone
        )
        setDateProperty(vevent, 'dtend', floatingTime(localCompact(zone, newEnd.getTime())), zone)
      } else {
        setDateProperty(vevent, 'dtstart', ICAL.Time.fromJSDate(newStart, true))
        setDateProperty(vevent, 'dtend', ICAL.Time.fromJSDate(newEnd, true))
      }
    } else if (delta !== 0 || duration !== oldDuration) {
      const newStart = shiftTime(masterStart, delta)
      startProp.setValue(newStart) // keeps TZID / VALUE=DATE
      const endProp = vevent.getFirstProperty('dtend')
      if (endProp) {
        endProp.setValue(shiftTime(newStart, duration))
      } else if (vevent.getFirstProperty('duration')) {
        vevent.updatePropertyWithValue(
          'duration',
          ICAL.Duration.fromSeconds(Math.round(duration / 1000))
        )
      }
      if (delta !== 0) {
        for (const ex of vevent.getAllProperties('exdate')) {
          ex.setValues(ex.getValues().map((v: ICAL.Time) => shiftTime(v, delta)))
        }
        for (const override of comp.getAllSubcomponents('vevent')) {
          const rid = override.getFirstProperty('recurrence-id')
          if (
            rid &&
            override.getFirstPropertyValue('uid') === vevent.getFirstPropertyValue('uid')
          ) {
            rid.setValue(shiftTime(rid.getFirstValue() as ICAL.Time, delta))
          }
        }
      }
    }
  }

  if (fields.rrule) {
    vevent.updatePropertyWithValue('rrule', ICAL.Recur.fromString(fields.rrule))
  } else if (fields.rrule === '') {
    vevent.removeProperty('rrule')
  }
  if (vevent.getFirstProperty('last-modified')) {
    vevent.updatePropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true))
  }
  return comp.toString()
}

/**
 * Remove one occurrence from a series: an EXDATE on the master for the
 * occurrence's original start (its RECURRENCE-ID, not where it was moved to)
 * and, if the occurrence had been edited, its override VEVENT. Keying the
 * EXDATE on the moved start (the previous behaviour) left a moved occurrence
 * in place and wrote an EXDATE matching no instance.
 */
export function excludeOccurrenceIcs(
  existingIcs: string,
  seriesUid: string,
  recurrenceId: Date,
  allDay: boolean
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  const uid = vevent.getFirstPropertyValue('uid')

  for (const override of comp.getAllSubcomponents('vevent')) {
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override.getFirstPropertyValue('uid') !== uid) continue
    const same =
      rid.isDate || allDay
        ? localDateStamp(rid.toJSDate()) === localDateStamp(recurrenceId)
        : rid.toJSDate().getTime() === recurrenceId.getTime()
    if (same) comp.removeSubcomponent(override)
  }

  const exdate = allDay
    ? ICAL.Time.fromDateString(localDateStamp(recurrenceId))
    : ICAL.Time.fromJSDate(recurrenceId, true)
  vevent.addPropertyWithValue('exdate', exdate)
  return comp.toString()
}

/**
 * Truncate a series so it ends before `cutoff`, an occurrence's
 * RECURRENCE-ID (not where it was moved to).
 *
 * The rule gets an UNTIL just before the cut and its COUNT is dropped: the
 * resulting instance set is the same, and UNTIL is what says "stop here".
 * `UNTIL` is UTC for a date-time series and a DATE for an all-day one, as RFC
 * 5545 requires. Overrides, EXDATEs and RDATEs at or after the cut no longer
 * describe anything and go with it.
 *
 * Returns null when the cut is the first instance: nothing would remain, so
 * the caller deletes the whole object instead.
 */
export function truncateSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  cutoff: Date
): string | null {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  const masterStart = vevent.getFirstProperty('dtstart')?.getFirstValue() as ICAL.Time | undefined
  if (!masterStart || cutoff.getTime() <= masterStart.toJSDate().getTime()) return null
  // UNTIL must have the same kind as the series' DTSTART, whatever the event
  // being edited says: an all-day series is truncated with a DATE.
  const allDay = masterStart.isDate

  const before = (t: ICAL.Time) => t.toJSDate().getTime() < cutoff.getTime()

  const rrule = vevent.getFirstProperty('rrule')
  if (rrule) {
    const recur = rrule.getFirstValue() as ICAL.Recur
    recur.count = null
    recur.until = allDay
      ? ICAL.Time.fromDateString(localDateStamp(new Date(cutoff.getTime() - 86_400_000)))
      : ICAL.Time.fromJSDate(new Date(cutoff.getTime() - 1000), true)
    vevent.updatePropertyWithValue('rrule', recur)
  }

  // EXDATEs are leaves of the rule; those at or after the cut vanished with it.
  // RDATEs after the cut would reintroduce instances the user just removed.
  for (const name of ['exdate', 'rdate'] as const) {
    const kept: { time: ICAL.Time; tzid: string | null }[] = []
    for (const prop of vevent.getAllProperties(name)) {
      const rawTzid = prop.getParameter('tzid')
      const tzid = typeof rawTzid === 'string' ? rawTzid : null
      for (const time of prop.getValues() as ICAL.Time[]) {
        if (before(time)) kept.push({ time, tzid })
      }
    }
    // ical.js has no per-property removal, and rebuilding the values with
    // addPropertyWithValue drops the TZID parameter (a floating EXDATE means
    // local time, not the series' zone), so the parameter travels with them.
    vevent.removeAllProperties(name)
    const byZone = new Map<string | null, ICAL.Time[]>()
    for (const { time, tzid } of kept) {
      const key = tzid
      byZone.set(key, [...(byZone.get(key) ?? []), time])
    }
    for (const [tzid, times] of byZone) {
      const prop = new ICAL.Property(name, vevent)
      prop.setValues(times)
      if (tzid) prop.setParameter('tzid', tzid)
      vevent.addProperty(prop)
    }
  }

  const uid = vevent.getFirstPropertyValue('uid')
  for (const override of comp.getAllSubcomponents('vevent')) {
    if (override === vevent) continue
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (rid && override.getFirstPropertyValue('uid') === uid && !before(rid)) {
      comp.removeSubcomponent(override)
    }
  }
  return comp.toString()
}

/**
 * Write an edit that applies to one event of a series only, as an override
 * VEVENT keyed by the event's RECURRENCE-ID (its slot in the rule, not where
 * it is currently displayed). The series master is left untouched, and an
 * override that already existed for that slot is replaced.
 */
export function overrideInstanceIcs(
  existingIcs: string,
  seriesUid: string,
  recurrenceId: Date,
  fields: SeriesFields
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const master = editableEvent(comp, seriesUid)
  if (!master) throw new Error('No VEVENT found in calendar data')
  const masterStart = master.getFirstProperty('dtstart')
  const uid = master.getFirstPropertyValue('uid') as string

  for (const override of comp.getAllSubcomponents('vevent')) {
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override === master) continue
    const same = rid.isDate
      ? localDateStamp(rid.toJSDate()) === localDateStamp(recurrenceId)
      : rid.toJSDate().getTime() === recurrenceId.getTime()
    if (same) comp.removeSubcomponent(override)
  }

  const override = new ICAL.Component('vevent')
  override.updatePropertyWithValue('uid', uid)
  applyEditableFields(override, fields)
  applyAbsoluteTimes(comp, override, fields)

  const tzid = tzidOf(masterStart)
  const ridProp = new ICAL.Property('recurrence-id')
  if (masterStart?.getFirstValue() && (masterStart.getFirstValue() as ICAL.Time).isDate) {
    ridProp.setValue(ICAL.Time.fromDateString(localDateStamp(recurrenceId)))
  } else if (tzid) {
    ridProp.setValue(floatingTime(localCompact(tzid, recurrenceId.getTime())))
    ridProp.setParameter('tzid', tzid)
  } else {
    ridProp.setValue(ICAL.Time.fromJSDate(recurrenceId, true))
  }
  override.addProperty(ridProp)
  comp.addSubcomponent(override)
  return comp.toString()
}

export interface SplitSeries {
  /** The original object, cut before the event. Null when nothing remains. */
  truncated: string | null
  /** The new object with the remaining events. Null when there is no split. */
  created: string | null
}

/**
 * Split a series at `cutoff` (an event's RECURRENCE-ID) to apply an edit to
 * that event and the ones after it.
 *
 * The old object keeps what happened before the cut (truncateSeriesIcs). A new
 * object starts there under a new UID: its DTSTART is the old master moved by
 * the same offset the event was moved by, the rule keeps its UNTIL or drops
 * the COUNT instances already used, and the EXDATEs, RDATEs and overrides from
 * the cut on travel with it, shifted like the series. Cutting at the first
 * event leaves nothing behind, so the result is a plain series edit.
 */
export function splitSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  cutoff: Date,
  fields: SeriesFields,
  newUid: string
): SplitSeries {
  const truncated = truncateSeriesIcs(existingIcs, seriesUid, cutoff)
  if (truncated === null) return { truncated: null, created: null }

  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const master = editableEvent(comp, seriesUid)
  if (!master) throw new Error('No VEVENT found in calendar data')
  const startProp = master.getFirstProperty('dtstart')
  const masterStart = startProp?.getFirstValue() as ICAL.Time | undefined
  if (!masterStart) throw new Error('A recurring series needs a DTSTART')

  const uid = master.getFirstPropertyValue('uid') as string
  // The offset applied to the remaining series is the event's new start minus
  // its slot in the rule, so a rule that already had that event moved keeps
  // matching.
  const delta = fields.start.getTime() - cutoff.getTime()
  const duration = fields.end.getTime() - fields.start.getTime()

  const created = new ICAL.Component(['vcalendar', [], []])
  created.updatePropertyWithValue('version', '2.0')
  created.updatePropertyWithValue(
    'prodid',
    String(comp.getFirstPropertyValue('prodid') ?? '-//davcloud//EN')
  )
  for (const tz of comp.getAllSubcomponents('vtimezone')) created.addSubcomponent(tz)

  const next = new ICAL.Component('vevent')
  next.updatePropertyWithValue('uid', newUid)
  applyEditableFields(next, fields)
  if (fields.allDay !== masterStart.isDate) {
    applyAbsoluteTimes(created, next, fields)
  } else {
    // The new series starts at the event being edited (its slot plus the
    // offset), not at the old master's date: the events before the cut stay
    // in the original object.
    const tzid = tzidOf(startProp)
    const slot = masterStart.isDate
      ? ICAL.Time.fromDateString(localDateStamp(cutoff))
      : tzid
        ? floatingTime(localCompact(tzid, cutoff.getTime()))
        : ICAL.Time.fromJSDate(cutoff, true)
    const newStart = shiftTime(slot, delta)
    setDateProperty(next, 'dtstart', newStart, tzid)
    setDateProperty(next, 'dtend', shiftTime(newStart, duration))
  }

  const masterRule = master.getFirstProperty('rrule')?.getFirstValue() as ICAL.Recur | undefined
  const rule = fields.rrule ?? masterRule?.toString()
  if (rule) {
    const recur = ICAL.Recur.fromString(rule)
    // Only trim the part already lived when the pattern itself was not
    // changed: a new rule starts counting from the new DTSTART.
    if (masterRule && rule === masterRule.toString() && typeof recur.count === 'number') {
      const used = countInstancesBefore(masterRule, masterStart, cutoff)
      recur.count = Math.max(1, recur.count - used)
    }
    next.updatePropertyWithValue('rrule', recur)
  }

  const carryTimes = (name: 'exdate' | 'rdate') => {
    for (const prop of master.getAllProperties(name)) {
      const tzid = tzidOf(prop)
      const kept = (prop.getValues() as ICAL.Time[])
        .filter((t) => t.toJSDate().getTime() >= cutoff.getTime())
        .map((t) => shiftTime(t, delta))
      if (!kept.length) continue
      const np = new ICAL.Property(name, next)
      np.setValues(kept)
      if (tzid) np.setParameter('tzid', tzid)
      next.addProperty(np)
    }
  }
  carryTimes('exdate')
  carryTimes('rdate')
  created.addSubcomponent(next)

  for (const override of comp.getAllSubcomponents('vevent')) {
    if (override === master) continue
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override.getFirstPropertyValue('uid') !== uid) continue
    if (rid.toJSDate().getTime() < cutoff.getTime()) continue
    const moved = new ICAL.Component(override.toJSON())
    if (fields.allDay !== masterStart.isDate) {
      // The remaining series changed kind: an override of the old kind cannot
      // describe anything under the new one.
      continue
    }
    if (rid.toJSDate().getTime() === cutoff.getTime()) {
      // The event being edited is now the new series' DTSTART: its override
      // would be a second copy of the same instance.
      continue
    }
    moved.updatePropertyWithValue('uid', newUid)
    // The slot moves with the series; the time the user gave that event keeps
    // being its own (like any other edit of a single event).
    const movedRid = moved.getFirstProperty('recurrence-id')
    if (movedRid) movedRid.setValue(shiftTime(movedRid.getFirstValue() as ICAL.Time, delta))
    created.addSubcomponent(moved)
  }

  return { truncated, created: created.toString() }
}

// ---------- CalDAV client ----------

// URL of a new event resource inside a calendar collection. The name is
// percent-encoded so it always stays a single path segment of the collection.
/** The collection a resource belongs to: its href without the last segment. */
export function collectionOf(href: string): string {
  return href.replace(/[^/]*$/, '')
}

export function newEventHref(calendarHref: string, name: string): string {
  return `${calendarHref.replace(/\/$/, '')}/${encodeURIComponent(name)}.ics`
}

// UTC form a CalDAV time-range takes: YYYYMMDDTHHMMSSZ, no separators.
export function utcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
}

/**
 * The window to request for a visible range.
 *
 * Asking for exactly what is on screen makes every arrow click a round trip.
 * Padding to whole months with one month on each side means moving to the
 * previous or next month is already covered by what was fetched, which is what
 * makes the ctag cache in useCalendar worth having.
 */
export function paddedRange(from: Date, to: Date): { from: Date; to: Date } {
  // `to` is exclusive, so the first of its own month plus one already covers
  // the whole month it reaches into, and one more month beyond that.
  return {
    from: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 1)),
    to: new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() + 1, 1))
  }
}

// Resolve an href from a multistatus response against `base` and accept it
// only if it lies inside `scope` (same origin, path below the scope path).
// A server or intermediary must not be able to point later requests — which
// carry the Basic app token — at another host or an unrelated path.
export function resolveHref(href: string, base: string, scope: string): string | null {
  let url: URL
  try {
    url = new URL(href, base)
  } catch {
    return null
  }
  const scopeUrl = new URL(scope)
  if (url.origin !== scopeUrl.origin) return null
  if (!url.pathname.startsWith(scopeUrl.pathname)) return null
  // the URL parser has already collapsed dot segments; reject encoded ones it leaves alone
  if (/%2e%2e|%2f/i.test(url.pathname)) return null
  url.hash = ''
  return url.href
}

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

      const etag = getTagText(response, 'getetag').replace(/"/g, '')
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
    signal?: AbortSignal
  ): Promise<CalendarEvent[]> {
    const objects = await this.reportObjects(calendarHref, 'VEVENT', signal, { from, to })
    const events: CalendarEvent[] = []
    const budget = newExpansionBudget()
    for (const object of objects) {
      events.push(...parseEvents(object.icsData, object.href, object.etag, budget))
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
    signal?: AbortSignal
  ): Promise<CalendarEvent[]> {
    const trimmed = query.trim()
    if (!trimmed) return []

    const scope = calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`
    const byHref = new Map<string, CalendarEvent[]>()
    const budget = newExpansionBudget()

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
        if (byHref.has(href)) continue
        const icsData = getTagText(response, 'calendar-data')
        if (!icsData) continue
        const etag = getTagText(response, 'getetag').replace(/"/g, '')
        byHref.set(href, parseEvents(icsData, href, etag, budget))
      }
    }

    return Array.from(byHref.values()).flat()
  }

  // PUT: create or update an event; returns the new etag from the server.
  // No If-Match on PUT — Radicale ETag formats can differ between REPORT and PUT,
  // causing spurious 412s. If-Match is still used on DELETE where it matters most.
  async saveEvent(event: CalendarEvent): Promise<string | undefined> {
    const ics = buildIcs(event)
    // A new event never replaces an object that already sits at that name.
    const res = await this.request('PUT', event.calendarHref, ics, { 'If-None-Match': '*' })
    return res.headers.get('ETag')?.replace(/"/g, '') ?? undefined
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
    return res.headers.get('ETag')?.replace(/"/g, '') ?? undefined
  }

  // PUT: create a task; returns the new etag. A new task is always NEEDS-ACTION.
  async saveTask(task: CalendarTask): Promise<string | undefined> {
    const ics = buildTaskIcs(task)
    const res = await this.request('PUT', task.calendarHref, ics, { 'If-None-Match': '*' })
    return res.headers.get('ETag')?.replace(/"/g, '') ?? undefined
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
    return res.headers.get('ETag')?.replace(/"/g, '') ?? undefined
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
    return putRes.headers.get('ETag')?.replace(/"/g, '') ?? undefined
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
function conditionalWrite(etag: string | null): Record<string, string> {
  return etag ? { 'If-Match': etag } : {}
}
