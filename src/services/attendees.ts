// ORGANIZER and ATTENDEE, in both directions, and the mailto: handling they
// share. Writing an attendee back has to keep the parameters this app does not
// model, because dropping them is how another client's data gets lost.

// Strip a leading "mailto:" for display. A CAL-ADDRESS of any other scheme
// (urn:, https:, ...) has no friendlier form and is shown as it is.

import ICAL from 'ical.js'
import type { Attendee, CalendarUser } from './calendarTypes'

export function displayEmail(calAddress: string): string {
  return /^mailto:/i.test(calAddress) ? calAddress.slice(7) : calAddress
}

// A CAL-ADDRESS must be a URI (RFC 5545 §3.3.3). The dialog edits a bare email
// address, so a value without a scheme gets the mailto: it means; a value that
// already is a URI is kept untouched.
export function normalizeEmail(input: string): string {
  const value = input.trim()
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `mailto:${value}`
}

function textParam(prop: ICAL.Property, name: string): string | undefined {
  const value = prop.getParameter(name)
  return typeof value === 'string' && value ? value : undefined
}

// ical.js reads RSVP=TRUE as the string "TRUE"; any other value means the RFC
// default (FALSE) and is treated as absent.
function rsvpParam(prop: ICAL.Property): boolean | undefined {
  const value = prop.getParameter('rsvp')
  return typeof value === 'string' && value.toUpperCase() === 'TRUE' ? true : undefined
}

function calendarAddressValue(prop: ICAL.Property): string {
  const value = prop.getFirstValue()
  return typeof value === 'string' ? value : ''
}

export function parseOrganizer(vevent: ICAL.Component): CalendarUser | undefined {
  const prop = vevent.getFirstProperty('organizer')
  if (!prop) return undefined
  const email = calendarAddressValue(prop)
  if (!email) return undefined
  return { email, cn: textParam(prop, 'cn') }
}

export function parseAttendees(vevent: ICAL.Component): Attendee[] | undefined {
  const props = vevent.getAllProperties('attendee')
  if (props.length === 0) return undefined
  return props.map((prop) => ({
    email: calendarAddressValue(prop),
    cn: textParam(prop, 'cn'),
    role: textParam(prop, 'role'),
    partstat: textParam(prop, 'partstat'),
    rsvp: rsvpParam(prop),
    cutype: textParam(prop, 'cutype')
  }))
}

// Serialise an ATTENDEE through ical.js, which quotes and escapes the CN and
// address exactly as RFC 5545 requires. Hand-rolled lines would drop or corrupt
// a name containing a comma or semicolon.
export function attendeeProperty(attendee: Attendee): ICAL.Property {
  const prop = new ICAL.Property('attendee')
  prop.setValue(normalizeEmail(attendee.email))
  if (attendee.cn) prop.setParameter('cn', attendee.cn)
  if (attendee.role) prop.setParameter('role', attendee.role)
  if (attendee.partstat) prop.setParameter('partstat', attendee.partstat)
  if (attendee.rsvp) prop.setParameter('rsvp', 'TRUE')
  if (attendee.cutype) prop.setParameter('cutype', attendee.cutype)
  return prop
}

export function organizerProperty(organizer: CalendarUser): ICAL.Property {
  const prop = new ICAL.Property('organizer')
  prop.setValue(normalizeEmail(organizer.email))
  if (organizer.cn) prop.setParameter('cn', organizer.cn)
  return prop
}

// ATTENDEE parameters the model does not expose. They must survive an edit
// (RFC 5545 §3.8.4.1 allows SENT-BY, DIR, LANGUAGE, DELEGATED-TO/FROM, MEMBER,
// X-* and more), so they are read off the stored property and re-applied to the
// attendee that keeps the same address.
const MODELLED_ATTENDEE_PARAMS = new Set(['cn', 'role', 'partstat', 'rsvp', 'cutype'])

export function applyAttendees(vevent: ICAL.Component, attendees: Attendee[]): void {
  const carried = new Map<string, Record<string, string | string[]>>()
  for (const prop of vevent.getAllProperties('attendee')) {
    const email = calendarAddressValue(prop)
    // Defence in depth, measured as unobservable (#174): the only key an empty
    // address could produce is "mailto:", and the write side below refuses to
    // emit a blank address, so nothing can ever ask for it. Broken on its own,
    // or together with that guard, the suite fails in exactly the same single
    // place. It stands so a stored property with no address cannot hand its
    // parameters to anything.
    if (!email) continue
    const extra: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(prop.jCal[1] as Record<string, string | string[]>)) {
      // jCal always hands parameter names back lower-cased, so this cannot be
      // observed today (#174, measured); it is here because the set it is
      // compared against is written in lower case and nothing in ical.js
      // promises that normalisation.
      if (!MODELLED_ATTENDEE_PARAMS.has(name.toLowerCase())) extra[name] = value
    }
    // Keyed by the normalised address, to match what the write side accepts.
    // attendeeProperty() runs every address through normalizeEmail(), so a
    // bare "luis@example.org" is a valid input to this function; if the lookup
    // compared raw values it would miss for exactly those inputs and silently
    // drop their unmodelled parameters. EventDialog happens to normalise before
    // it emits, so this is not reachable from the UI today, but a write path
    // that accepts bare addresses and a lookup that does not is the kind of
    // mismatch that only shows up once someone adds a second caller.
    carried.set(normalizeEmail(email).toLowerCase(), extra)
  }
  vevent.removeAllProperties('attendee')
  for (const attendee of attendees) {
    if (!attendee.email.trim()) continue
    const prop = attendeeProperty(attendee)
    const extra = carried.get(normalizeEmail(attendee.email).toLowerCase())
    if (extra) {
      for (const [name, value] of Object.entries(extra)) prop.setParameter(name, value)
    }
    vevent.addProperty(prop)
  }
}
