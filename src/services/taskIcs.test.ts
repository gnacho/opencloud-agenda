import { describe, it, expect, vi } from 'vitest'
import ICAL from 'ical.js'
import { parseTasks, buildTaskIcs, mergeTaskIcs, type CalendarTask } from './caldav'

const href = 'https://cal.example.com/tasks/t1.ics'

function ics(...lines: string[]): string {
  return lines.join('\r\n') + '\r\n'
}

// Local calendar parts, so DATE (all-day) assertions do not depend on the zone
// (vitest pins TZ to Europe/Berlin, where midnight is 23:00Z the day before).
function localParts(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function baseTask(
  overrides: Partial<CalendarTask> = {}
): Omit<CalendarTask, 'calendarHref' | 'etag'> {
  return {
    uid: 'task-1',
    title: 'Write report',
    status: 'NEEDS-ACTION',
    percentComplete: 0,
    ...overrides
  }
}

describe('parseTasks', () => {
  it('returns [] for invalid ICS', () => {
    expect(parseTasks('not ics data', href)).toEqual([])
  })

  it('parses a complete VTODO with every field', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//test//EN',
      'BEGIN:VTODO',
      'UID:task-1',
      'SUMMARY:Write report',
      'DESCRIPTION:Do it',
      'DUE;VALUE=DATE:20261220',
      'STATUS:IN-PROCESS',
      'PERCENT-COMPLETE:30',
      'PRIORITY:1',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const [task] = parseTasks(raw, href, 'etag-abc')
    expect(task.uid).toBe('task-1')
    expect(task.title).toBe('Write report')
    expect(task.description).toBe('Do it')
    expect(localParts(task.due!)).toBe('2026-12-20')
    expect(task.status).toBe('IN-PROCESS')
    expect(task.percentComplete).toBe(30)
    expect(task.priority).toBe(1)
    expect(task.completedAt).toBeUndefined()
    expect(task.calendarHref).toBe(href)
    expect(task.etag).toBe('etag-abc')
  })

  it('defaults to NEEDS-ACTION and 0% when status and percent are absent', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:t',
      'SUMMARY:Plain',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const [task] = parseTasks(raw, href)
    expect(task.status).toBe('NEEDS-ACTION')
    expect(task.percentComplete).toBe(0)
    expect(task.priority).toBeUndefined()
  })

  it('reads a completed task with its COMPLETED instant and 100%', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:t',
      'SUMMARY:Done',
      'STATUS:COMPLETED',
      'PERCENT-COMPLETE:100',
      'COMPLETED:20261220T100000Z',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const [task] = parseTasks(raw, href)
    expect(task.status).toBe('COMPLETED')
    expect(task.percentComplete).toBe(100)
    expect(task.completedAt?.toISOString()).toBe('2026-12-20T10:00:00.000Z')
  })

  it('drops priority 0 and clamps out-of-range percent', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:t',
      'SUMMARY:Weird',
      'PRIORITY:0',
      'PERCENT-COMPLETE:150',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const [task] = parseTasks(raw, href)
    expect(task.priority).toBeUndefined()
    expect(task.percentComplete).toBe(100)
  })

  // Issue #79: the valid range was pinned at the bottom (PRIORITY:0 above) and
  // open at the top, so narrowing it to 1..8 passed the whole suite.
  it.each([
    ['1', 1],
    ['5', 5],
    ['9', 9],
    ['10', undefined],
    ['-1', undefined],
    ['high', undefined]
  ])('reads PRIORITY:%s as %s', (written, expected) => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:t',
      'SUMMARY:Ranged',
      `PRIORITY:${written}`,
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const [task] = parseTasks(raw, href)
    expect(task.priority).toBe(expected)
  })

  it('only reads VTODO, ignoring VEVENT in the same object', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:evt',
      'SUMMARY:Meeting',
      'DTSTART:20261220T090000Z',
      'DTEND:20261220T100000Z',
      'END:VEVENT',
      'BEGIN:VTODO',
      'UID:t',
      'SUMMARY:Task',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const tasks = parseTasks(raw, href)
    expect(tasks).toHaveLength(1)
    expect(tasks[0].title).toBe('Task')
  })
})

describe('buildTaskIcs', () => {
  function lines(task: Omit<CalendarTask, 'calendarHref' | 'etag'>): string[] {
    return buildTaskIcs(task).split('\r\n').filter(Boolean)
  }

  it('wraps in VCALENDAR and VTODO and escapes the summary', () => {
    const out = lines(baseTask({ title: 'A;B,C' }))
    expect(out[0]).toBe('BEGIN:VCALENDAR')
    expect(out).toContain('BEGIN:VTODO')
    expect(out).toContain('END:VTODO')
    expect(out).toContain('SUMMARY:A\\;B\\,C')
    expect(out.at(-1)).toBe('END:VCALENDAR')
  })

  it('writes DUE as a date', () => {
    const out = lines(baseTask({ due: new Date(2026, 11, 20) }))
    expect(out).toContain('DUE;VALUE=DATE:20261220')
  })

  it('writes PRIORITY when set', () => {
    const out = lines(baseTask({ priority: 1 }))
    expect(out).toContain('PRIORITY:1')
  })

  it('writes no STATUS/PERCENT-COMPLETE/COMPLETED for a new NEEDS-ACTION task', () => {
    const out = lines(baseTask())
    expect(out.some((l) => l.startsWith('STATUS'))).toBe(false)
    expect(out.some((l) => l.startsWith('PERCENT-COMPLETE'))).toBe(false)
    expect(out.some((l) => l.startsWith('COMPLETED'))).toBe(false)
  })

  it('writes the completed triplet together (STATUS, COMPLETED, 100%)', () => {
    const out = lines(
      baseTask({
        status: 'COMPLETED',
        percentComplete: 100,
        completedAt: new Date('2026-12-20T10:00:00Z')
      })
    )
    expect(out).toContain('STATUS:COMPLETED')
    expect(out).toContain('PERCENT-COMPLETE:100')
    expect(out).toContain('COMPLETED:20261220T100000Z')
  })

  it('writes an in-progress status with its percent, without COMPLETED', () => {
    const out = lines(baseTask({ status: 'IN-PROCESS', percentComplete: 30 }))
    expect(out).toContain('STATUS:IN-PROCESS')
    expect(out).toContain('PERCENT-COMPLETE:30')
    expect(out.some((l) => l.startsWith('COMPLETED'))).toBe(false)
  })
})

