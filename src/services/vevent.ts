// The ical.js plumbing shared by everything that edits a calendar object:
// finding the VEVENT an edit applies to, writing a time into a property with
// the right timezone, and the stamp formats a CalDAV request uses.

import ICAL from 'ical.js'
import { buildVTimeZone } from '@/utils/timezone'

/** The VEVENT an edit refers to: the series master, never an override. */
export function editableEvent(comp: ICAL.Component, uid: string): ICAL.Component | undefined {
  const vevents = comp.getAllSubcomponents('vevent')
  const master = vevents.filter((v) => !v.getFirstPropertyValue('recurrence-id'))
  return master.find((v) => v.getFirstPropertyValue('uid') === uid) ?? master[0] ?? vevents[0]
}

/** Floating ICAL.Time from a compact wall-clock stamp (YYYYMMDDTHHMMSS). */
export function floatingTime(stamp: string): ICAL.Time {
  return ICAL.Time.fromDateTimeString(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T` +
      `${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}`
  )
}

export function localDateStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// Replacing the property (instead of updating its value) also drops a stale
// TZID or VALUE parameter when the event switches between timed all-day and
// between zones.
export function setDateProperty(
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
export function ensureVTimeZone(comp: ICAL.Component, zone: string): void {
  const defined = comp
    .getAllSubcomponents('vtimezone')
    .some((tz) => tz.getFirstPropertyValue('tzid') === zone)
  if (defined) return
  const lines = buildVTimeZone(zone)
  // A measured equivalent (#211): parsing an empty VCALENDAR neither throws nor
  // yields a subcomponent, so without this the loop below simply adds nothing.
  // Kept as the cheaper way to say that an unknown zone is not an error.
  if (lines.length === 0) return
  const wrapper = ICAL.parse(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n'))
  for (const tz of new ICAL.Component(wrapper).getAllSubcomponents('vtimezone')) {
    comp.addSubcomponent(tz)
  }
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
export function paddedRange(
  from: Date,
  to: Date
): { from: Date; to: Date; focus: { from: Date; to: Date } } {
  // `to` is exclusive, so the first of its own month plus one already covers
  // the whole month it reaches into, and one more month beyond that.
  return {
    from: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 1)),
    to: new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() + 1, 1)),
    // The range it was asked for, carried along with the padded one: the
    // expansion needs to know which part of what it is given is padding, or it
    // spends a series' occurrence cap there and leaves these days empty (#122).
    focus: { from, to }
  }
}
