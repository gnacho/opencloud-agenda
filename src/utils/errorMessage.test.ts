import { describe, it, expect } from 'vitest'
import { describeError } from './errorMessage'

// The real t() is not needed: what matters is which key was asked for and that
// the message is the translated value, not the raw server string.
const t = (key: string) => `[${key}]`

describe('describeError', () => {
  it('turns a 412 into something the user can act on', () => {
    const { message, detail } = describeError(
      new Error(
        'CalDAV PUT https://cloud.example/caldav/u1/personal/a1b2.ics → 412 Precondition Failed'
      ),
      t
    )
    expect(message).toBe(
      '[Someone else changed this while you were editing it. Refresh and make the change again.]'
    )
    // The server path is the account layout and the user cannot act on it, so
    // a 412 carries no detail line at all.
    expect(detail).toBeUndefined()
  })

  it.each([
    [
      401,
      'The server refused the request. Your session may have expired: reload the page to sign in again.'
    ],
    [
      403,
      'The server refused the request. Your session may have expired: reload the page to sign in again.'
    ],
    [404, 'That item is no longer on the server. Refresh to see the current state.'],
    [423, 'That item is locked by another client. Try again in a moment.'],
    [507, 'The server has no space left for this calendar.']
  ])('maps %i to its own sentence', (status, key) => {
    const e = new Error(`CalDAV PROPPATCH https://cloud.example/caldav/u1/x/ → ${status} Whatever`)
    expect(describeError(e, t).message).toBe(`[${key}]`)
  })

  it.each([500, 502, 503])('treats %i as a server-side failure', (status) => {
    const { message } = describeError(
      new Error(`CalDAV REPORT https://cloud.example/x/ → ${status} Bad`),
      t
    )
    expect(message).toBe('[The server failed to handle the request. Try again in a moment.]')
  })

  it('recognises a fetch that never reached the server', () => {
    // The text varies by browser, so it is matched on shape as well.
    expect(describeError(new TypeError('Failed to fetch'), t).message).toBe(
      '[Could not reach the server. Check your connection and try again.]'
    )
    expect(describeError(new Error('Load failed'), t).message).toBe(
      '[Could not reach the server. Check your connection and try again.]'
    )
  })

  it('keeps an unplanned message instead of swallowing it', () => {
    const { message, detail } = describeError(
      new Error('Refusing to delete the calendar home itself'),
      t
    )
    expect(message).toBe('[The change could not be saved.]')
    expect(detail).toBe('Refusing to delete the calendar home itself')
  })

  it('strips URLs from the detail line it does keep', () => {
    const { detail } = describeError(
      new Error('CalDAV MKCALENDAR https://cloud.example/caldav/u1/work/ → 409 Conflict'),
      t
    )
    expect(detail).toBeDefined()
    expect(detail).not.toContain('https://')
    expect(detail).not.toContain('/caldav/u1/')
    // The method and the status are the part worth reading.
    expect(detail).toContain('MKCALENDAR')
    expect(detail).toContain('409')
  })

  it('survives something that is not an Error at all', () => {
    expect(describeError('plain string', t).message).toBe('[The change could not be saved.]')
    expect(describeError(undefined, t).detail).toBe('undefined')
  })

  it('ignores three digits that are not an error status', () => {
    // Issue #276: the arm of `n >= 400 && n <= 599` where they are something
    // else. "20260314" is caught earlier, by the spaces the pattern wants; this
    // is a number that looks exactly like a status and is not one, and the
    // answer has to be the general message rather than a guess at what a 300
    // would mean.
    const { message, detail } = describeError(new Error('Imported 300 events from the file'), t)
    expect(message).toBe('[The change could not be saved.]')
    expect(detail).toBe('Imported 300 events from the file')
  })

  it('leaves out the detail line when nothing survives stripping the URL', () => {
    // Issue #276: `stripUrls(raw) || undefined`. The detail is rendered
    // conditionally and must be absent rather than empty, or the dialog grows a
    // blank second line under the message.
    const { message, detail } = describeError(
      new Error('https://cloud.example/caldav/u1/personal/'),
      t
    )
    expect(message).toBe('[The change could not be saved.]')
    expect(detail).toBeUndefined()
  })

  it('does not read a status out of a number that is not one', () => {
    // "20260314" holds "026", "262" and so on: a naive \d{3} match would read
    // one of them as a status and report the wrong thing.
    const { message } = describeError(new Error('Event 20260314 could not be expanded'), t)
    expect(message).toBe('[The change could not be saved.]')
  })
})