describe('mergeTaskIcs', () => {
  const STORED = ics(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tasks.org//EN',
    'BEGIN:VTODO',
    'UID:task-1',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Old title',
    'DESCRIPTION:Set on the phone',
    'PRIORITY:5',
    'STATUS:NEEDS-ACTION',
    'PERCENT-COMPLETE:0',
    'X-CUSTOM-FLAG:yes',
    'CREATED:20251201T090000Z',
    'LAST-MODIFIED:20251202T090000Z',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT10M',
    'DESCRIPTION:Remind me',
    'END:VALARM',
    'END:VTODO',
    'END:VCALENDAR'
  )

  it('keeps alarms and foreign properties when the title changes', () => {
    const merged = mergeTaskIcs(STORED, baseTask({ title: 'New title' }))
    expect(merged).toContain('BEGIN:VALARM')
    expect(merged).toContain('TRIGGER:-PT10M')
    expect(merged).toContain('X-CUSTOM-FLAG:yes')

    const comp = new ICAL.Component(ICAL.parse(merged))
    const vtodo = comp.getFirstSubcomponent('vtodo')!
    expect(vtodo.getFirstPropertyValue('summary')).toBe('New title')
  })

  it('removes only the optional properties the model cleared', () => {
    const merged = mergeTaskIcs(
      STORED,
      baseTask({ description: undefined, priority: undefined, due: undefined })
    )
    const vtodo = new ICAL.Component(ICAL.parse(merged)).getFirstSubcomponent('vtodo')!
    expect(vtodo.getFirstProperty('description')).toBeNull()
    expect(vtodo.getFirstProperty('priority')).toBeNull()
    expect(vtodo.getFirstProperty('due')).toBeNull()
    expect(vtodo.getFirstProperty('status')).toBeDefined()
  })

  it('completing writes the consistent triplet', () => {
    const merged = mergeTaskIcs(
      STORED,
      baseTask({
        status: 'COMPLETED',
        percentComplete: 100,
        completedAt: new Date('2026-12-20T10:00:00Z')
      })
    )
    expect(merged).toContain('STATUS:COMPLETED')
    expect(merged).toContain('PERCENT-COMPLETE:100')
    expect(merged).toContain('COMPLETED:20261220T100000Z')
    // Re-parse: the written object must read back as completed, or other
    // clients disagree with this one about whether the task is done.
    const [task] = parseTasks(merged, href)
    expect(task.status).toBe('COMPLETED')
    expect(task.percentComplete).toBe(100)
    expect(task.completedAt).toBeDefined()
  })

  it('reopening drops COMPLETED and resets to NEEDS-ACTION at 0%', () => {
    const done = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:task-1',
      'SUMMARY:Done',
      'STATUS:COMPLETED',
      'PERCENT-COMPLETE:100',
      'COMPLETED:20261220T100000Z',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const merged = mergeTaskIcs(done, baseTask({ status: 'NEEDS-ACTION', percentComplete: 0 }))
    expect(merged).toContain('STATUS:NEEDS-ACTION')
    expect(merged).not.toContain('COMPLETED:')
    expect(merged).toContain('PERCENT-COMPLETE:0')

    const [task] = parseTasks(merged, href)
    expect(task.status).toBe('NEEDS-ACTION')
    expect(task.percentComplete).toBe(0)
    expect(task.completedAt).toBeUndefined()
  })

  it('falls back to a fresh object when the stored body cannot be parsed', () => {
    // Same race as its VEVENT twin in mergeIcs.test.ts: both sides stamp
    // DTSTAMP from the clock at second resolution, so the comparison held only
    // while the two calls landed inside one second (#164).
    vi.useFakeTimers()
    try {
      expect(mergeTaskIcs('not an icalendar body', baseTask())).toBe(buildTaskIcs(baseTask()))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('task round-trip', () => {
  it('parse(build(parse(x))) equals parse(x) for a task with every field', () => {
    const raw = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Tasks.org//EN',
      'BEGIN:VTODO',
      'UID:rt-1',
      'SUMMARY:Plan sprint',
      'DESCRIPTION:Agenda\\nNotes',
      'DUE;VALUE=DATE:20261224',
      'STATUS:IN-PROCESS',
      'PERCENT-COMPLETE:40',
      'PRIORITY:5',
      'DTSTAMP:20260101T000000Z',
      'END:VTODO',
      'END:VCALENDAR'
    )
    const parsed = parseTasks(raw, href)
    expect(parsed).toHaveLength(1)

    const again = parseTasks(buildTaskIcs(parsed[0]), href)
    expect(again).toHaveLength(1)
    expect(again[0].title).toBe(parsed[0].title)
    expect(again[0].description).toBe(parsed[0].description)
    expect(localParts(again[0].due!)).toBe(localParts(parsed[0].due!))
    expect(again[0].priority).toBe(parsed[0].priority)
    expect(again[0].status).toBe(parsed[0].status)
    expect(again[0].percentComplete).toBe(parsed[0].percentComplete)
  })
})
