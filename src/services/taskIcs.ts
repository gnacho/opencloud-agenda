// VTODO, read and written. Separate from the VEVENT path because the fields
// barely overlap: a task has a status, a priority and a percentage, and no end.

import ICAL from 'ical.js'
import { PRODID } from '@/constants'
import type { CalendarTask, TaskStatus } from './calendarTypes'
import { escapeIcs } from './icsEscape'
import { localDateStamp, setDateProperty, utcStamp } from './vevent'

/** Local date stamp YYYYMMDD (used for DUE;VALUE=DATE). */
function dateStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

/**
 * PRIORITY 1..9; 0 (RFC 5545 "undefined priority") and non-numbers are dropped.
 *
 * The `typeof` here and in normalizePercent below are belts, not tests waiting
 * to be written: measured in #159, ical.js coerces at the property level, so
 * `PRIORITY:high` and `PERCENT-COMPLETE:abc` both read back as the number 0 and
 * no ICS can make these branches fire. A `typeof` over a value that came
 * through ical.js is not the same guard as one over parsed JSON, where the
 * network decides what arrives.
 */
function normalizePriority(value: unknown): number | undefined {
  return typeof value === 'number' && value >= 1 && value <= 9 ? value : undefined
}

/**
 * PERCENT-COMPLETE clamped to 0..100; anything unparsable reads as 0.
 *
 * The `Number.isFinite` guard is a defence no caller reaches today, measured
 * rather than assumed (#256): ical.js types PERCENT-COMPLETE as an integer and
 * coerces `PERCENT-COMPLETE:half` to `0` before this sees it, and the only
 * other caller passes the literal 0 or 100. Kept because it is the one place a
 * NaN could enter the model - it compares false against everything, so a task
 * carrying it sorts unpredictably and renders as 'NaN%' - and the coercion it
 * relies on belongs to a dependency, pinned by a test in taskIcs.test.ts.
 */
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
