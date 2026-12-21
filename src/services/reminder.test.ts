import { describe, it, expect, vi } from 'vitest'
import ICAL from 'ical.js'
import { buildIcs, mergeIcs, parseEvents, type CalendarEvent } from './caldav'

// Pin the device zone like mergeIcs.test.ts so the timed-event serialisation
// does not depend on the machine running the suite.
vi.mock('@/utils/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/timezone')>()
  return { ...actual, userTimeZone: () => 'Europe/Berlin' }
})

const href = 'https://cal.example.com/events/test.ics'

function ics(...lines: string[]): string {
  return lines.join('\r\n') + '\r\n'
}

// A single VEVENT carrying the given VALARM properties, or no alarm at all.
function withAlarm(...alarmLines: string[]): string {
  const body = alarmLines.length ? ['BEGIN:VALARM', ...alarmLines, 'END:VALARM'] : []
  return ics(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'BEGIN:VEVENT',
    'UID:evt-1',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260406T090000Z',
    'DTEND:20260406T100000Z',
    'SUMMARY:With reminder',
    ...body,
    'END:VEVENT',
    'END:VCALENDAR'
  )
}

function alarmsOf(icsText: string): ICAL.Component[] {
  const comp = new ICAL.Component(ICAL.parse(icsText))
  return comp.getFirstSubcomponent('vevent')!.getAllSubcomponents('valarm')
}

// 09:00 Berlin on 6 Apr 2026 (no DST at play for the fixtures).
function baseEvent(
  overrides: Partial<CalendarEvent> = {}
): Omit<CalendarEvent, 'calendarHref' | 'etag'> {
  return {
    uid: 'evt-1',
    title: 'With reminder',
    start: new Date(Date.UTC(2026, 3, 6, 7, 0)),
    end: new Date(Date.UTC(2026, 3, 6, 8, 0)),
    allDay: false,
    ...overrides
  }
}

describe('reading VALARM reminders (parseEvents)', () => {
  it.each([
    ['TRIGGER:-PT10M', 10],
    ['TRIGGER:-PT1H', 60],
    ['TRIGGER:-P1D', 1440],
    ['TRIGGER:PT0S', 0]
  ])('maps %s to %i minutes before start', (trigger, minutes) => {
    const [event] = parseEvents(withAlarm('ACTION:DISPLAY', trigger), href)
    expect(event.reminderMinutes).toBe(minutes)
    expect(event.foreignAlarm).toBeUndefined()
  })

  it('leaves an absolute trigger (VALUE=DATE-TIME) unmodelled', () => {
    const [event] = parseEvents(
      withAlarm('ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20260406T090000Z'),
      href
    )
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBe(true)
  })

  it('leaves a non-DISPLAY action (EMAIL) unmodelled', () => {
    const [event] = parseEvents(withAlarm('ACTION:EMAIL', 'TRIGGER:-PT10M'), href)
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBe(true)
  })

  it('leaves an end-relative trigger (RELATED=END) unmodelled', () => {
    const [event] = parseEvents(withAlarm('ACTION:DISPLAY', 'TRIGGER;RELATED=END:-PT10M'), href)
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBe(true)
  })

  it('leaves a non-preset offset unmodelled', () => {
    const [event] = parseEvents(withAlarm('ACTION:DISPLAY', 'TRIGGER:-PT15M'), href)
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBe(true)
  })

  it('leaves a trigger that fires after the start unmodelled', () => {
    // Issue #276: `if (seconds > 0) return undefined`. A reminder ten minutes
    // *after* the event is something other clients offer, and the flag is what
    // matters: foreign means the dialog must not claim "no reminder" and
    // overwrite it on the next save.
    //
    // The offset has to be one of the presets, measured: with `TRIGGER:PT15M`
    // this test passed against the guard removed, because 15 is not a preset
    // and the line below answered undefined anyway. +10 minutes is the input
    // that tells the two apart - without the guard it is read as *minus* ten
    // and the dialog shows a reminder the file does not have.
    const [event] = parseEvents(withAlarm('ACTION:DISPLAY', 'TRIGGER:PT10M'), href)
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBe(true)
  })

  it('keeps the first of two alarms it understands, not the last', () => {
    // Issue #276: the model holds one reminder, and which of the two it is was
    // pinned by nothing - a change that kept the last would have passed. The
    // first is the one the dialog shows, and mergeIcs then collapses the pair
    // onto it, so "first" is the answer the rest of the code already assumes.
    const [event] = parseEvents(
      ics(
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//test//EN',
        'BEGIN:VEVENT',
        'UID:evt-1',
        'DTSTAMP:20260101T000000Z',
        'DTSTART:20260406T090000Z',
        'DTEND:20260406T100000Z',
        'SUMMARY:Two reminders',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-PT10M',
        'END:VALARM',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-P1D',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR'
      ),
      href
    )

    expect(event.reminderMinutes).toBe(10)
    // Both are understood, so nothing foreign is reported and the dialog is free
    // to rewrite them.
    expect(event.foreignAlarm).toBeUndefined()
  })

  it('reports no reminder when the event has no alarm', () => {
    const [event] = parseEvents(withAlarm(), href)
    expect(event.reminderMinutes).toBeUndefined()
    expect(event.foreignAlarm).toBeUndefined()
  })
})

