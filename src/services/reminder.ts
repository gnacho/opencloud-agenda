// VALARM, in both directions. The app models a reminder as one number of
// minutes before the start, while ICS allows far more than that, so reading
// one back has to decide whether an alarm is still something this UI can show.

// The reminder offsets the dialog offers, in minutes before the start
// (0 = at event time). A VALARM whose offset is outside this list is foreign:
// the app cannot model it, so it is preserved verbatim and shown in the dialog
// as "not editable here".

import ICAL from 'ical.js'
import type { CalendarEvent } from './calendarTypes'

const REMINDER_PRESETS: readonly number[] = [0, 10, 60, 1440]

// The preset offset a VALARM models, or undefined when the alarm is foreign.
// Only a DISPLAY alarm with a negative-or-zero relative trigger (related to
// the start) whose offset matches a preset is modelled. An absolute trigger
// (VALUE=DATE-TIME), another ACTION (AUDIO, EMAIL), RELATED=END or an offset
// outside the presets all count as foreign.
export function modelledReminderMinutes(alarm: ICAL.Component): number | undefined {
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
export function displayAlarm(minutes: number): ICAL.Component {
  const alarm = new ICAL.Component('valarm')
  alarm.updatePropertyWithValue('action', 'DISPLAY')
  alarm.updatePropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60))
  return alarm
}

// The reminder fields of a VEVENT: the first modelled preset alarm, plus a flag
// when any foreign alarm is present (so the dialog does not claim "no reminder"
// and silently overwrite it).
export function readReminder(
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
