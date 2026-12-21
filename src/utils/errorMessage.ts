/**
 * Turn a thrown value into something worth showing a person.
 *
 * Every failure in the view used to reach the user as `alert()` with the raw
 * message, which reads `CalDAV PUT https://cloud.example/caldav/u1/personal/
 * a1b2.ics → 412 Precondition Failed`: untranslated, it leaks the server path,
 * and it says nothing about what to do next.
 *
 * The status code is the only part worth branching on, because each one maps
 * to a different thing the user can do. Anything unrecognised keeps its
 * original text as a second line rather than being swallowed: a message nobody
 * planned for is still better than "something went wrong".
 */

export interface DescribedError {
  /** Translated sentence saying what happened and what to do. */
  message: string
  /** The original text, when it adds anything. Shown smaller, never alone. */
  detail?: string
}

/** HTTP status embedded in the messages `CalDavClient.request()` throws. */
function statusOf(raw: string): number | undefined {
  const m = /\s(\d{3})\s/.exec(raw)
  if (!m) return undefined
  const n = Number(m[1])
  // The range is intention rather than observable behaviour, measured in #276:
  // returning `n` unfiltered fails no test, because every `case` below is a 4xx
  // or a 5xx and anything else reaches the same default either way. It stays
  // because this function promises a status worth branching on - the day a
  // `case 302` is added below, a "300" read out of some other sentence must not
  // be answered with it.
  return n >= 400 && n <= 599 ? n : undefined
}

/**
 * A URL in an error message is noise at best: the user cannot act on it, and it
 * exposes the account path. The method and status stay, they are the useful
 * part of the detail line.
 */
function stripUrls(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function describeError(e: unknown, t: (key: string) => string): DescribedError {
  const raw = e instanceof Error ? e.message : String(e)

  // A fetch that never reached the server throws a TypeError with a message
  // that varies by browser, so it is matched on shape rather than on text.
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(raw)) {
    return { message: t('Could not reach the server. Check your connection and try again.') }
  }

  const status = statusOf(raw)
  const detail = stripUrls(raw) || undefined

  switch (status) {
    case 401:
    case 403:
      return {
        message: t(
          'The server refused the request. Your session may have expired: reload the page to sign in again.'
        )
      }
    case 404:
      return {
        message: t('That item is no longer on the server. Refresh to see the current state.')
      }
    case 409:
      return {
        message: t('The server rejected the change because something it depends on is missing.'),
        detail
      }
    case 412:
      return {
        message: t(
          'Someone else changed this while you were editing it. Refresh and make the change again.'
        )
      }
    case 423:
      return { message: t('That item is locked by another client. Try again in a moment.') }
    case 507:
      return { message: t('The server has no space left for this calendar.') }
    default:
      if (status !== undefined && status >= 500) {
        return {
          message: t('The server failed to handle the request. Try again in a moment.'),
          detail
        }
      }
      return { message: t('The change could not be saved.'), detail }
  }
}
