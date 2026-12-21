import { describe, expect, it, vi } from 'vitest'
import ICAL from 'ical.js'
import { buildIcs, mergeIcs, type CalendarEvent } from './caldav'

// The device zone decides how a timed event is written. Pin it so the
// assertions do not depend on the machine running the suite.
// Hoisted, so a test can move the device to another zone: a `ref` or a plain
// variable declared below would not exist yet when the factory runs.
const device = vi.hoisted(() => ({ zone: 'Europe/Berlin' }))
vi.mock('@/utils/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/timezone')>()
  return { ...actual, userTimeZone: () => device.zone }
})

function ics(...lines: string[]): string {
  return lines.join('\r\n') + '\r\n'
}

const STORED = ics(
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//KashCal//EN',
  'BEGIN:VEVENT',
  'UID:evt-1',
  'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=Europe/Berlin:20260324T100000',
  'DTEND;TZID=Europe/Berlin:20260324T110000',
  'SUMMARY:Old title',
  'DESCRIPTION:Set on the phone',
  'LOCATION:Office',
  'STATUS:CONFIRMED',
  'SEQUENCE:3',
  'CREATED:20251201T090000Z',
  'LAST-MODIFIED:20251202T090000Z',
  'CATEGORIES:Work',
  'X-CUSTOM-FLAG:yes',
  'ORGANIZER;CN=Ana:mailto:ana@example.org',
  'ATTENDEE;CN=Luis;PARTSTAT=ACCEPTED:mailto:luis@example.org',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'DESCRIPTION:Recordatorio',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR'
)

const BERLIN_VTIMEZONE = ics(
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'END:VTIMEZONE'
)

function baseEvent(
  overrides: Partial<CalendarEvent> = {}
): Omit<CalendarEvent, 'calendarHref' | 'etag'> {
  return {
    uid: 'evt-1',
    title: 'New title',
    // 10:00 in Berlin on 24 Mar 2026, before the DST switch.
    start: new Date(Date.UTC(2026, 2, 24, 9, 0)),
    end: new Date(Date.UTC(2026, 2, 24, 10, 0)),
    allDay: false,
    ...overrides
  }
}

function parse(icsText: string) {
  const comp = new ICAL.Component(ICAL.parse(icsText))
  return { comp, vevent: comp.getFirstSubcomponent('vevent')! }
}

// A valid series whose exception is listed FIRST. Nothing in the format says
// the master comes first, and "this Tuesday is an hour later" is an everyday
// thing, so the merge cannot rely on the order it arrives in.
const SERIES_WITH_EXCEPTION_FIRST = ics(
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:evt-1',
  'RECURRENCE-ID;TZID=Europe/Berlin:20260331T100000',
  'DTSTART;TZID=Europe/Berlin:20260331T110000',
  'DTEND;TZID=Europe/Berlin:20260331T120000',
  'SUMMARY:Moved instance',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-1',
  'DTSTART;TZID=Europe/Berlin:20260324T100000',
  'DTEND;TZID=Europe/Berlin:20260324T110000',
  'RRULE:FREQ=WEEKLY',
  'SUMMARY:Old series title',
  'END:VEVENT',
  'END:VCALENDAR'
)

