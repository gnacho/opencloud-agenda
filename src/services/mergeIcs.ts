// Editing an existing calendar object in place. Everything this app does not
// model is carried over untouched, which is the whole reason this is a merge
// and not a rebuild from the event shape.

import ICAL from 'ical.js'
import { localCompact, userTimeZone } from '@/utils/timezone'
import { applyAttendees } from './attendees'
import type { CalendarEvent } from './calendarTypes'
import { buildIcs } from './eventIcs'
import { safeColor, safeRrule } from './icsEscape'
import { displayAlarm, modelledReminderMinutes } from './reminder'
import {
  editableEvent,
  ensureVTimeZone,
  floatingTime,
  localDateStamp,
  setDateProperty
} from './vevent'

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

  // The ternary cannot change the all-day path - that branch of the `if` below
  // writes DATE values through fromDateString and never reads `zone` - so #155
  // measured dropping the condition as an equivalent. It stays because it is
  // what `usesZone` means on the timed path, and because an all-day event
  // carrying a timezone is the bug this spells out.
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
