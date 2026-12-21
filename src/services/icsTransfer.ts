import ICAL from 'ical.js'
import { PRODID } from '@/constants'

/**
 * Splitting and joining calendar objects, kept free of any HTTP so it can be
 * tested on its own.
 *
 * A CalDAV collection stores one object per UID, and a `.ics` file exported by
 * another application holds all of them in a single VCALENDAR. Moving between
 * the two shapes is the whole of import and export.
 */

export interface CalendarObject {
  /** The UID shared by the master event and its RECURRENCE-ID overrides. */
  uid: string
  /** A complete VCALENDAR holding that UID and the time zones it refers to. */
  ics: string
}

export interface SplitResult {
  objects: CalendarObject[]
  /** VEVENTs that had to be skipped, with the reason, so the UI can say so. */
  skipped: Array<{ reason: string; summary?: string }>
}

/**
 * A detached copy of a component.
 *
 * ICAL.Component.addSubcomponent() re-parents what it is given, which breaks
 * both callers here: adding the same VTIMEZONE to two objects would move it
 * out of the first, and iterating a parent's subcomponent list while adding
 * from it mutates the list being walked, so every second entry is skipped
 * (a VTODO next to a VEVENT simply vanished). Nothing is added uncopied.
 */
function cloneComponent(comp: ICAL.Component): ICAL.Component {
  return new ICAL.Component(structuredClone(comp.toJSON()))
}

function tzidsUsedBy(vevent: ICAL.Component): Set<string> {
  const ids = new Set<string>()
  for (const prop of vevent.getAllProperties()) {
    const tzid = prop.getParameter('tzid')
    if (typeof tzid === 'string' && tzid) ids.add(tzid)
  }
  return ids
}

/**
 * Split an iCalendar file into one VCALENDAR per UID.
 *
 * Overrides (VEVENTs with RECURRENCE-ID) stay with their master, because a
 * CalDAV server expects every component of a series in the same object.
 * VTIMEZONEs are copied into each object that refers to them: a time zone that
 * stayed behind in the source file would leave the event floating.
 */
export function splitCalendarObjects(ics: string): SplitResult {
  let root: ICAL.Component
  try {
    root = new ICAL.Component(ICAL.parse(ics))
  } catch (e) {
    // The `String(e)` arm is unreachable, measured for #272: everything ical.js
    // throws derives from Error - its parser raises ParserError, and the only
    // other classes it ever constructs for a throw are Error, TypeError and
    // InvalidRecurrenceRuleError. Kept because the alternative is a message
    // reading "[object Object]" to whoever ships the next version of it.
    throw new Error(`Not a valid iCalendar file: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (root.name !== 'vcalendar') throw new Error('Not a valid iCalendar file: no VCALENDAR found')

  const timezones = new Map<string, ICAL.Component>()
  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid')
    // A VTIMEZONE with no TZID is legal input, and indexing it under an empty
    // key would change nothing: `tzidsUsedBy` only ever returns truthy ids, so
    // the empty key is never looked up and the component is dropped either way.
    // Measured as an equivalent in #163 and again in #272 - the branch is now
    // taken by a test, and removing the check still fails nothing. The check
    // stays because a zone that cannot be named cannot be asked for.
    if (typeof tzid === 'string' && tzid) timezones.set(tzid, vtz)
  }

  const byUid = new Map<string, ICAL.Component[]>()
  const skipped: SplitResult['skipped'] = []
  for (const vevent of root.getAllSubcomponents('vevent')) {
    const uid = vevent.getFirstPropertyValue('uid')
    const summary = vevent.getFirstPropertyValue('summary')
    if (typeof uid !== 'string' || !uid) {
      // Inventing a UID would turn re-importing the same file into duplicates,
      // so an event without one is reported instead of guessed at.
      skipped.push({
        reason: 'missing UID',
        summary: typeof summary === 'string' ? summary : undefined
      })
      continue
    }
    if (!vevent.getFirstPropertyValue('dtstart')) {
      skipped.push({
        reason: 'missing DTSTART',
        summary: typeof summary === 'string' ? summary : undefined
      })
      continue
    }
    const list = byUid.get(uid)
    if (list) list.push(vevent)
    else byUid.set(uid, [vevent])
  }

  const objects: CalendarObject[] = []
  for (const [uid, vevents] of byUid) {
    const out = new ICAL.Component('vcalendar')
    out.updatePropertyWithValue('version', '2.0')
    out.updatePropertyWithValue('prodid', PRODID)
    const needed = new Set<string>()
    for (const vevent of vevents) for (const id of tzidsUsedBy(vevent)) needed.add(id)
    for (const id of needed) {
      const vtz = timezones.get(id)
      if (vtz) out.addSubcomponent(cloneComponent(vtz))
    }
    // Master first, overrides after: readable, and it matches what every
    // other client writes.
    const masters = vevents.filter((v) => !v.getFirstPropertyValue('recurrence-id'))
    const overrides = vevents.filter((v) => v.getFirstPropertyValue('recurrence-id'))
    for (const vevent of [...masters, ...overrides]) out.addSubcomponent(cloneComponent(vevent))
    objects.push({ uid, ics: out.toString() })
  }

  return { objects, skipped }
}

/**
 * Join calendar objects into one iCalendar file.
 *
 * Each object carries its own VTIMEZONEs, so the same zone arrives many times
 * and is written once, keyed by TZID. Anything that is not a VEVENT or a
 * VTIMEZONE (VTODO, VJOURNAL, a VALARM inside its event) is copied through
 * untouched: an export that dropped it would not round-trip.
 */
export function joinCalendarObjects(icsList: string[]): string {
  const out = new ICAL.Component('vcalendar')
  out.updatePropertyWithValue('version', '2.0')
  out.updatePropertyWithValue('prodid', PRODID)

  const seenTzids = new Set<string>()
  for (const ics of icsList) {
    let comp: ICAL.Component
    try {
      comp = new ICAL.Component(ICAL.parse(ics))
    } catch {
      // One unreadable object must not take the whole export with it.
      continue
    }
    for (const sub of comp.getAllSubcomponents()) {
      if (sub.name === 'vtimezone') {
        const tzid = sub.getFirstPropertyValue('tzid')
        // A zone with no TZID cannot be compared to another: two of them may
        // describe different offsets, so each is copied through rather than
        // merged, and an export that loses a block is worse than one that
        // repeats it. The empty key and the two guards reading it are one
        // decision, not three - measured for #272, each guard alone survives
        // being removed and the two together do not, because `''` is falsy on
        // the way in and on the way out alike. What a test can break is the
        // fallback itself: naming anonymous zones anything constant merges
        // them, and that is the mutant this is pinned by.
        const key = typeof tzid === 'string' ? tzid : ''
        if (key && seenTzids.has(key)) continue
        if (key) seenTzids.add(key)
      }
      out.addSubcomponent(cloneComponent(sub))
    }
  }

  return out.toString()
}

/** Count the events an exported file holds, for the message shown to the user. */
export function countEvents(ics: string): number {
  try {
    return new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent').length
  } catch {
    return 0
  }
}

/**
 * A file name for an exported calendar.
 *
 * Only characters that are safe in a download name survive, and the result is
 * never empty, because a browser given an empty name saves "download".
 */
export function exportFileName(displayName: string): string {
  const slug = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `${slug || 'calendar'}.ics`
}