describe('mergeIcs - which VEVENT an edit lands on', () => {
  // Measured in #155: `editableEvent` is three fallbacks deep and the first two
  // could both be removed without a test noticing. With either broken, renaming
  // the series rewrites the moved instance instead - the series keeps its old
  // title, the exception loses its own, and the user sees one week change and
  // the rest not.

  /** Every VEVENT of a merge result, as (recurrence-id, summary) pairs. */
  function summaries(out: string) {
    return new ICAL.Component(ICAL.parse(out))
      .getAllSubcomponents('vevent')
      .map((v) => [
        v.getFirstPropertyValue('recurrence-id') ? 'exception' : 'master',
        v.getFirstPropertyValue('summary')
      ])
  }

  it('edits the master, not the exception that happens to come first', () => {
    const out = mergeIcs(SERIES_WITH_EXCEPTION_FIRST, baseEvent({ title: 'Renamed series' }))

    expect(summaries(out)).toEqual([
      ['exception', 'Moved instance'],
      ['master', 'Renamed series']
    ])
  })

  it('edits the master of the uid it was given, not of another event in the file', () => {
    // Two unrelated events can share a file. The uid is what picks one, and
    // without it the first master in the file wins.
    const twoEvents = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:other-event',
      'DTSTART;TZID=Europe/Berlin:20260324T150000',
      'SUMMARY:Somebody else',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:evt-1',
      'DTSTART;TZID=Europe/Berlin:20260324T100000',
      'SUMMARY:Old title',
      'END:VEVENT',
      'END:VCALENDAR'
    )

    const out = mergeIcs(twoEvents, baseEvent({ title: 'Renamed' }))

    expect(summaries(out)).toEqual([
      ['master', 'Somebody else'],
      ['master', 'Renamed']
    ])
  })

  it('falls back to the only event there is when the file has no master', () => {
    // An orphaned exception - the instance without the series it belongs to.
    // Irregular, and it happens. Editing it in place keeps its RECURRENCE-ID
    // and whatever else it carries; rebuilding from the model, which is what
    // happens without the last fallback, would throw all of that away.
    const orphanException = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:evt-1',
      'RECURRENCE-ID;TZID=Europe/Berlin:20260331T100000',
      'DTSTART;TZID=Europe/Berlin:20260331T110000',
      'SUMMARY:Orphaned instance',
      'X-CUSTOM-FLAG:yes',
      'END:VEVENT',
      'END:VCALENDAR'
    )

    const out = mergeIcs(orphanException, baseEvent({ title: 'Renamed' }))

    expect(out).toContain('RECURRENCE-ID')
    expect(out).toContain('X-CUSTOM-FLAG:yes')
    expect(out).toContain('SUMMARY:Renamed')
  })

  it('does not invent a LAST-MODIFIED the stored event never had', () => {
    // The property is refreshed when it is there and not added when it is not:
    // writing fields the server did not have is how a client starts deciding
    // things for the server. Measured in #155 - forcing it on always passed.
    const noLastModified = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:evt-1',
      'DTSTART;TZID=Europe/Berlin:20260324T100000',
      'SUMMARY:Old title',
      'END:VEVENT',
      'END:VCALENDAR'
    )

    expect(mergeIcs(noLastModified, baseEvent())).not.toContain('LAST-MODIFIED')
    // And the counterpart, so the assertion above means something: the stored
    // body of the other tests does have one, and it is kept.
    expect(mergeIcs(STORED, baseEvent())).toContain('LAST-MODIFIED')
  })

  it('rebuilds from the model when the stored file holds no event at all', () => {
    // A file with only a VTODO parses fine and yields zero VEVENTs. The sibling
    // guard, for a body that cannot be parsed, has a test; this one did not.
    const noVevent = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:task-1',
      'SUMMARY:A task',
      'END:VTODO',
      'END:VCALENDAR'
    )

    const out = mergeIcs(noVevent, baseEvent({ title: 'Fresh' }))

    const vevents = new ICAL.Component(ICAL.parse(out)).getAllSubcomponents('vevent')
    expect(vevents).toHaveLength(1)
    expect(vevents[0].getFirstPropertyValue('summary')).toBe('Fresh')
  })
})

