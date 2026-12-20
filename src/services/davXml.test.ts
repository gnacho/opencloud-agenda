// @vitest-environment jsdom
//
// jsdom, not the happy-dom this suite uses by default: happy-dom's parser puts
// no namespace on the result, so `getElementsByTagNameNS('*', ...)` finds
// nothing there and the test would prove the opposite of what it says.
//
// #132: the file's first comment says it is namespace-agnostic on purpose,
// because the servers this app talks to disagree about prefixes - and dropping
// the namespace half of the lookup changed nothing in the whole suite. The
// deliberate part was the unasserted part.
import { describe, it, expect } from 'vitest'
import { parseXml, getTagText, xmlText } from './davXml'

const propstat = (body: string) =>
  parseXml(
    `<?xml version="1.0" encoding="utf-8"?>
     <d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">
       <d:response>${body}</d:response>
     </d:multistatus>`
  ).documentElement

describe('reading a property out of a response', () => {
  it('finds it whatever prefix the server chose', () => {
    // Four spellings of the same property. Nextcloud, Radicale and OpenCloud
    // itself do not agree, and a reader keyed on one of them reads nothing from
    // the other three.
    // Each one declares its own prefix, as a real response does: an undeclared
    // prefix is not a spelling, it is invalid XML, and the parser rejects the
    // whole document rather than this one element.
    const spellings = [
      '<d:href>/dav/calendars/alice/personal/</d:href>',
      '<D:href xmlns:D="DAV:">/dav/calendars/alice/personal/</D:href>',
      '<href xmlns="DAV:">/dav/calendars/alice/personal/</href>',
      '<dav:href xmlns:dav="DAV:">/dav/calendars/alice/personal/</dav:href>'
    ]

    expect(spellings.map((s) => getTagText(propstat(s), 'href'))).toEqual(
      spellings.map(() => '/dav/calendars/alice/personal/')
    )
  })

  it('finds it under a namespace of its own, not just under DAV:', () => {
    // The ctag is calendarserver's, and the colour is ownCloud's or Apple's:
    // the properties this app needs are spread over four namespaces.
    const el = propstat('<cs:getctag>http://example.com/ns/sync/42</cs:getctag>')

    expect(getTagText(el, 'getctag')).toBe('http://example.com/ns/sync/42')
  })

  it('drops the whitespace a pretty-printed response puts around the value', () => {
    // An href with a newline in it is an href that matches nothing.
    const el = propstat('<d:href>\n      /dav/calendars/alice/personal/\n    </d:href>')

    expect(getTagText(el, 'href')).toBe('/dav/calendars/alice/personal/')
  })

  it('says nothing rather than undefined for a property that is not there', () => {
    // Callers compare and concatenate the result, so the empty string is part
    // of the contract.
    expect(getTagText(propstat('<d:href>/a/</d:href>'), 'displayname')).toBe('')
  })

  it('says nothing for a property that is there and empty', () => {
    expect(getTagText(propstat('<d:displayname/>'), 'displayname')).toBe('')
  })
})

describe('reading a property with the regex the calendar listing still uses', () => {
  it('ignores the prefix, which is what makes two spellings of a colour work', () => {
    // The PROPFIND asks for oc:calendar-color and Apple's x:calendar-color in
    // the same request - same local name, different namespaces - and takes
    // whichever the server answers with. That is the feature, not an accident.
    const block = `<oc:calendar-color xmlns:oc="http://owncloud.org/ns">#3498db</oc:calendar-color>`
    const apple = `<x:calendar-color xmlns:x="http://apple.com/ns/ical/">#e67e22</x:calendar-color>`

    expect(xmlText(block, 'calendar-color')).toBe('#3498db')
    expect(xmlText(apple, 'calendar-color')).toBe('#e67e22')
  })

  it('ignores the case of the tag as well', () => {
    expect(xmlText('<D:DISPLAYNAME>Personal</D:DISPLAYNAME>', 'displayname')).toBe('Personal')
  })

  it('reads a value spread over several lines', () => {
    expect(xmlText('<d:href>\n  /dav/alice/\n</d:href>', 'href')).toBe('/dav/alice/')
  })

  it('says nothing for a property the response does not carry', () => {
    expect(xmlText('<d:href>/dav/alice/</d:href>', 'getctag')).toBe('')
  })

  // Measured and left alone: the pattern also matches a tag that merely ENDS
  // with the name asked for, so `xmlText(xml, 'name')` reads a `<d:displayname>`
  // and a vendor's `<x-displayname>` would be read as the standard property.
  // None of the four properties this is called with has a colliding tag in the
  // responses the app asks for, and tightening the pattern means touching
  // calendar discovery for a collision nobody has seen. The DOM reader above is
  // where new code goes; this one is named `xmlText` and called legacy for a
  // reason.
})
