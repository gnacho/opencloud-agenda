// Escaping and whitelisting for the two text formats this app emits: the XML
// of a CalDAV request body and the ICS of a calendar object. Pure string work,
// which is why it is the easiest part of this service to test exhaustively.

// Escape XML special characters in element text content.

import ICAL from 'ical.js'

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// Escape iCalendar TEXT values per RFC 5545 §3.3.11. A bare CR counts as a
// line break too - some parsers split on it, and a value read from a foreign
// feed can carry one without the LF.
export function escapeIcs(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

// Colours come from server data (calendar-color, ICS COLOR, subscriptions.json)
// and end up in style bindings. Only hex values and plain colour names pass -
// anything else (url(...), var(...), expressions) falls back to the default.
export function safeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim()
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || /^[a-z]{3,30}$/i.test(v)
    ? v
    : undefined
}

// Re-serialise an RRULE through ical.js so only well-formed rule parts are
// written back; a rule that does not parse (or still carries a line break) is dropped.
export function safeRrule(value: string | undefined): string | undefined {
  // Nothing to write. Removing this changes no answer - fromString throws on
  // undefined and the catch below returns the same thing - so it is an
  // equivalent mutant by design, measured in #132, and kept because an
  // exception thrown on every event without a recurrence is not free.
  if (!value) return undefined
  try {
    const recur = ICAL.Recur.fromString(value)
    if (!recur.freq) return undefined // ical.js turns unparsable input into FREQ=null
    const rule = recur.toString()
    return /[\r\n]/.test(rule) ? undefined : rule
  } catch {
    return undefined
  }
}

// ---------- reminders (VALARM) ----------
