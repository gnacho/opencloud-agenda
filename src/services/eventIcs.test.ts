// The ICS this app writes for an event of its own, read as a file rather than
// as a list of lines: the properties a server requires, the shape of a UTC
// time, and what a text field is allowed to carry (#211).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildIcs } from './eventIcs'

// The device zone decides how a timed event is written, and one of these tests
// is about the zone being UTC, so it has to be settable per test.
const tz = vi.hoisted(() => ({ zone: 'Europe/Berlin' }))
vi.mock('@/utils/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/timezone')>()
  return { ...actual, userTimeZone: () => tz.zone }
})

const baseEvent = {
  uid: 'u1',
  title: 'Team meeting',
  start: new Date('2026-04-06T09:00:00Z'),
  end: new Date('2026-04-06T10:00:00Z'),
  allDay: false
}

beforeEach(() => {
  tz.zone = 'Europe/Berlin'
})

describe('the ICS of an event this app owns', () => {
  it('ends in CRLF, like every other line', () => {
    // RFC 5545 §3.1: the content lines of an iCalendar object are delimited by
    // CRLF, the last one included. Readers that split on the delimiter rather
    // than trim it get an END:VCALENDAR with nothing after it either way, which
    // is why asserting the lines of the file cannot see this.
    expect(buildIcs(baseEvent).endsWith('END:VCALENDAR\r\n')).toBe(true)
  })

  it('stamps the object with a full UTC time', () => {
    // DTSTAMP is required of every object (§3.8.7.2) and is the only way a
    // server or another client can tell which of two copies was written last.
    // A truncated stamp, or one without the Z, is not a UTC date-time.
    const dtstamp = buildIcs(baseEvent)
      .split('\r\n')
      .find((l) => l.startsWith('DTSTAMP:'))

    expect(dtstamp).toMatch(/^DTSTAMP:\d{8}T\d{6}Z$/)
  })

  it('writes UTC in the plain Z form rather than as a zone', () => {
    // UTC has no DST to lose, so it needs no VTIMEZONE and no TZID: written as
    // a zone it drags in a VTIMEZONE for UTC (buildVTimeZone does produce one)
    // and describes as variable a zone that is not.
    tz.zone = 'UTC'
    const ics = buildIcs(baseEvent)

    expect(ics).toContain('DTSTART:20260406T090000Z')
    expect(ics).toContain('DTEND:20260406T100000Z')
    expect(ics).not.toContain('TZID')
    expect(ics).not.toContain('BEGIN:VTIMEZONE')
  })

  it('escapes the location, as it escapes the summary and the description', () => {
    // The user types this field, and a line break in a TEXT value that is not
    // escaped ends the property: everything after it is read as a new one.
    const ics = buildIcs({
      ...baseEvent,
      location: 'Room 1\r\nX-EVIL:injected',
      description: 'Bring the slides, see; the agenda',
      title: 'Plan, and review'
    })

    expect(ics).toContain('LOCATION:Room 1\\nX-EVIL:injected')
    expect(ics).not.toContain('\r\nX-EVIL:injected')
    expect(ics).toContain('DESCRIPTION:Bring the slides\\, see\\; the agenda')
    expect(ics).toContain('SUMMARY:Plan\\, and review')
  })
})
