import { describe, expect, it } from 'vitest'
import ICAL from 'ical.js'
import {
  buildIcs,
  mergeIcs,
  parseEvents,
  displayEmail,
  normalizeEmail,
  type CalendarEvent
} from './caldav'

const href = '/caldav/u/personal/'

function ics(...lines: string[]): string {
  return lines.join('\r\n') + '\r\n'
}

// A stored event as a real client (Thunderbird / DAVx5) would write it: the
// ATTENDEEs carry parameters this app has no field for, which must survive an
// edit that only touches the title.
const STORED = ics(
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Mozilla.org/NONSGML Mozilla Calendar V1.1//EN',
  'BEGIN:VEVENT',
  'UID:evt-1',
  'DTSTAMP:20260101T000000Z',
  'DTSTART:20260406T090000Z',
  'DTEND:20260406T100000Z',
  'SUMMARY:Old title',
  'ORGANIZER;CN=Ana Pérez:mailto:ana@example.org',
  'ATTENDEE;CN=Luis;ROLE=CHAIR;PARTSTAT=ACCEPTED;RSVP=TRUE;CUTYPE=INDIVIDUAL;DELEGATED-TO="mailto:x@example.org";SENT-BY="mailto:s@example.org";X-CUSTOM=zz:mailto:luis@example.org',
  'ATTENDEE;CN=Roberto;PARTSTAT=DECLINED:mailto:roberto@example.org',
  'END:VEVENT',
  'END:VCALENDAR'
)

function baseEvent(
  overrides: Partial<CalendarEvent> = {}
): Omit<CalendarEvent, 'calendarHref' | 'etag'> {
  return {
    uid: 'evt-1',
    title: 'New title',
    start: new Date(Date.UTC(2026, 3, 6, 9, 0)),
    end: new Date(Date.UTC(2026, 3, 6, 10, 0)),
    allDay: false,
    ...overrides
  }
}

describe('displayEmail / normalizeEmail', () => {
  it('strips mailto: for display', () => {
    expect(displayEmail('mailto:luis@example.org')).toBe('luis@example.org')
    expect(displayEmail('MAILTO:luis@example.org')).toBe('luis@example.org')
  })
  it('keeps a non-mailto CAL-ADDRESS as-is', () => {
    expect(displayEmail('urn:uuid:1234')).toBe('urn:uuid:1234')
    expect(displayEmail('https://example.org/room')).toBe('https://example.org/room')
  })
  it('wraps a bare email in mailto:', () => {
    expect(normalizeEmail('luis@example.org')).toBe('mailto:luis@example.org')
    expect(normalizeEmail('  luis@example.org  ')).toBe('mailto:luis@example.org')
  })
  it('keeps an already-schemed address', () => {
    expect(normalizeEmail('mailto:luis@example.org')).toBe('mailto:luis@example.org')
    expect(normalizeEmail('urn:uuid:1234')).toBe('urn:uuid:1234')
  })
})

describe('parseEvents reads ORGANIZER and ATTENDEE', () => {
  it('reads the organizer address and CN', () => {
    const [ev] = parseEvents(STORED, href)
    expect(ev.organizer).toMatchObject({ email: 'mailto:ana@example.org', cn: 'Ana Pérez' })
  })

  it('reads CN, email, ROLE, PARTSTAT, RSVP and CUTYPE from every attendee', () => {
    const [ev] = parseEvents(STORED, href)
    expect(ev.attendees).toHaveLength(2)
    expect(ev.attendees![0]).toMatchObject({
      email: 'mailto:luis@example.org',
      cn: 'Luis',
      role: 'CHAIR',
      partstat: 'ACCEPTED',
      rsvp: true,
      cutype: 'INDIVIDUAL'
    })
    expect(ev.attendees![1]).toMatchObject({
      email: 'mailto:roberto@example.org',
      cn: 'Roberto',
      partstat: 'DECLINED'
    })
  })

  it('leaves organizer and attendees undefined when the event has none', () => {
    const plain = ics(
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:evt-2',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20260406T090000Z',
      'DTEND:20260406T100000Z',
      'SUMMARY:Plain',
      'END:VEVENT',
      'END:VCALENDAR'
    )
    const [ev] = parseEvents(plain, href)
    expect(ev.organizer).toBeUndefined()
    expect(ev.attendees).toBeUndefined()
  })
})

