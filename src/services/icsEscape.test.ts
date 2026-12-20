// @vitest-environment happy-dom
//
// #132: the file's own comment calls this "the easiest part of this service to
// test exhaustively" and it had no test file at all - the escaping was covered
// incidentally by whoever emits an ICS, and the whitelisting barely. Everything
// here is a string in and a string out, so there is no reason for any of it to
// rest on another module's tests.
import { describe, it, expect } from 'vitest'
import { escapeXml, escapeIcs, safeColor, safeRrule } from './icsEscape'

describe('escaping text that goes into a CalDAV request body', () => {
  it('escapes every character that could end the element it sits in', () => {
    expect(escapeXml(`<a href="x">it's & more</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;it&apos;s &amp; more&lt;/a&gt;'
    )
  })

  it('escapes the ampersand first, so an escape is not escaped twice', () => {
    // `&` must go before the rest or `<` becomes `&amp;lt;` and the server
    // shows the user a literal "&lt;".
    expect(escapeXml('<')).toBe('&lt;')
    expect(escapeXml('&lt;')).toBe('&amp;lt;')
  })

  it('leaves text with nothing to escape exactly as it was', () => {
    expect(escapeXml('Personal calendar 2026')).toBe('Personal calendar 2026')
  })
})

describe('escaping a value that goes into an ICS line', () => {
  it('escapes the characters RFC 5545 gives a meaning to', () => {
    // A comma or a semicolon in a summary would otherwise split the property
    // into values the server reads as separate fields.
    expect(escapeIcs('Lunch, then talk; with Ana')).toBe('Lunch\\, then talk\\; with Ana')
  })

  it('escapes the backslash first, so an escape is not escaped twice', () => {
    expect(escapeIcs('C:\\temp')).toBe('C:\\\\temp')
    expect(escapeIcs('\\,')).toBe('\\\\\\,')
  })

  it('turns every kind of line break into the one ICS has', () => {
    // A bare CR counts: a value read from a foreign feed can carry one without
    // the LF, and a raw CR in an ICS line is a line the parser splits.
    expect(escapeIcs('one\r\ntwo\nthree\rfour')).toBe('one\\ntwo\\nthree\\nfour')
  })

  it('does not touch the colon that separates name from value', () => {
    // The name is ours and never contains one, so escaping it here would only
    // corrupt URLs and times inside the value.
    expect(escapeIcs('https://example.com/a')).toBe('https://example.com/a')
  })
})

describe('deciding whether a colour from the server may be painted', () => {
  it('accepts hex in every length CSS allows', () => {
    const hex = ['#abc', '#abcd', '#3498db', '#3498dbff', '#ABC', '#3498DB']

    expect(hex.map((c) => safeColor(c))).toEqual(hex)
  })

  it('accepts a plain colour name', () => {
    expect(safeColor('teal')).toBe('teal')
    expect(safeColor('rebeccapurple')).toBe('rebeccapurple')
  })

  it('refuses anything that is not simply a colour', () => {
    // These end up in a style binding, and the source is server data: a
    // calendar-color property, an ICS COLOR, somebody's subscriptions.json.
    const refused = [
      'url(https://evil.example/x.png)',
      'var(--oc-role-surface)',
      'expression(alert(1))',
      '#3498db; background: url(x)',
      '#12345',
      '#xyz',
      'rgb(1,2,3)',
      'light blue',
      'a'.repeat(300),
      'ab',
      ''
    ]

    expect(refused.map((c) => safeColor(c))).toEqual(refused.map(() => undefined))
  })

  it('refuses a value that is not a string at all', () => {
    // ical.js hands back objects and numbers for properties that were not the
    // type they were read as.
    expect([undefined, null, 42, {}, ['#3498db']].map((v) => safeColor(v))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })

  it('accepts a colour the server padded with whitespace', () => {
    expect(safeColor('  #3498db\n')).toBe('#3498db')
  })
})

describe('deciding whether a recurrence rule may be written back', () => {
  it('keeps a rule that parses, in the form ical.js agrees on', () => {
    expect(safeRrule('FREQ=WEEKLY;BYDAY=MO,TU')).toBe('FREQ=WEEKLY;BYDAY=MO,TU')
    expect(safeRrule('FREQ=DAILY;UNTIL=20270101T000000Z')).toBe('FREQ=DAILY;UNTIL=20270101T000000Z')
  })

  it('drops a rule with no frequency, however it was written', () => {
    // ical.js turns unparsable input into FREQ=null instead of throwing, so the
    // absence of a throw proves nothing on its own.
    expect(safeRrule('COUNT=5')).toBeUndefined()
    expect(safeRrule('FREQ=FORTNIGHTLY')).toBeUndefined()
    expect(safeRrule('not a rule at all')).toBeUndefined()
  })

  it('drops nothing to write', () => {
    expect(safeRrule(undefined)).toBeUndefined()
    expect(safeRrule('')).toBeUndefined()
  })

  it('does not pass a rule part it cannot make sense of', () => {
    // Re-serialised rather than echoed: whatever ical.js does not recognise is
    // gone from the output, which is the point of going through it.
    expect(safeRrule('FREQ=DAILY;X-EVIL=1')).toBe('FREQ=DAILY')
  })

  // The newline guard below the frequency check is unreachable with the ical.js
  // in use, measured in #132 rather than assumed: of ten inputs carrying a CR or
  // an LF, four throw and six come back stripped, and none produce a rule with a
  // line break in it. It stays because RRULE is written into the ICS unescaped -
  // a recurrence rule is not a TEXT value - so a newline there would be an
  // injection of arbitrary properties, and what makes it unreachable is a third
  // party's current behaviour rather than anything this app controls. Not given
  // a test: there is no input that reaches it.
})
