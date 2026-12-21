// Href arithmetic. A server answers with paths that may be absolute, relative
// or already encoded, and getting this wrong means writing an event to a URL
// that is almost right.

// URL of a new event resource inside a calendar collection. The name is
// percent-encoded so it always stays a single path segment of the collection.
/**
 * The collection a resource belongs to: its href without the last segment.
 *
 * The trailing slash it keeps is a measured equivalent (#211): the only caller
 * hands the result to newEventHref, which strips a trailing slash itself, so
 * dropping it here changes no URL this app ever builds. Kept because the name
 * says collection, and a collection href ends in a slash - which is also what
 * canonicalCalendarHref relies on when it matches an event to its calendar.
 */
export function collectionOf(href: string): string {
  return href.replace(/[^/]*$/, '')
}

export function newEventHref(calendarHref: string, name: string): string {
  return `${calendarHref.replace(/\/$/, '')}/${encodeURIComponent(name)}.ics`
}

// Resolve an href from a multistatus response against `base` and accept it
// only if it lies inside `scope` (same origin, path below the scope path).
// A server or intermediary must not be able to point later requests - which
// carry the Basic app token - at another host or an unrelated path.
export function resolveHref(href: string, base: string, scope: string): string | null {
  let url: URL
  try {
    url = new URL(href, base)
  } catch {
    return null
  }
  const scopeUrl = new URL(scope)
  if (url.origin !== scopeUrl.origin) return null
  if (!url.pathname.startsWith(scopeUrl.pathname)) return null
  // the URL parser has already collapsed dot segments; reject encoded ones it leaves alone
  if (/%2e%2e|%2f/i.test(url.pathname)) return null
  url.hash = ''
  return url.href
}
