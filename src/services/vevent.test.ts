// The ical.js plumbing every editor in here goes through. Covered sideways
// until now - through mergeIcs, roundTrip and the client - which left the
// decisions in this file unasserted (#211).

import { describe, it, expect } from 'vitest'
import ICAL from 'ical.js'
import { floatingTime, ensureVTimeZone, editableEvent } from './vevent'

const parse = (lines: string[]) => new ICAL.Component(ICAL.parse(lines.join('\r\n')))

const VTIMEZONE = (tzid: string) => [
  'BEGIN:VTIMEZONE',
  `TZID:${tzid}`,
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'END:STANDARD',
  'END:VTIMEZONE'
]

describe('floatingTime', () => {
  it('keeps every field of the compact stamp, seconds included', () => {
    // An event this app writes is minute-granular, but one it reads may not be:
    // dropping the seconds here moves a foreign event by up to 59 seconds every
    // time the user edits anything else about it.
    expect(floatingTime('20260302T091545').toICALString()).toBe('20260302T091545')
  })

  it('is floating, so the TZID parameter decides what it means', () => {
    // setDateProperty writes the zone as a parameter. A time that already
    // carried a zone of its own would be converted twice.
    const t = floatingTime('20260302T091545')
    expect(t.zone.tzid).toBe('floating')
    expect(t.toICALString().endsWith('Z')).toBe(false)
  })
})

describe('ensureVTimeZone', () => {
  it('adds the zone the event uses', () => {
    const comp = parse(['BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR'])
    ensureVTimeZone(comp, 'Europe/Berlin')

    expect(
      comp.getAllSubcomponents('vtimezone').map((tz) => tz.getFirstPropertyValue('tzid'))
    ).toEqual(['Europe/Berlin'])
  })

  it('adds it even when the object already defines a different zone', () => {
    // A calendar object written elsewhere carries the zones that object needed.
    // Treating any VTIMEZONE as the one required sends out a DTSTART whose
    // TZID nothing in the file defines, and the server - or the next client -
    // is left guessing what time that is.
    const comp = parse(['BEGIN:VCALENDAR', ...VTIMEZONE('America/New_York'), 'END:VCALENDAR'])
    ensureVTimeZone(comp, 'Europe/Berlin')

    expect(
      comp
        .getAllSubcomponents('vtimezone')
        .map((tz) => tz.getFirstPropertyValue('tzid'))
        .sort()
    ).toEqual(['America/New_York', 'Europe/Berlin'])
  })

  it('does not add a second copy of a zone already defined', () => {
    const comp = parse(['BEGIN:VCALENDAR', ...VTIMEZONE('Europe/Berlin'), 'END:VCALENDAR'])
    ensureVTimeZone(comp, 'Europe/Berlin')

    expect(comp.getAllSubcomponents('vtimezone')).toHaveLength(1)
  })
})

describe('editableEvent', () => {
  it('is the master of the series, never one of its overrides', () => {
    const comp = parse([
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:s1',
      'RECURRENCE-ID:20260302T090000Z',
      'DTSTART:20260302T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:s1',
      'DTSTART:20260301T090000Z',
      'RRULE:FREQ=DAILY',
      'END:VEVENT',
      'END:VCALENDAR'
    ])

    expect(editableEvent(comp, 's1')?.getFirstPropertyValue('recurrence-id')).toBeNull()
  })
})