describe('writing VALARM reminders (buildIcs)', () => {
  it('writes a DISPLAY alarm for a preset', () => {
    const out = buildIcs(baseEvent({ reminderMinutes: 10 }))
    expect(out).toContain('BEGIN:VALARM')
    expect(out).toContain('ACTION:DISPLAY')
    expect(out).toContain('TRIGGER:-PT10M')
  })

  it('writes PT0S for a reminder at event time', () => {
    expect(buildIcs(baseEvent({ reminderMinutes: 0 }))).toContain('TRIGGER:PT0S')
  })

  it('writes no VALARM when no reminder is set', () => {
    expect(buildIcs(baseEvent())).not.toContain('VALARM')
  })
})

describe('mergeIcs reminder handling', () => {
  const withEmailAlarm = withAlarm('ACTION:EMAIL', 'TRIGGER:-PT1H', 'DESCRIPTION:Mail me')

  it('preserves a foreign EMAIL alarm when no reminder is chosen', () => {
    const merged = mergeIcs(withEmailAlarm, baseEvent())
    expect(merged).toContain('ACTION:EMAIL')
    expect(merged).not.toContain('ACTION:DISPLAY')
  })

  it('keeps the foreign alarm when a preset is chosen alongside it', () => {
    const merged = mergeIcs(withEmailAlarm, baseEvent({ reminderMinutes: 60 }))
    expect(merged).toContain('ACTION:EMAIL')
    expect(merged).toContain('ACTION:DISPLAY')
    expect(merged).toContain('TRIGGER:-PT1H')
  })

  it('adds a DISPLAY alarm when a preset is chosen on a bare event', () => {
    const merged = mergeIcs(withAlarm(), baseEvent({ reminderMinutes: 1440 }))
    expect(merged).toContain('ACTION:DISPLAY')
    expect(merged).toContain('TRIGGER:-P1D')
  })

  it('removes the owned alarm when "no reminder" is chosen', () => {
    const merged = mergeIcs(withAlarm('ACTION:DISPLAY', 'TRIGGER:-PT10M'), baseEvent())
    expect(merged).not.toContain('VALARM')
  })

  it('changes the preset without duplicating the alarm', () => {
    const merged = mergeIcs(
      withAlarm('ACTION:DISPLAY', 'TRIGGER:-PT10M'),
      baseEvent({ reminderMinutes: 60 })
    )
    const alarms = alarmsOf(merged)
    expect(alarms).toHaveLength(1)
    expect(String(alarms[0].getFirstPropertyValue('trigger'))).toBe('-PT1H')
  })

  it('collapses two owned alarms into the one it keeps', () => {
    // Another client can leave more than one preset DISPLAY alarm. The merge
    // keeps the first and drops the rest, and the test above cannot see that
    // because it starts from one - measured in #155: deleting the loop that
    // removes the others passed the whole suite. Without it the alarms pile up
    // on every save and the event fires twice.
    const twoOwned = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:evt-1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260406T090000Z',
      'DTEND:20260406T100000Z',
      'SUMMARY:With two reminders',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT10M',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT1H',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    )

    const alarms = alarmsOf(mergeIcs(twoOwned, baseEvent({ reminderMinutes: 1440 })))
    expect(alarms).toHaveLength(1)
    expect(String(alarms[0].getFirstPropertyValue('trigger'))).toBe('-P1D')
  })

  it('keeps the alarm DESCRIPTION when the preset is unchanged', () => {
    const merged = mergeIcs(
      withAlarm('ACTION:DISPLAY', 'TRIGGER:-PT10M', 'DESCRIPTION:Recordatorio'),
      baseEvent({ reminderMinutes: 10 })
    )
    const alarms = alarmsOf(merged)
    expect(alarms).toHaveLength(1)
    expect(String(alarms[0].getFirstPropertyValue('description'))).toBe('Recordatorio')
  })

  it('round-trips a preset reminder through parse -> build -> parse', () => {
    const [parsed] = parseEvents(withAlarm('ACTION:DISPLAY', 'TRIGGER:-PT1H'), href)
    expect(parsed.reminderMinutes).toBe(60)
    const rebuilt = buildIcs({
      uid: parsed.uid,
      title: parsed.title,
      start: parsed.start,
      end: parsed.end,
      allDay: parsed.allDay,
      reminderMinutes: parsed.reminderMinutes
    })
    expect(rebuilt).toContain('TRIGGER:-PT1H')
    const [again] = parseEvents(rebuilt, href)
    expect(again.reminderMinutes).toBe(60)
  })
})
