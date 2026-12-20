// Reading a WebDAV multistatus response. Namespace-agnostic on purpose: the
// servers this app talks to disagree about prefixes, so everything is matched
// by local name.

export function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml')
}

/**
 * Text of the first descendant with this local name, whatever namespace it is
 * in and whatever prefix the server spelled it with.
 *
 * The two lookups are equivalent for every property this is called with, which
 * was measured in #132: either one alone passes the whole suite. They are both
 * kept on purpose, because they fail in different places rather than in the
 * same one. A CSS type selector matches by local name only while the parser
 * put the element in a namespace at all, which happy-dom does not do, and
 * `querySelector` reads its argument as a selector, so a property name that is
 * not a valid CSS identifier would be a SyntaxError rather than a miss. Neither
 * case is reachable from the four names used today; that is why this is a
 * comment and not a test.
 */
export function getTagText(el: Element, localName: string): string {
  const found = el.getElementsByTagNameNS('*', localName)[0] ?? el.querySelector(localName)
  return found?.textContent?.trim() ?? ''
}

// Legacy regex helper (still used for PROPFIND calendar listing)
export function xmlText(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<[^>]*:?${tag}[^>]*>([\\s\\S]*?)<\\/[^>]*:?${tag}>`, 'i'))
  return m ? m[1].trim() : ''
}
