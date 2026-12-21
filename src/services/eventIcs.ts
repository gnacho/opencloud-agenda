// Building the ICS for an event this app owns, from nothing. The counterpart
// is mergeIcs, which edits one that already exists and must preserve what this
// app does not model.

import ICAL from 'ical.js'
import { PRODID } from '@/constants'
import { buildVTimeZone, localCompact, userTimeZone } from '@/utils/timezone'
import { attendeeProperty, organizerProperty } from './attendees'
import type { CalendarEvent } from './calendarTypes'
import { escapeIcs, safeColor, safeRrule } from './icsEscape'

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
  // The empty half of this test is a measured equivalent (#211): the zone is
  // only empty for an all-day event, which takes the VALUE=DATE arm regardless,
  // and buildVTimeZone('') returns no lines, so the flag's other use adds
  // nothing either. Kept because `usesZone` is read as "there is a zone to
  // write", and an empty string is not one.
  const usesZone = zone !== '' && zone !== 'UTC'

  const lines: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`]
  if (usesZone) lines.push(...buildVTimeZone(zone))
  lines.push(
    'BEGIN:VEVENT',
    // UID is a TEXT value (RFC 5545 §3.8.4.7). Escaping keeps a UID read from
    // foreign ICS data - which may contain a line break - from adding properties.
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