describe('mergeIcs', () => {
  it('keeps alarms, attendees and every foreign property when the title changes', () => {
    const merged = mergeIcs(STORED, baseEvent())

    expect(merged).toContain('BEGIN:VALARM')
    expect(merged).toContain('TRIGGER:-PT15M')
    expect(merged).toContain('ATTENDEE;CN=Luis;PARTSTAT=ACCEPTED:mailto:luis@example.org')
    expect(merged).toContain('ORGANIZER;CN=Ana:mailto:ana@example.org')
    expect(merged).toContain('STATUS:CONFIRMED')
    expect(merged).toContain('SEQUENCE:3')
    expect(merged).toContain('CATEGORIES:Work')
    expect(merged).toContain('X-CUSTOM-FLAG:yes')
    expect(merged).toContain('CREATED:20251201T090000Z')

    const { vevent } = parse(merged)
    expect(vevent.getFirstPropertyValue('summary')).toBe('New title')
    expect(vevent.getFirstPropertyValue('last-modified')).not.toBe('20251202T090000Z')
  })

  it('removes only the optional properties the model cleared', () => {
    const merged = mergeIcs(STORED, baseEvent({ description: undefined, location: undefined }))
    const { vevent } = parse(merged)

    expect(vevent.getFirstProperty('description')).toBeNull()
    expect(vevent.getFirstProperty('location')).toBeNull()
    // The alarm keeps its own DESCRIPTION.
    const alarm = vevent.getFirstSubcomponent('valarm')!
    expect(String(alarm.getFirstPropertyValue('description'))).toBe('Recordatorio')
    expect(vevent.getFirstProperty('status')).toBeDefined()
  })

  it('writes the optional properties the model gives it', () => {
    // Issue #276: the fixtures only ever cleared these, so the arm that writes
    // one had never run - no test had watched a description or a location
    // reaching an object this app saves, which is what typing either into the
    // dialog and pressing save does.
    const merged = mergeIcs(
      STORED,
      baseEvent({
        description: 'Bring the printed agenda',
        location: 'Room 4, second floor',
        color: '#ff8800',
        rrule: 'FREQ=WEEKLY;COUNT=5'
      })
    )
    const { vevent } = parse(merged)

    expect(vevent.getFirstPropertyValue('description')).toBe('Bring the printed agenda')
    expect(vevent.getFirstPropertyValue('location')).toBe('Room 4, second floor')
    expect(vevent.getFirstPropertyValue('color')).toBe('#ff8800')
    // The rule is written as a recurrence rather than as text, which is the arm
    // beside this one: as a string it would be quoted and no client could read
    // it back.
    expect(String(vevent.getFirstPropertyValue('rrule'))).toBe('FREQ=WEEKLY;COUNT=5')
    expect(merged).toContain('RRULE:FREQ=WEEKLY;COUNT=5')
    // Replaced, not appended beside what the phone had written. Counted on the
    // VEVENT rather than on the text: the VALARM has a DESCRIPTION of its own
    // and `^DESCRIPTION:` finds that too.
    expect(vevent.getAllProperties('description')).toHaveLength(1)
    expect(vevent.getAllProperties('location')).toHaveLength(1)
    expect(
      String(vevent.getFirstSubcomponent('valarm')!.getFirstPropertyValue('description'))
    ).toBe('Recordatorio')
  })

  it('writes a timed event as UTC when that is the device zone', () => {
    // Issue #276: `usesZone` is false for a machine whose zone is UTC - a
    // server, a container, a deliberate choice - and the suite runs in
    // Europe/Berlin, so this arm had never been taken. The event is then
    // written as an instant, with no TZID and no VTIMEZONE to carry.
    device.zone = 'UTC'
    try {
      const merged = mergeIcs(STORED, baseEvent())
      const { comp, vevent } = parse(merged)

      expect(merged).toContain('DTSTART:20260324T090000Z')
      expect(merged).toContain('DTEND:20260324T100000Z')
      expect(vevent.getFirstProperty('dtstart')!.getParameter('tzid')).toBeUndefined()
      expect(comp.getAllSubcomponents('vtimezone')).toEqual([])
    } finally {
      device.zone = 'Europe/Berlin'
    }
  })

  it('writes a timed event in the device zone and adds the missing VTIMEZONE', () => {
    const merged = mergeIcs(STORED, baseEvent())

    expect(merged).toMatch(/DTSTART;TZID=Europe\/Berlin:20260324T100000/)
    expect(merged).toMatch(/DTEND;TZID=Europe\/Berlin:20260324T110000/)
    const zones = parse(merged).comp.getAllSubcomponents('vtimezone')
    expect(zones.map((z) => z.getFirstPropertyValue('tzid'))).toEqual(['Europe/Berlin'])
  })

  it('does not duplicate a VTIMEZONE the object already carries', () => {
    const stored = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//KashCal//EN',
      ...BERLIN_VTIMEZONE.trimEnd().split('\r\n'),
      'BEGIN:VEVENT',
      'UID:evt-1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260324T100000',
      'DTEND;TZID=Europe/Berlin:20260324T110000',
      'SUMMARY:Old title',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    )
    const zones = parse(mergeIcs(stored, baseEvent())).comp.getAllSubcomponents('vtimezone')
    expect(zones).toHaveLength(1)
  })

  it('switches to an all-day date without keeping a TZID', () => {
    const merged = mergeIcs(
      STORED,
      baseEvent({ allDay: true, start: new Date(2026, 2, 24), end: new Date(2026, 2, 25) })
    )
    const { vevent } = parse(merged)

    expect(merged).toContain('DTSTART;VALUE=DATE:20260324')
    expect(merged).toContain('DTEND;VALUE=DATE:20260325')
    expect(vevent.getFirstProperty('dtstart')!.getParameter('tzid')).toBeUndefined()
    expect(merged).toContain('BEGIN:VALARM')
  })

  it('edits the master and leaves a RECURRENCE-ID override untouched', () => {
    const stored = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//KashCal//EN',
      'BEGIN:VEVENT',
      'UID:series-1',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260324T100000',
      'DTEND;TZID=Europe/Berlin:20260324T110000',
      'SUMMARY:Master',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT5M',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series-1',
      'RECURRENCE-ID;TZID=Europe/Berlin:20260331T100000',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=Europe/Berlin:20260331T120000',
      'DTEND;TZID=Europe/Berlin:20260331T130000',
      'SUMMARY:Moved occurrence',
      'END:VEVENT',
      'END:VCALENDAR'
    )
    const merged = mergeIcs(stored, {
      ...baseEvent({ uid: 'series-1', title: 'Renamed series', rrule: 'FREQ=WEEKLY;COUNT=4' })
    })
    const comp = new ICAL.Component(ICAL.parse(merged))
    const vevents = comp.getAllSubcomponents('vevent')

    expect(vevents).toHaveLength(2)
    expect(vevents[0].getFirstPropertyValue('summary')).toBe('Renamed series')
    expect(vevents[0].getFirstSubcomponent('valarm')).toBeTruthy()
    expect(vevents[1].getFirstPropertyValue('summary')).toBe('Moved occurrence')
    expect(String(vevents[1].getFirstPropertyValue('recurrence-id'))).toContain('2026-03-31')
  })

  it('falls back to a fresh object when the stored body cannot be parsed', () => {
    // Both sides stamp DTSTAMP from the clock at second resolution, so this
    // comparison only held while the two calls landed inside the same second.
    // It failed roughly once every few hundred runs (#164). Freezing the clock
    // removes the race instead of hiding it: the assertion is about the
    // fallback, not about how long the two calls take.
    vi.useFakeTimers()
    try {
      const event = baseEvent()
      expect(mergeIcs('not an icalendar body', event)).toBe(buildIcs(event))
    } finally {
      vi.useRealTimers()
    }
  })
})
