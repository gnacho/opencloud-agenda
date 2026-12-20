// Reading a WebDAV multistatus response. Namespace-agnostic on purpose: the
// servers this app talks to disagree about prefixes, so everything is matched
// by local name.

export function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml')
}

export function getTagText(el: Element, localName: string): string {
  const found = el.getElementsByTagNameNS('*', localName)[0] ?? el.querySelector(localName)
  return found?.textContent?.trim() ?? ''
}

// Legacy regex helper (still used for PROPFIND calendar listing)
export function xmlText(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<[^>]*:?${tag}[^>]*>([\\s\\S]*?)<\\/[^>]*:?${tag}>`, 'i'))
  return m ? m[1].trim() : ''
}