describe('buildIcs writes ORGANIZER and ATTENDEE', () => {
  it('serialises organizer and attendees', () => {
    const out = buildIcs(
      baseEvent({
        organizer: { email: 'mailto:ana@example.org', cn: 'Ana' },
        attendees: [
          { email: 'mailto:luis@example.org', cn: 'Luis', partstat: 'ACCEPTED', rsvp: true },
          { email: 'mailto:roberto@example.org' }
        ]
      })
    )
    expect(out).toContain('ORGANIZER;CN=Ana:mailto:ana@example.org')
    expect(out).toContain('ATTENDEE;CN=Luis;PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:luis@example.org')
    expect(out).toContain('ATTENDEE:mailto:roberto@example.org')
  })

  it('wraps a bare address the dialog handed over', () => {
    const out = buildIcs(baseEvent({ attendees: [{ email: 'luis@example.org' }] }))
    expect(out).toContain('ATTENDEE:mailto:luis@example.org')
  })

  it('skips an attendee left empty', () => {
    const out = buildIcs(baseEvent({ attendees: [{ email: '   ' }] }))
    expect(out).not.toContain('ATTENDEE')
  })

  it('round-trips attendees through parse -> build -> parse', () => {
    const [parsed] = parseEvents(STORED, href)
    const rebuilt = parseEvents(buildIcs(parsed), href)[0]
    expect(rebuilt.organizer).toEqual(parsed.organizer)
    expect(rebuilt.attendees).toEqual(parsed.attendees)
  })
})

describe('mergeIcs preserves ATTENDEE parameters the dialog cannot show', () => {
  it('keeps DELEGATED-TO, SENT-BY and X-* across a title edit', () => {
    const [parsed] = parseEvents(STORED, href)
    const merged = mergeIcs(STORED, baseEvent({ attendees: parsed.attendees }))

    // Assert on the parsed property, not the folded line: ical.js wraps long
    // ATTENDEE lines at ~75 chars, which would split a parameter across a fold.
    const vevent = new ICAL.Component(ICAL.parse(merged)).getFirstSubcomponent('vevent')!
    const att = vevent
      .getAllProperties('attendee')
      .find((p) => p.getFirstValue() === 'mailto:luis@example.org')!
    expect(att.getParameter('delegated-to')).toBe('mailto:x@example.org')
    expect(att.getParameter('sent-by')).toBe('mailto:s@example.org')
    expect(att.getParameter('x-custom')).toBe('zz')
    // The modelled fields are written back too.
    expect(att.getParameter('cn')).toBe('Luis')
    expect(att.getParameter('role')).toBe('CHAIR')
    expect(att.getParameter('partstat')).toBe('ACCEPTED')
    expect(att.getParameter('rsvp')).toBe('TRUE')
  })

  it('keeps them when the address is given bare, as the write path allows', () => {
    // attendeeProperty() normalises every address it writes, so a bare
    // "luis@example.org" is a legitimate input to mergeIcs. The parameter
    // carry-over has to use the same normalisation or it misses for exactly
    // those inputs. EventDialog normalises before it emits, so this is not
    // reachable from the UI today; the test is here so the write side and the
    // lookup side cannot drift apart.
    const [parsed] = parseEvents(STORED, href)
    const asTheDialogSendsThem = (parsed.attendees ?? []).map((a) => ({
      ...a,
      email: displayEmail(a.email)
    }))
    const merged = mergeIcs(STORED, baseEvent({ attendees: asTheDialogSendsThem }))

    const vevent = new ICAL.Component(ICAL.parse(merged)).getFirstSubcomponent('vevent')!
    const att = vevent
      .getAllProperties('attendee')
      .find((p) => p.getFirstValue() === 'mailto:luis@example.org')!
    expect(att.getParameter('delegated-to')).toBe('mailto:x@example.org')
    expect(att.getParameter('sent-by')).toBe('mailto:s@example.org')
    expect(att.getParameter('x-custom')).toBe('zz')
  })

  it('replaces the attendee list with the edited one', () => {
    const merged = mergeIcs(
      STORED,
      baseEvent({
        attendees: [{ email: 'mailto:nuria@example.org', cn: 'Nuria' }]
      })
    )
    const vevent = new ICAL.Component(ICAL.parse(merged)).getFirstSubcomponent('vevent')!
    const addresses = vevent.getAllProperties('attendee').map((p) => p.getFirstValue())
    expect(addresses).toEqual(['mailto:nuria@example.org'])
    expect(merged).not.toContain('mailto:luis@example.org')
    expect(merged).not.toContain('mailto:roberto@example.org')
  })

  it('removes all attendees when the list is emptied', () => {
    const merged = mergeIcs(STORED, baseEvent({ attendees: [] }))
    expect(merged).not.toContain('ATTENDEE')
  })

  it('leaves the stored attendees untouched when the model does not own them', () => {
    const merged = mergeIcs(STORED, baseEvent())
    expect(merged).toContain('mailto:luis@example.org')
    expect(merged).toContain('mailto:roberto@example.org')
  })

  it('preserves the organizer untouched across an edit', () => {
    const merged = mergeIcs(STORED, baseEvent({ attendees: [] }))
    expect(merged).toContain('ORGANIZER;CN=Ana Pérez:mailto:ana@example.org')
  })
})
