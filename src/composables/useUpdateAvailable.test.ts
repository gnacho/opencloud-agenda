// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  readSignature,
  startUpdateChecks,
  resetUpdateChecks,
  useUpdateAvailable,
  CHECK_INTERVAL_MS
} from './useUpdateAvailable'

/**
 * Noticing a deploy before the user walks into it.
 *
 * `lazyView` already catches the crash, but catching it costs a reload in the
 * middle of whatever they were doing. These cover the earlier half: asking the
 * server what it is serving and comparing it with what this tab started on.
 *
 * Two things here are easy to get wrong and are therefore the point of most of
 * these tests. One, the request has to bypass the browser cache: OpenCloud
 * serves `manifest.json` with `cache-control: max-age=604800`, so a plain fetch
 * is answered from the tab's own cache for a week and the check can never fire
 * at all. Two, a failed check is not the same as "no update": offline, a proxy
 * in a bad mood and a deploy halfway through all have to leave the banner
 * alone, because a banner that appears when the network hiccups is a banner
 * people learn to ignore.
 */

const MANIFEST = 'https://host.test/assets/apps/agenda/manifest.json'

function manifest(body: unknown, ok = true) {
  return vi.fn(() =>
    Promise.resolve({ ok, json: () => Promise.resolve(body) } as unknown as Response)
  )
}

const v = (version: string, entrypoint: string) => ({ version, entrypoint })

afterEach(() => {
  resetUpdateChecks()
  vi.useRealTimers()
})

describe('readSignature - what the server is serving', () => {
  it('asks the browser not to answer from its own cache', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/remoteEntry-DlmhBFzi.mjs'))
    await readSignature({ manifestUrl: MANIFEST, fetchImpl })
    // Without `no-store`, the week-long max-age OpenCloud sends means this
    // function reports the version the tab started on, for ever.
    expect(fetchImpl).toHaveBeenCalledWith(MANIFEST, expect.objectContaining({ cache: 'no-store' }))
  })

  it('combines the version and the entrypoint', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/remoteEntry-DlmhBFzi.mjs'))
    expect(await readSignature({ manifestUrl: MANIFEST, fetchImpl })).toBe(
      '2.14.3|js/remoteEntry-DlmhBFzi.mjs'
    )
  })

  it('reports nothing when the manifest answers with an error', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'), false)
    expect(await readSignature({ manifestUrl: MANIFEST, fetchImpl })).toBeNull()
  })

  it('reports nothing when the request throws', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(await readSignature({ manifestUrl: MANIFEST, fetchImpl })).toBeNull()
  })

  it('reports nothing when the body carries neither field', async () => {
    // A proxy answering 200 with a login page is a successful request and a
    // useless answer; treating it as a signature would flag an update on every
    // single check.
    const fetchImpl = manifest({ hello: 'not a manifest' })
    expect(await readSignature({ manifestUrl: MANIFEST, fetchImpl })).toBeNull()
  })
})

describe('startUpdateChecks - comparing against the baseline', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  /** Runs the interval `times` over and lets each check's promises settle. */
  async function tick(times = 1) {
    for (let i = 0; i < times; i++) {
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    }
  }

  it('says nothing on the first read, which is the baseline', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'))
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUpdateAvailable().updateAvailable.value).toBe(false)
  })

  it('says nothing while the answer keeps matching', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'))
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await tick(3)
    expect(useUpdateAvailable().updateAvailable.value).toBe(false)
  })

  it('flags an update when the version changes', async () => {
    let body = v('2.14.2', 'js/a.mjs')
    const fetchImpl = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as unknown as Response)
    )
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    body = v('2.14.3', 'js/b.mjs')
    await tick()
    expect(useUpdateAvailable().updateAvailable.value).toBe(true)
  })

  it('flags an update when only the entrypoint hash changes', async () => {
    let body = v('2.14.3', 'js/remoteEntry-AAAAAAAA.mjs')
    const fetchImpl = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as unknown as Response)
    )
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    // This is most of what a deploy is while something is being fixed: the
    // version stays put and every chunk is rebuilt under a new hash, so a tab
    // comparing versions alone would sit there with dead chunks and no banner.
    body = v('2.14.3', 'js/remoteEntry-BBBBBBBB.mjs')
    await tick()
    expect(useUpdateAvailable().updateAvailable.value).toBe(true)
  })

  it('leaves the banner alone when a check fails', async () => {
    let fail = false
    const fetchImpl = vi.fn(() =>
      fail
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve({
            ok: true,
            json: () => Promise.resolve(v('2.14.3', 'js/a.mjs'))
          } as unknown as Response)
    )
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    fail = true
    await tick(2)
    expect(useUpdateAvailable().updateAvailable.value).toBe(false)
  })

  it('does not take a failed check as the baseline', async () => {
    let answer: 'fail' | '2.14.2' | '2.14.3' = 'fail'
    const fetchImpl = vi.fn(() =>
      answer === 'fail'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve({
            ok: true,
            json: () => Promise.resolve(v(answer, `js/${answer}.mjs`))
          } as unknown as Response)
    )
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    // The app booted while the network was down, so the first answer that
    // arrives is what this tab is running, not evidence of a deploy.
    answer = '2.14.2'
    await tick()
    expect(useUpdateAvailable().updateAvailable.value).toBe(false)
    answer = '2.14.3'
    await tick()
    expect(useUpdateAvailable().updateAvailable.value).toBe(true)
  })

  it('only starts once, however many views ask for it', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'))
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    // The banner is mounted per view because an extension has no shared
    // layout, so four views on four timers would be four requests per interval
    // for one answer.
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('checks again when the tab comes back to the front', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'))
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // Returning to the tab is both when a deploy is most likely to have
    // happened since they last looked and when they are about to click
    // something, so waiting out the rest of the interval wastes the moment.
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does not poll a tab nobody is looking at', async () => {
    const fetchImpl = manifest(v('2.14.3', 'js/a.mjs'))
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    const atStart = fetchImpl.mock.calls.length
    await tick(3)
    // A background tab has nothing to be told, and browsers throttle its timers
    // to the point where the requests pile up and arrive together.
    expect(fetchImpl.mock.calls.length).toBe(atStart)
    hidden.mockRestore()
  })
})
