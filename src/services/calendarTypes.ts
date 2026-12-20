// The shapes the rest of the app speaks in. Kept apart from the code that
// produces them so a component can name an event without pulling in ical.js.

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
