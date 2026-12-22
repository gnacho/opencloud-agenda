import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'

// Drain the microtask queue fully (async watcher → load() → fetch() → assign)
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
import {
  useSubscriptions,
  mergeSubscriptions,
  sanitizeSubscriptions,
  type IcsSubscription
} from './useSubscriptions'
import { parseEvents, type ExpansionBudget, type ExpansionWindow } from '@/services/caldav'

// A vi.fn rather than a plain stub: most tests here only need it to stay out of
// the way, but the ones about which window a feed is expanded into have to see
// the arguments it was called with (#120).
vi.mock('@/services/caldav', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/caldav')>()),
  parseEvents: vi.fn(() => [])
}))

// ── localStorage stub ─────────────────────────────────────────────────────────

const localStorageData: Record<string, string> = {}

// Re-applied before every test rather than installed once: a test that stubs
// fetch and calls vi.unstubAllGlobals() afterwards takes this stub down with
// it, and every later test in the file would then be writing to the real
// localStorage of the test environment.
function stubLocalStorage() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => localStorageData[k] ?? null,
    setItem: (k: string, v: string) => {
      localStorageData[k] = v
    },
    removeItem: (k: string) => {
      delete localStorageData[k]
    }
  })
}
stubLocalStorage()

beforeEach(() => {
  stubLocalStorage()
  Object.keys(localStorageData).forEach((k) => delete localStorageData[k])
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ── helpers ───────────────────────────────────────────────────────────────────

function makeSubs(uid: string, token: string) {
  const userId = ref(uid)
  const accessToken = ref(token)
  const result = useSubscriptions(
    () => userId.value,
    () => accessToken.value
  )
  return { userId, accessToken, ...result }
}

// ── Token-timing tests ────────────────────────────────────────────────────────

describe('useSubscriptions - accessToken timing', () => {
  it('loads from server when token arrives after userId', async () => {
    const serverSubs = [
      { id: 'srv1', url: 'http://a.ics', name: 'A', color: '#f00', enabled: true }
    ]
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('subscriptions.json')) {
        return { ok: true, json: async () => serverSubs } as Response
      }
      return { ok: false } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    const { accessToken, subscriptions } = makeSubs('user-1', '')

    // userId set, no token yet - falls back to localStorage (empty)
    await flush()
    expect(subscriptions.value).toEqual([])

    // Token arrives later - should trigger reload from server
    accessToken.value = 'tok-abc'
    await flush()

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('subscriptions.json'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer tok-abc' })
      })
    )
    expect(subscriptions.value).toEqual(serverSubs)
  })

  it('does not issue a second server load when token was already present at mount', async () => {
    const serverSubs = [
      { id: 'srv2', url: 'http://b.ics', name: 'B', color: '#0f0', enabled: true }
    ]
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => serverSubs }) as Response)
    vi.stubGlobal('fetch', fetchMock)

    makeSubs('user-2', 'tok-present')

    await nextTick()
    await nextTick()

    const serverCalls = (fetchMock.mock.calls as unknown[][]).filter((args) =>
      String(args[0]).includes('subscriptions.json')
    )
    // Exactly one GET (initial load) - no second load because token was already there
    expect(serverCalls).toHaveLength(1)
  })

  it('pushes local changes to server instead of overwriting when token arrives late', async () => {
    const serverSubs = [
      { id: 'srv-old', url: 'http://old.ics', name: 'Old', color: '#888', enabled: true }
    ]
    const localSub = {
      id: 'local-1',
      url: 'http://new.ics',
      name: 'New',
      color: '#0f0',
      enabled: true
    }
    const putBodies: string[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          putBodies.push(init.body as string)
          return { ok: true } as Response
        }
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => serverSubs } as Response
        return { ok: false } as Response
      })
    )

    const { accessToken, subscriptions, addSubscription } = makeSubs('user-late', '')

    await flush()
    // No token - loaded from localStorage (empty); user adds a subscription offline
    addSubscription(localSub.url, localSub.name, localSub.color)
    await flush()
    expect(subscriptions.value).toHaveLength(1)
    expect(subscriptions.value[0].url).toBe(localSub.url)

    // Token arrives - must NOT overwrite local changes with older server data
    accessToken.value = 'tok-late'
    await flush()

    // Merged, not replaced: the offline addition survives AND the entry that
    // already existed on the server (e.g. added on another device) is kept.
    // Before the merge landed, pushing local state wiped srv-old off the server.
    const urls = subscriptions.value.map((s) => s.url)
    expect(urls).toContain(localSub.url)
    expect(urls).toContain('http://old.ics')

    // One PUT, carrying both
    expect(putBodies).toHaveLength(1)
    const saved = JSON.parse(putBodies[0]) as { url: string }[]
    expect(saved.map((s) => s.url)).toEqual(
      expect.arrayContaining([localSub.url, 'http://old.ics'])
    )
  })

  it('keeps locallyModified when the late-token push fails, so next reload retries', async () => {
    const serverSubs = [
      { id: 'srv-old', url: 'http://old.ics', name: 'Old', color: '#888', enabled: true }
    ]
    const localSub = {
      id: 'local-2',
      url: 'http://new2.ics',
      name: 'New2',
      color: '#0f0',
      enabled: true
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return { ok: false, status: 500 } as Response
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => serverSubs } as Response
        return { ok: false } as Response
      })
    )

    const { accessToken, subscriptions, addSubscription } = makeSubs('user-fail', '')

    await flush()
    addSubscription(localSub.url, localSub.name, localSub.color)
    await flush()

    // Token arrives - push attempt fails (PUT returns 500)
    accessToken.value = 'tok-fail'
    await flush()

    // Local sub must still be in memory (not overwritten by old server copy);
    // the server entry is merged in rather than discarded.
    const urlsAfterFail = subscriptions.value.map((s) => s.url)
    expect(urlsAfterFail).toContain(localSub.url)
    expect(urlsAfterFail).toContain('http://old.ics')
  })

  it('does not clear locallyModified when a stale online write resolves after a newer offline edit', async () => {
    // Scenario: user starts offline (no token), makes an edit, gets a token
    // (online write starts), loses token, makes another edit, old write resolves,
    // then gets token again - final load must push local state, not accept server copy.
    const serverSubs = [
      { id: 'srv-stale', url: 'http://stale.ics', name: 'Stale', color: '#888', enabled: true }
    ]

    let resolveOnlinePut!: (v: Response) => void
    let putCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          putCount++
          return new Promise<Response>((r) => {
            resolveOnlinePut = r
          })
        }
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => serverSubs } as Response
        return { ok: false } as Response
      })
    )

    const { accessToken, subscriptions, addSubscription } = makeSubs('user-interleave', '')

    await flush()
    expect(subscriptions.value).toEqual([]) // started offline, localStorage empty

    // Offline edit #1
    addSubscription('http://sub-a.ics', 'Sub-A', '#f00')
    await flush()

    // Token arrives → debounce fires → PUT #1 in-flight
    accessToken.value = 'tok-1'
    await flush()
    vi.runAllTimers()
    await flush()
    expect(putCount).toBe(1)

    // Token lost → offline edit #2 → modifyVersion increments
    accessToken.value = ''
    addSubscription('http://sub-b.ics', 'Sub-B', '#00f')
    await flush()

    // PUT #1 resolves ok - capturedVersion mismatch must prevent clearing locallyModified
    resolveOnlinePut({ ok: true } as Response)
    await flush()

    // Token comes back → load() must push local state, not accept stale server copy
    accessToken.value = 'tok-2'
    await flush()

    // Both offline subs must be present; stale server sub must not have replaced them
    const urls = subscriptions.value.map((s) => s.url)
    expect(urls).toContain('http://sub-a.ics')
    expect(urls).toContain('http://sub-b.ics')
    // The server entry is merged in, not discarded - what matters is that it did
    // not *replace* the two offline additions.
    expect(urls).toContain('http://stale.ics')
  })
})

// ── Write-ordering / debounce tests ───────────────────────────────────────────

describe('useSubscriptions - persist debounce', () => {
  it('coalesces rapid writes: server receives only the final snapshot', async () => {
    const putBodies: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') putBodies.push(init.body as string)
        return { ok: true, json: async () => [] } as Response
      })
    )

    const { addSubscription } = makeSubs('user-3', 'tok-xyz')

    await nextTick()
    await nextTick()

    // Two rapid adds before debounce fires
    addSubscription('http://c.ics', 'C', '#00f')
    addSubscription('http://d.ics', 'D', '#ff0')

    // No PUT yet - debounce window not elapsed
    expect(putBodies).toHaveLength(0)

    vi.runAllTimers()
    await nextTick()

    // Exactly one PUT containing both subscriptions
    expect(putBodies).toHaveLength(1)
    const saved = JSON.parse(putBodies[0]) as { url: string }[]
    expect(saved.map((s) => s.url)).toEqual(['http://c.ics', 'http://d.ics'])
  })

  it('writes latest state when add is immediately followed by remove', async () => {
    const putBodies: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') putBodies.push(init.body as string)
        return { ok: true, json: async () => [] } as Response
      })
    )

    const { addSubscription, removeSubscription, subscriptions } = makeSubs('user-4', 'tok-abc')

    await nextTick()
    await nextTick()

    addSubscription('http://e.ics', 'E', '#abc')
    await nextTick()
    const addedId = subscriptions.value[0]?.id
    removeSubscription(addedId)
    await nextTick()

    vi.runAllTimers()
    await nextTick()

    // One PUT, result is empty (add + remove cancelled out)
    expect(putBodies).toHaveLength(1)
    expect(JSON.parse(putBodies[0])).toEqual([])
  })

  it('does not write user A data to user B when account switches before debounce fires', async () => {
    const writes: { uid: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') writes.push({ uid: String(url), body: init.body as string })
        return { ok: true, json: async () => [] } as Response
      })
    )

    const userId = ref('user-A')
    const accessToken = ref('tok')
    const { addSubscription } = useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )

    await flush()

    // User A adds a subscription - debounce timer starts but has not fired yet
    addSubscription('http://a.ics', 'A-feed', '#f00')
    expect(writes).toHaveLength(0)

    // Account switches to user B before 300 ms
    userId.value = 'user-B'

    // Debounce fires - must write to user-A's path, not user-B's
    vi.runAllTimers()
    await flush()

    expect(writes).toHaveLength(1)
    expect(writes[0].uid).toContain('user-A')
    expect(writes[0].uid).not.toContain('user-B')
  })
})

// ── Logout / user-switch cleanup tests ───────────────────────────────────────

describe('useSubscriptions - fetching state', () => {
  it('lists a subscription while its feed is in flight, success or failure', async () => {
    const pending = new Map<string, (v: Response) => void>()
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (String(url).includes('subscriptions.json')) {
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 'ok', url: 'https://a.test/a.ics', name: 'A', color: '#f00', enabled: true },
              { id: 'bad', url: 'https://b.test/b.ics', name: 'B', color: '#0f0', enabled: true },
              { id: 'off', url: 'https://c.test/c.ics', name: 'C', color: '#00f', enabled: false }
            ],
            headers: { get: () => null }
          } as unknown as Response)
        }
        const id = String(url).includes('a.test') ? 'ok' : 'bad'
        return new Promise<Response>((r) => pending.set(id, r))
      })
    )

    const { fetchingSubscriptions } = makeSubs('user-fetching', 'tok')
    await flush()
    // Only the enabled ones are being fetched
    expect([...fetchingSubscriptions.value].sort()).toEqual(['bad', 'ok'])

    pending.get('ok')!({
      ok: true,
      text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR',
      headers: { get: () => 'text/calendar' }
    } as unknown as Response)
    await flush()
    expect([...fetchingSubscriptions.value]).toEqual(['bad'])

    pending.get('bad')!({ ok: false, status: 404 } as Response)
    await flush()
    expect(fetchingSubscriptions.value.size).toBe(0)
  })
})

describe('useSubscriptions - logout cleanup', () => {
  it('clears subscriptionErrors when userId becomes empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response)
    )

    const userId = ref('user-X')
    const accessToken = ref('tok')
    const { subscriptionErrors } = useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )

    await flush()

    // Inject an error directly (simulates a failed fetchOne)
    subscriptionErrors.value = { 'sub-1': 'HTTP 404' }

    // Log out
    userId.value = ''
    await flush()

    expect(subscriptionErrors.value).toEqual({})
  })

  // Feed URLs can be capability URLs (Google/Outlook private feeds); the cache
  // must not outlive the login on a shared machine.
  it('removes the localStorage cache when userId becomes empty', async () => {
    const serverSubs = [
      {
        id: 's',
        url: 'https://example.org/private-token.ics',
        name: 'S',
        color: '#f00',
        enabled: true
      }
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('subscriptions.json')
          ? ({
              ok: true,
              json: async () => serverSubs,
              headers: { get: () => null }
            } as unknown as Response)
          : ({ ok: false } as Response)
      )
    )

    const { userId } = makeSubs('user-cache', 'tok')
    await flush()
    expect(localStorageData['calendar_subscriptions_user-cache']).toBeDefined()

    userId.value = ''
    await flush()
    expect(localStorageData['calendar_subscriptions_user-cache']).toBeUndefined()
  })

  it('removes the cache when the access token goes away while the user is still set', async () => {
    const serverSubs = [
      { id: 's', url: 'https://example.org/x.ics', name: 'S', color: '#f00', enabled: true }
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('subscriptions.json')
          ? ({
              ok: true,
              json: async () => serverSubs,
              headers: { get: () => null }
            } as unknown as Response)
          : ({ ok: false } as Response)
      )
    )

    const { accessToken, subscriptions } = makeSubs('user-tok', 'tok')
    await flush()
    expect(localStorageData['calendar_subscriptions_user-tok']).toBeDefined()

    // OpenCloud Web clears the token first on logout; the user store may lag
    accessToken.value = ''
    await flush()
    expect(localStorageData['calendar_subscriptions_user-tok']).toBeUndefined()
    // in-memory list untouched - a returning token simply reloads from the server
    expect(subscriptions.value).toEqual(serverSubs)
  })

  it('pushes unsynced changes with the still-valid bearer on logout, then drops the cache', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT')
        return { ok: true, headers: { get: () => '"e2"' } } as unknown as Response
      if (String(url).includes('subscriptions.json')) {
        return {
          ok: true,
          json: async () => [],
          headers: { get: () => '"e1"' }
        } as unknown as Response
      }
      return { ok: false } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    const { accessToken, addSubscription } = makeSubs('user-flush', 'tok')
    await flush()
    // Debounced write still pending when the token disappears
    addSubscription('https://example.org/private-secret.ics', 'X', '#f00')
    expect(localStorageData['calendar_subscriptions_user-flush_unsynced']).toBe('1')

    accessToken.value = ''
    await flush()

    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(put).toBeDefined()
    expect(put![1]).toMatchObject({
      keepalive: true,
      headers: expect.objectContaining({ Authorization: 'Bearer tok', 'If-Match': '"e1"' })
    })
    expect(JSON.parse(put![1]!.body as string).map((s: { url: string }) => s.url)).toEqual([
      'https://example.org/private-secret.ics'
    ])
    expect(localStorageData['calendar_subscriptions_user-flush']).toBeUndefined()
    expect(localStorageData['calendar_subscriptions_user-flush_unsynced']).toBeUndefined()

    // The debounced write must not fire on top of the flush
    vi.advanceTimersByTime(1000)
    await flush()
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
  })

  it('without any bearer, keeps an unsynced cache - nothing else could carry the change', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response)
    )

    // No token: the add below stays local and marks the cache unsynced
    const { userId, addSubscription } = makeSubs('user-dirty', '')
    await flush()
    addSubscription('https://example.org/x.ics', 'X', '#f00')
    expect(localStorageData['calendar_subscriptions_user-dirty_unsynced']).toBe('1')

    userId.value = ''
    await flush()
    expect(localStorageData['calendar_subscriptions_user-dirty']).toBeDefined()
  })

  it('discards load() result that resolves after logout', async () => {
    let resolveLoad!: (v: Response) => void
    const slowFetch = vi.fn(
      () =>
        new Promise<Response>((r) => {
          resolveLoad = r
        })
    )
    vi.stubGlobal('fetch', slowFetch)

    const userId = ref('user-Y')
    const accessToken = ref('tok')
    const { subscriptions } = useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )

    await flush()
    // load() is in flight - resolveLoad not called yet

    // Log out: clears state and increments session
    userId.value = ''
    await flush()
    expect(subscriptions.value).toEqual([])

    // Now the slow server response arrives - should be ignored
    resolveLoad({
      ok: true,
      json: async () => [
        { id: 'stale', url: 'http://x.ics', name: 'X', color: '#f00', enabled: true }
      ]
    } as Response)
    await flush()

    // State must remain cleared, not repopulated with the old user's data
    expect(subscriptions.value).toEqual([])
  })

  it('discards fetchOne() events/errors that resolve after user switch', async () => {
    let resolveFeed!: (v: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (String(url).includes('ics-proxy')) {
          return new Promise<Response>((r) => {
            resolveFeed = r
          })
        }
        return Promise.resolve({ ok: false } as Response)
      })
    )

    const userId = ref('user-Z')
    const accessToken = ref('tok')
    const { subscriptions, subscriptionEvents, subscriptionErrors, fetchAll } = useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )
    await flush()

    // Seed a subscription and kick off a feed fetch - it hangs
    subscriptions.value = [
      { id: 'sub-z', url: 'http://z.ics', name: 'Z', color: '#00f', enabled: true }
    ]
    fetchAll()

    // Switch user before the feed response arrives
    userId.value = 'user-Z2'
    await flush()

    // Feed response for user-Z arrives now - must be discarded
    resolveFeed({ ok: true, text: async () => '' } as unknown as Response)
    await flush()

    expect(subscriptionEvents.value).toEqual([])
    expect(subscriptionErrors.value).toEqual({})
  })

  it('clears events and errors immediately when switching from user A to user B', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response)
    )

    const userId = ref('user-A')
    const accessToken = ref('tok')
    const { subscriptions, subscriptionEvents, subscriptionErrors } = useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )
    await flush()

    // Pre-seed state as if user A had loaded subscriptions, events and an error
    subscriptions.value = [
      { id: 'sub-a', url: 'http://a.ics', name: 'A', color: '#f00', enabled: true }
    ]
    subscriptionEvents.value = [{ uid: 'sub_a_1' } as never]
    subscriptionErrors.value = { 'sub-a': 'HTTP 503' }

    // Switch directly to user B (not a logout - both are non-empty)
    userId.value = 'user-B'
    await nextTick()

    // All three must be cleared synchronously, before any fetch completes
    expect(subscriptions.value).toEqual([])
    expect(subscriptionEvents.value).toEqual([])
    expect(subscriptionErrors.value).toEqual({})
  })
})

// ── Feed content validation ───────────────────────────────────────────────────

describe('useSubscriptions - feed content validation', () => {
  // Seeds one enabled subscription and runs fetchOne() against the given feed response.
  async function fetchFeed(body: string, contentType: string | null) {
    const onError = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('ics-proxy')) {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (h: string) => (h.toLowerCase() === 'content-type' ? contentType : null)
            },
            text: async () => body
          } as unknown as Response
        }
        return { ok: false } as Response
      })
    )

    const userId = ref('user-V')
    const accessToken = ref('tok')
    const subs = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      onError
    )
    await flush()

    subs.subscriptions.value = [
      { id: 'sub-v', url: 'http://v.ics', name: 'V', color: '#0f0', enabled: true }
    ]
    await subs.fetchAll()
    await flush()

    return { ...subs, onError }
  }

  it('reports an error when the proxy route falls through to the OpenCloud SPA', async () => {
    // Exactly what an unconfigured /ics-proxy/ route returns: HTTP 200 + index.html
    const { subscriptionErrors, onError } = await fetchFeed(
      '<!DOCTYPE html><html lang="en"><head><base href="/"/>',
      'text/html; charset=utf-8'
    )

    expect(subscriptionErrors.value['sub-v']).toMatch(/ICS proxy unreachable/)
    expect(onError).toHaveBeenCalledWith('V', expect.stringMatching(/ICS proxy/), 'http://v.ics')
  })

  it('reports an error for a 200 response that is not iCalendar', async () => {
    const { subscriptionErrors } = await fetchFeed('not a calendar at all', 'text/plain')

    expect(subscriptionErrors.value['sub-v']).toMatch(/BEGIN:VCALENDAR missing/)
  })

  it('names the problem even when the answer carries no content type', async () => {
    // Issue #259: the `?? ''` arm. A server is free to answer without a
    // Content-Type, and the header is only read to tell an HTML error page from
    // some other non-iCal body - so what must not happen is the check itself
    // failing and leaving the feed looking healthy with no events in it.
    const { subscriptionErrors, onError } = await fetchFeed('not a calendar at all', null)

    expect(subscriptionErrors.value['sub-v']).toMatch(/BEGIN:VCALENDAR missing/)
    expect(subscriptionErrors.value['sub-v']).not.toMatch(/ICS proxy/)
    expect(onError).toHaveBeenCalled()
  })

  it('reports a fetch that rejects with something that is not an Error', async () => {
    // Issue #259: the `String(e)` arm had never run, so nothing pinned what the
    // feed row says when the failure is not an exception object - a rejection
    // from a library, or a `throw 'string'` underneath. '[object Object]' or an
    // empty row is the alternative, on the one line the user has to work from.
    const onError = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('ics-proxy')) throw 'Network is unreachable'
        return { ok: false } as Response
      })
    )
    const userId = ref('user-R')
    const accessToken = ref('tok')
    const subs = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      onError
    )
    await flush()
    subs.subscriptions.value = [
      { id: 'sub-r', url: 'http://r.ics', name: 'R', color: '#0f0', enabled: true }
    ]
    await subs.fetchAll()
    await flush()

    expect(subs.subscriptionErrors.value['sub-r']).toBe('Network is unreachable')
    expect(onError).toHaveBeenCalledWith('R', 'Network is unreachable', 'http://r.ics')
  })

  it('accepts a valid feed and records no error', async () => {
    const { subscriptionErrors, onError } = await fetchFeed(
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n',
      'text/calendar; charset=utf-8'
    )

    expect(subscriptionErrors.value).toEqual({})
    expect(onError).not.toHaveBeenCalled()
  })

  it('accepts a feed prefixed with a UTF-8 BOM', async () => {
    const { subscriptionErrors } = await fetchFeed(
      '﻿BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n',
      'text/calendar'
    )

    expect(subscriptionErrors.value).toEqual({})
  })
})

// ── Unsynced-marker durability ────────────────────────────────────────────────

describe('useSubscriptions - surviving a failed server write', () => {
  // The real incident: a subscription was added while the server happened to be
  // restarting. The PUT failed, nothing recorded that fact, and the next page
  // load replaced the local list with the older server copy - wiping the entry
  // from localStorage too. It was unrecoverable and completely silent.
  it('keeps a subscription whose write failed, across a reload', async () => {
    const serverSubs = [
      { id: 'srv-1', url: 'http://old.ics', name: 'Old', color: '#888', enabled: true }
    ]
    let putFails = true
    const putBodies: string[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          putBodies.push(init.body as string)
          return { ok: !putFails, status: putFails ? 503 : 200 } as Response
        }
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => serverSubs } as Response
        return { ok: false } as Response
      })
    )

    // Session 1 - user adds the feed, the write fails
    const s1 = makeSubs('user-reload', 'tok')
    await flush()
    s1.addSubscription('http://fortuna.ics', 'Fortuna', '#986a44')
    await flush()
    vi.runAllTimers()
    await flush()
    expect(putBodies).toHaveLength(1)

    // Session 2 - fresh composable, as after reloading the page. The server
    // still returns the old list; the addition must not be dropped.
    putFails = false
    const s2 = makeSubs('user-reload', 'tok')
    await flush()

    const urls = s2.subscriptions.value.map((x) => x.url)
    expect(urls).toContain('http://fortuna.ics')
    expect(urls).toContain('http://old.ics')

    // …and it gets pushed up rather than only living locally
    const lastPut = JSON.parse(putBodies[putBodies.length - 1]) as { url: string }[]
    expect(lastPut.map((x) => x.url)).toContain('http://fortuna.ics')
  })

  it('reports a failed write instead of swallowing it', async () => {
    const onSyncError = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return { ok: false, status: 500 } as Response
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => [] } as Response
        return { ok: false } as Response
      })
    )

    const userId = ref('user-msg')
    const accessToken = ref('tok')
    const { addSubscription } = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      undefined,
      onSyncError
    )
    await flush()
    addSubscription('http://x.ics', 'X', '#fff')
    await flush()
    vi.runAllTimers()
    await flush()

    expect(onSyncError).toHaveBeenCalledWith(
      expect.stringMatching(/could not be saved on the server/)
    )
  })

  it('does not resurrect an entry deleted elsewhere once the write was confirmed', async () => {
    // Guards the merge: after a successful write the marker is cleared, so a
    // later load takes the server copy verbatim rather than re-adding old items.
    let serverSubs = [{ id: 'a', url: 'http://a.ics', name: 'A', color: '#111', enabled: true }]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return { ok: true } as Response
        if (String(url).includes('subscriptions.json'))
          return { ok: true, json: async () => serverSubs } as Response
        return { ok: false } as Response
      })
    )

    const s1 = makeSubs('user-del', 'tok')
    await flush()
    s1.addSubscription('http://b.ics', 'B', '#222')
    await flush()
    vi.runAllTimers()
    await flush()

    // Another device removes both entries
    serverSubs = []
    const s2 = makeSubs('user-del', 'tok')
    await flush()

    expect(s2.subscriptions.value).toEqual([])
  })
})

describe('mergeSubscriptions', () => {
  const sub = (id: string, name: string) => ({
    id,
    url: `http://${id}.ics`,
    name,
    color: '#000',
    enabled: true
  })

  it('keeps entries that exist on only one side', () => {
    const merged = mergeSubscriptions([sub('local', 'L')], [sub('server', 'S')])
    expect(merged.map((s) => s.id)).toEqual(['server', 'local'])
  })

  it('lets the local version win for the same id', () => {
    const merged = mergeSubscriptions(
      [{ ...sub('x', 'renamed'), enabled: false }],
      [sub('x', 'original')]
    )
    expect(merged).toHaveLength(1)
    expect(merged[0].name).toBe('renamed')
    expect(merged[0].enabled).toBe(false)
  })

  it('handles empty sides', () => {
    expect(mergeSubscriptions([], [sub('s', 'S')]).map((s) => s.id)).toEqual(['s'])
    expect(mergeSubscriptions([sub('l', 'L')], []).map((s) => s.id)).toEqual(['l'])
    expect(mergeSubscriptions([], [])).toEqual([])
  })
})

// ── Concurrent writes from a second tab ───────────────────────────────────────

// A fake WebDAV file that honours If-Match, so the conflict path is exercised
// for real rather than asserted against a hand-rolled 412.
function fakeWebdav(
  initial: { id: string; url: string; name: string; color: string; enabled: boolean }[]
) {
  const state = { list: initial, etag: 'v1', version: 1, puts: [] as (string | undefined)[] }
  const headers = () => ({ get: (h: string) => (h.toLowerCase() === 'etag' ? state.etag : null) })
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const ifMatch = (init.headers as Record<string, string>)?.['If-Match']
      state.puts.push(ifMatch)
      if (ifMatch && ifMatch !== state.etag) {
        return { ok: false, status: 412, headers: headers() } as unknown as Response
      }
      state.list = JSON.parse(init.body as string)
      state.version++
      state.etag = `v${state.version}`
      return { ok: true, status: 200, headers: headers() } as unknown as Response
    }
    if (String(url).includes('subscriptions.json')) {
      return { ok: true, headers: headers(), json: async () => state.list } as unknown as Response
    }
    return { ok: false } as Response
  })
  return { state, fetchMock }
}

const sub = (id: string, name: string) => ({
  id,
  url: `http://${id}.ics`,
  name,
  color: '#000',
  enabled: true
})

describe('useSubscriptions - the first write on an account', () => {
  // `.calendar/` does not exist until something creates it, so the very first
  // PUT of a subscriptions file answers 409 and the code has to send a MKCOL
  // and try again. Measured in #145: turning that condition off passed all 1048
  // tests, and with it off a new user adds a feed, sees it in the sidebar and
  // loses it on the next load - the local cache holds it, the server never got
  // it, and nothing reports an error because a failed server write is
  // deliberately non-fatal.

  /** A server whose parent directory is missing until a MKCOL arrives. */
  function fakeWebdavNeedingMkcol() {
    const calls: string[] = []
    let dirExists = false
    const headers = () => ({ get: (h: string) => (h.toLowerCase() === 'etag' ? 'v2' : null) })
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${(init?.headers as Record<string, string>)?.['If-Match'] ?? '-'}`)
      if (method === 'MKCOL') {
        dirExists = true
        return { ok: true, status: 201 } as unknown as Response
      }
      if (method === 'PUT') {
        if (!dirExists) return { ok: false, status: 409 } as unknown as Response
        return { ok: true, status: 201, headers: headers() } as unknown as Response
      }
      if (String(url).includes('subscriptions.json')) {
        // Nothing there yet, and nothing in the old location either.
        return { ok: false, status: 404 } as unknown as Response
      }
      return { ok: false, status: 404 } as Response
    })
    return { calls, fetchMock }
  }

  it('creates the missing directory and writes again', async () => {
    const { calls, fetchMock } = fakeWebdavNeedingMkcol()
    vi.stubGlobal('fetch', fetchMock)

    const { addSubscription } = makeSubs('user-new', 'tok')
    await flush()
    await addSubscription('http://a.ics', 'A', '#123456')
    await flush()
    vi.runAllTimers()
    await flush()

    // The whole sequence, in order: the write that finds no directory, the
    // MKCOL, and the write that succeeds. Asserted as a sequence because a
    // MKCOL sent without retrying afterwards still stores nothing.
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual(['PUT -', 'MKCOL -', 'PUT -'])
  })

  it('keeps the precondition on the write it retries', async () => {
    // The retry reuses the same headers, so an If-Match the caller is holding
    // must still be there: dropping it on the retry would turn the one write
    // that happens on a fresh account into an unconditional one.
    const calls: string[] = []
    let dirExists = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        const ifMatch = (init?.headers as Record<string, string>)?.['If-Match']
        if (method === 'MKCOL') {
          dirExists = true
          calls.push('MKCOL')
          return { ok: true, status: 201 } as unknown as Response
        }
        if (method === 'PUT') {
          calls.push(`PUT ${ifMatch ?? 'none'}`)
          if (!dirExists) return { ok: false, status: 409 } as unknown as Response
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'v2' }
          } as unknown as Response
        }
        if (String(url).includes('subscriptions.json')) {
          // The file is there and has an ETag, but its directory answers 409 to
          // a write: contrived on purpose, so the retry can be watched with a
          // precondition in hand.
          return {
            ok: true,
            headers: { get: (h: string) => (h.toLowerCase() === 'etag' ? 'v1' : null) },
            json: async () => [sub('a', 'A')]
          } as unknown as Response
        }
        return { ok: false, status: 404 } as Response
      })
    )

    const { toggleSubscription, subscriptions } = makeSubs('user-ifmatch', 'tok')
    await flush()
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()

    expect(calls).toEqual(['PUT v1', 'MKCOL', 'PUT v1'])
  })
})

describe('useSubscriptions - concurrent writes', () => {
  it('sends If-Match once an ETag is known', async () => {
    const { state, fetchMock } = fakeWebdav([sub('a', 'A')])
    vi.stubGlobal('fetch', fetchMock)

    const { toggleSubscription, subscriptions } = makeSubs('user-etag', 'tok')
    await flush()
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()

    expect(state.puts).toEqual(['v1'])
  })

  it('omits If-Match when the server sends no ETag', async () => {
    // Backwards compatible: on a server without ETags nothing changes.
    const puts: (string | undefined)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          puts.push((init.headers as Record<string, string>)?.['If-Match'])
          return { ok: true } as Response
        }
        if (String(url).includes('subscriptions.json')) {
          return { ok: true, json: async () => [sub('a', 'A')] } as Response
        }
        return { ok: false } as Response
      })
    )

    const { toggleSubscription, subscriptions } = makeSubs('user-noetag', 'tok')
    await flush()
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()

    expect(puts).toEqual([undefined])
  })

  it('keeps what another tab added instead of overwriting it', async () => {
    // The scenario that used to lose data: this tab has held a stale list since
    // page load, another tab adds a feed, then this tab toggles something.
    const { state, fetchMock } = fakeWebdav([sub('a', 'A'), sub('b', 'B')])
    vi.stubGlobal('fetch', fetchMock)

    const { toggleSubscription, subscriptions } = makeSubs('user-2tabs', 'tok')
    await flush()
    expect(subscriptions.value).toHaveLength(2)

    // Another tab appends a feed and bumps the ETag
    state.list = [...state.list, sub('fortuna', 'Fortuna')]
    state.version++
    state.etag = `v${state.version}`

    // This tab toggles - its write carries the outdated ETag
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()
    await flush()

    // Refused once, retried after merging
    expect(state.puts).toHaveLength(2)
    expect(state.puts[0]).toBe('v1')

    const ids = state.list.map((x) => x.id)
    expect(ids).toContain('fortuna') // the other tab's addition survived
    expect(state.list.find((x) => x.id === 'a')!.enabled).toBe(false) // our toggle applied

    // The UI adopts the reconciled list rather than showing a stale one
    expect(subscriptions.value.map((x) => x.id)).toContain('fortuna')
  })

  it('stops after a conflict it cannot re-read, rather than retrying blind', async () => {
    // Issue #259: a 412 is resolved by re-reading the list and layering ours on
    // top. The re-read failing is a different outcome and had never happened:
    // there is nothing to merge with, so the only safe move is to report the
    // write as not applied and keep the marker. Retrying with the same stale
    // ETag can only be refused again.
    const onSyncError = vi.fn()
    const puts: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          puts.push(init.body as string)
          return { ok: false, status: 412 } as Response
        }
        // The first read, which seeds the list, works; the re-read after the
        // conflict does not - the server went away between the two.
        if (String(url).includes('subscriptions.json')) {
          if (puts.length) return { ok: false, status: 503 } as Response
          return {
            ok: true,
            headers: { get: () => 'v1' },
            json: async () => [sub('a', 'A')]
          } as unknown as Response
        }
        return { ok: false } as Response
      })
    )

    const userId = ref('user-noreread')
    const accessToken = ref('tok')
    const { toggleSubscription, subscriptions } = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      undefined,
      onSyncError
    )
    await flush()
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()
    await flush()

    // One attempt, not three: the loop ends at the failed re-read.
    expect(puts).toHaveLength(1)
    expect(onSyncError).toHaveBeenCalled()
    // The change is still the user's to keep, and still marked as unwritten.
    expect(subscriptions.value[0].enabled).toBe(false)
    expect(localStorageData['calendar_subscriptions_user-noreread_unsynced']).toBe('1')
  })

  it('does not clear the previous user marker with a write that was theirs', async () => {
    // Issue #259: `if (mySession !== session) return` after the push in load().
    // The user switching - or logging out - while a write is in flight is the
    // case it exists for: without it the callback of user A's write clears the
    // unsynced marker and writes A's list into B's session.
    localStorageData['calendar_subscriptions_user-A'] = JSON.stringify([sub('a', 'A')])
    localStorageData['calendar_subscriptions_user-A_unsynced'] = '1'

    let switchUser = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          // The user changes while the write is on the wire.
          switchUser()
          return { ok: true, headers: { get: () => 'v2' } } as unknown as Response
        }
        if (String(url).includes('subscriptions.json')) {
          return {
            ok: true,
            headers: { get: () => 'v1' },
            json: async () => [sub('b', 'B')]
          } as unknown as Response
        }
        return { ok: false } as Response
      })
    )

    const userId = ref('user-A')
    const accessToken = ref('tok')
    useSubscriptions(
      () => userId.value,
      () => accessToken.value
    )
    switchUser = () => {
      userId.value = 'user-B'
    }
    await flush()
    vi.runAllTimers()
    await flush()
    await flush()

    // A's marker is still set: nothing confirmed that write for A.
    expect(localStorageData['calendar_subscriptions_user-A_unsynced']).toBe('1')
  })

  it('gives up after repeated conflicts and keeps the unsynced marker', async () => {
    const onSyncError = vi.fn()
    // A server that never accepts our write: the ETag moves on every read.
    let n = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return { ok: false, status: 412 } as Response
        if (String(url).includes('subscriptions.json')) {
          n++
          return {
            ok: true,
            headers: { get: () => `v${n}` },
            json: async () => [sub('a', 'A')]
          } as unknown as Response
        }
        return { ok: false } as Response
      })
    )

    const userId = ref('user-conflict')
    const accessToken = ref('tok')
    const { toggleSubscription, subscriptions } = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      undefined,
      onSyncError
    )
    await flush()
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    vi.runAllTimers()
    await flush()
    await flush()

    expect(onSyncError).toHaveBeenCalled()
    expect(localStorageData['calendar_subscriptions_user-conflict_unsynced']).toBe('1')
  })
})

// ── issue #6: unguarded storage write and no request cancellation ────────────
describe('useSubscriptions - storage failures and feed fetch cancellation (issue #6)', () => {
  it('surfaces a failed localStorage write via onSyncError and still fetches the feed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('subscriptions.json')) {
          return {
            ok: true,
            json: async () => [],
            headers: { get: () => null }
          } as unknown as Response
        }
        return {
          ok: true,
          status: 200,
          text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR',
          headers: { get: () => 'text/calendar' }
        } as unknown as Response
      })
    )

    // Quota exceeded (or private mode) from the very first write.
    const originalSetItem = localStorage.setItem
    localStorage.setItem = () => {
      throw new Error('QuotaExceededError')
    }

    try {
      const userId = ref('user-quota')
      const accessToken = ref('tok')
      const syncErrors: string[] = []
      const api = useSubscriptions(
        () => userId.value,
        () => accessToken.value,
        undefined,
        (m: string) => syncErrors.push(m)
      )
      await flush()
      // load() could not cache the list: the user is told, once.
      expect(syncErrors.length).toBe(1)

      const fetchMock = vi.mocked(fetch)
      const before = fetchMock.mock.calls.filter((c: unknown[]) =>
        String(c[0]).includes('ics-proxy')
      ).length

      api.addSubscription('https://quota.test/q.ics', 'Q', '#123abc')
      await flush()

      // the user is told again (persist after the add)…
      expect(syncErrors.length).toBe(2)
      expect(syncErrors[1]).toContain('could not be stored in this browser')
      // …the subscription is in the list, and its feed was fetched anyway.
      expect(api.subscriptions.value.map((s: { url: string }) => s.url)).toContain(
        'https://quota.test/q.ics'
      )
      const after = fetchMock.mock.calls.filter((c: unknown[]) =>
        String(c[0]).includes('ics-proxy')
      ).length
      expect(after).toBeGreaterThan(before)
    } finally {
      localStorage.setItem = originalSetItem
    }
  })

  it('addSubscription fetches only the new feed, not every feed again', async () => {
    const feedCalls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('subscriptions.json')) {
          return {
            ok: true,
            json: async () => [
              { id: 'a', url: 'https://a.test/a.ics', name: 'A', color: '#f00', enabled: true },
              { id: 'b', url: 'https://b.test/b.ics', name: 'B', color: '#0f0', enabled: true }
            ],
            headers: { get: () => null }
          } as unknown as Response
        }
        feedCalls.push(String(url))
        return {
          ok: true,
          status: 200,
          text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR',
          headers: { get: () => 'text/calendar' }
        } as unknown as Response
      })
    )

    const { addSubscription, subscriptions } = makeSubs('user-addfeed', 'tok')
    await flush()
    expect(feedCalls.filter((u) => u.includes('ics-proxy'))).toHaveLength(2)

    addSubscription('https://c.test/c.ics', 'C', '#00f')
    await flush()

    const added = feedCalls.slice(2)
    expect(added).toHaveLength(1)
    expect(added[0]).toContain('c.test')
    expect(subscriptions.value).toHaveLength(3)
  })

  it('aborts a superseded feed fetch; the old one stays silent', async () => {
    const signals: AbortSignal[] = []
    const pending: Array<(v: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, opts?: { signal?: AbortSignal }) => {
        if (String(url).includes('subscriptions.json')) {
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 's1', url: 'https://a.test/a.ics', name: 'A', color: '#f00', enabled: true }
            ],
            headers: { get: () => null }
          } as unknown as Response)
        }
        signals.push(opts!.signal!)
        return new Promise<Response>((r) => pending.push(r))
      })
    )

    const { toggleSubscription, subscriptionErrors, fetchingSubscriptions, subscriptions } =
      makeSubs('user-abort', 'tok')
    await flush()
    expect(signals).toHaveLength(1)

    // disable + re-enable starts a second fetch of the same feed, which
    // supersedes (aborts) the first one
    toggleSubscription(subscriptions.value[0].id)
    toggleSubscription(subscriptions.value[0].id)
    await flush()
    expect(signals).toHaveLength(2)
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)

    // the aborted fetch settles with a server error afterwards: no error may
    // surface, and it must not clear the fetching flag of its replacement
    pending[0]({ ok: false, status: 500 } as Response)
    await flush()
    expect(Object.keys(subscriptionErrors.value)).toHaveLength(0)
    expect(fetchingSubscriptions.value.has('s1')).toBe(true)

    pending[1]({
      ok: true,
      status: 200,
      text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR',
      headers: { get: () => 'text/calendar' }
    } as unknown as Response)
    await flush()
    expect(fetchingSubscriptions.value.has('s1')).toBe(false)
    expect(Object.keys(subscriptionErrors.value)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #66: the failure of a feed was recorded per subscription and never
// shown. FeedStatus renders it now, so what it reads has to be dependable:
// the flag stays up while the feed keeps failing, it goes away on a later
// success, and a failing refresh does not throw away the events already shown.
// ---------------------------------------------------------------------------

describe('useSubscriptions - a feed that stops working', () => {
  // One enabled feed whose next response is decided by `respond`. The feed is
  // seeded after the initial load, which would otherwise replace the list.
  async function feedThat(respond: () => Response) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('ics-proxy') ? respond() : ({ ok: false } as Response)
      )
    )
    const subs = makeSubs('user-66', 'tok')
    await flush()
    subs.subscriptions.value = [
      { id: 'sub-66', url: 'http://feed.ics', name: 'Holidays', color: '#0f0', enabled: true }
    ]
    return subs
  }

  const ok = () =>
    ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/calendar' },
      text: async () => 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'
    }) as unknown as Response

  const gone = () => ({ ok: false, status: 404 }) as Response

  it('records the reason, keeps it across another failure and clears it on success', async () => {
    let fails = true
    const { fetchAll, subscriptionErrors } = await feedThat(() => (fails ? gone() : ok()))

    await fetchAll()
    await flush()
    expect(subscriptionErrors.value['sub-66']).toBe('HTTP 404 - Calendar not found')

    // A second failing refresh must not look like a recovery.
    await fetchAll()
    await flush()
    expect(subscriptionErrors.value['sub-66']).toBe('HTTP 404 - Calendar not found')

    fails = false
    await fetchAll()
    await flush()
    expect(subscriptionErrors.value).toEqual({})
  })

  it('leaves the events of the last good fetch on screen when a refresh fails', async () => {
    const { fetchAll, subscriptionEvents, subscriptionErrors } = await feedThat(gone)

    // Stands in for a fetch that worked: `parseEvents` is mocked away for the
    // whole file, so the events of a successful fetch are seeded here with the
    // `sub_<id>_` prefix the composable gives them.
    subscriptionEvents.value = [
      {
        uid: 'sub_sub-66_e1',
        title: 'Match day',
        start: new Date('2026-12-20T09:00:00Z'),
        end: new Date('2026-12-20T10:00:00Z'),
        allDay: false,
        calendarHref: ''
      }
    ]

    await fetchAll()
    await flush()

    // Stale and flagged beats blank: a feed whose server is down for a day
    // would otherwise empty itself.
    expect(subscriptionErrors.value['sub-66']).toBe('HTTP 404 - Calendar not found')
    expect(subscriptionEvents.value.map((e) => e.uid)).toEqual(['sub_sub-66_e1'])
  })
})

// ── What the rename left behind (#84) ─────────────────────────────────────────

describe('useSubscriptions - subscriptions stored under the old app id', () => {
  const LEGACY = 'agenda_subscriptions_'
  const CURRENT = 'calendar_subscriptions_'
  const stored = [
    { id: 'old', url: 'https://example.org/old.ics', name: 'Old', color: '#f00', enabled: true }
  ]

  it('takes over the list a pre-rename build left in localStorage, once', async () => {
    localStorageData[`${LEGACY}user-ls`] = JSON.stringify(stored)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response)
    )

    const { subscriptions } = makeSubs('user-ls', '')
    await flush()

    expect(subscriptions.value).toEqual(stored)
    // Moved rather than read in place: left behind, the fallback would be taken
    // on every load and the two copies would drift apart.
    expect(localStorageData[`${CURRENT}user-ls`]).toBe(JSON.stringify(stored))
    expect(localStorageData[`${LEGACY}user-ls`]).toBeUndefined()
  })

  it('carries over the marker saying the server never confirmed those changes', async () => {
    localStorageData[`${LEGACY}user-dirty-ls`] = JSON.stringify(stored)
    localStorageData[`${LEGACY}user-dirty-ls_unsynced`] = '1'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response)
    )

    makeSubs('user-dirty-ls', '')
    await flush()

    // Dropping this marker is how a write the server never acknowledged gets
    // replaced by the older server copy on the next load.
    expect(localStorageData[`${CURRENT}user-dirty-ls_unsynced`]).toBe('1')
    expect(localStorageData[`${LEGACY}user-dirty-ls_unsynced`]).toBeUndefined()
  })

  it('clears a pre-rename cache on logout too, secrets and all', async () => {
    localStorageData[`${LEGACY}user-out`] = JSON.stringify(stored)
    // The server answers, so the local cache is never read and nothing migrates
    // the old copy away. That is the case this has to cover: asserting it after
    // a load that already moved the key proves nothing.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('.calendar/subscriptions.json')
          ? ({
              ok: true,
              status: 200,
              json: async () => [],
              headers: { get: () => null }
            } as unknown as Response)
          : ({ ok: false, status: 404 } as Response)
      )
    )

    const { userId } = makeSubs('user-out', 'tok')
    await flush()
    expect(localStorageData[`${LEGACY}user-out`]).toBeDefined()

    userId.value = ''
    await flush()

    // Feed URLs are often capability URLs, so a cache surviving the logout is
    // the same leak whichever id it was written under.
    expect(localStorageData[`${LEGACY}user-out`]).toBeUndefined()
    expect(localStorageData[`${CURRENT}user-out`]).toBeUndefined()
  })

  it('finds the file the old build wrote on the server, and copies it across', async () => {
    const puts: { url: string; body: unknown }[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url)
      if (init?.method === 'PUT') {
        puts.push({ url: u, body: JSON.parse(String(init.body)) })
        return {
          ok: true,
          status: 201,
          headers: { get: () => '"etag-new"' }
        } as unknown as Response
      }
      if (u.includes('.calendar/subscriptions.json')) {
        return { ok: false, status: 404 } as Response
      }
      if (u.includes('.agenda/subscriptions.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => stored,
          headers: { get: () => '"etag-old"' }
        } as unknown as Response
      }
      return { ok: false, status: 404 } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    const { subscriptions } = makeSubs('user-dav', 'tok')
    await flush()

    expect(subscriptions.value).toEqual(stored)
    // Copied, so every later load finds it at the new path without the detour.
    expect(puts).toHaveLength(1)
    expect(puts[0].url).toContain('.calendar/subscriptions.json')
    expect(puts[0].body).toEqual(stored)
  })

  it('does not fall back when the new file merely failed to load', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url)
      if (u.includes('.calendar/subscriptions.json')) {
        return { ok: false, status: 500 } as Response
      }
      if (u.includes('.agenda/subscriptions.json')) {
        return { ok: true, status: 200, json: async () => stored } as unknown as Response
      }
      return { ok: false, status: 404 } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    makeSubs('user-500', 'tok')
    await flush()

    // Only a 404 means "not there". On a 500, or a 401 from an expired token,
    // the new file may exist and be newer than the one still sitting in the old
    // directory, and reading that would send the user back in time.
    const asked = fetchMock.mock.calls.map(([u]) => String(u))
    expect(asked.some((u) => u.includes('.agenda/subscriptions.json'))).toBe(false)
  })
})

// ── The window a feed is expanded into (#120) ─────────────────────────────────
//
// A feed used to be parsed once, into whatever two years surrounded the moment
// it was downloaded, and the occurrences kept while the text was thrown away.
// A daily event older than the per-series cap therefore filled that cap in the
// past and was drawn nowhere near the days being looked at - #115, again, for
// subscriptions. The text is now kept and expanded for the window the view
// asks for, and what a guard dropped is reported instead of swallowed.

describe('expanding a feed for the window being drawn', () => {
  const FEED = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'
  const MARCH = { from: new Date(Date.UTC(2026, 1, 1)), to: new Date(Date.UTC(2026, 3, 1)) }
  const JULY = { from: new Date(Date.UTC(2026, 5, 1)), to: new Date(Date.UTC(2026, 7, 1)) }

  /** What parseEvents was handed: the ICS text and the window, per call. */
  const expansions = () =>
    vi.mocked(parseEvents).mock.calls.map((c) => ({
      text: c[0] as string,
      window: c[4] as ExpansionWindow | undefined
    }))

  /**
   * One event per expansion, titled after the window it was expanded for, so a
   * stale expansion is visible in `subscriptionEvents` rather than merely
   * absent from a call log.
   */
  function expandInto(truncated = false) {
    vi.mocked(parseEvents).mockImplementation(
      (
        _ics: string,
        _href: string,
        _etag?: string,
        budget?: ExpansionBudget,
        w?: ExpansionWindow
      ) => {
        if (budget && truncated) budget.truncated = true
        return [
          {
            uid: 'e1',
            title: w ? w.from.toISOString().slice(0, 7) : 'no window',
            start: new Date(),
            end: new Date(),
            allDay: false,
            calendarHref: ''
          }
        ] as never
      }
    )
  }

  /** Two enabled feeds, both downloaded. */
  async function withFeeds() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('ics-proxy')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/calendar' },
            text: async () => FEED
          } as unknown as Response
        }
        return { ok: false } as Response
      })
    )
    const subs = makeSubs('user-W', 'tok')
    await flush()
    subs.subscriptions.value = [
      { id: 'a', url: 'http://a.ics', name: 'A', color: '#f00', enabled: true },
      { id: 'b', url: 'http://b.ics', name: 'B', color: '#00f', enabled: true }
    ]
    await subs.fetchAll()
    await flush()
    return subs
  }

  afterEach(() => {
    vi.mocked(parseEvents).mockImplementation((() => []) as never)
  })

  it('keeps two feeds that describe the same series apart', async () => {
    // Issue #259: twenty-seven feed events had been expanded by tests and not
    // one belonged to a series, so the prefixing of `seriesUid` had never
    // happened. A generated feed names its series something like
    // 'weekly-standup', and two feeds naming it the same is the normal case -
    // unprefixed, the grid treats them as one series and draws one where there
    // are two, and editing scope reasoning follows the wrong feed.
    vi.mocked(parseEvents).mockImplementation((() => [
      {
        uid: 'standup-1',
        seriesUid: 'weekly-standup',
        title: 'Standup',
        start: new Date(),
        end: new Date(),
        allDay: false,
        calendarHref: ''
      }
    ]) as never)
    const subs = await withFeeds()
    subs.expandFeedsFor(MARCH)
    await flush()

    const series = subs.subscriptionEvents.value.map((e) => e.seriesUid)
    expect(series).toEqual(['sub_a_weekly-standup', 'sub_b_weekly-standup'])
    expect(new Set(series).size).toBe(2)
    // The event UID is namespaced the same way, and neither is left undefined.
    expect(subs.subscriptionEvents.value.map((e) => e.uid)).toEqual([
      'sub_a_standup-1',
      'sub_b_standup-1'
    ])
  })

  it('leaves a feed event that belongs to no series without one', async () => {
    // The other arm, which is the one every other test here takes: `undefined`
    // rather than a prefix of nothing, since `sub_a_undefined` would read as a
    // series shared by every single event in the feed.
    expandInto()
    const subs = await withFeeds()
    subs.expandFeedsFor(MARCH)
    await flush()

    expect(subs.subscriptionEvents.value.every((e) => e.seriesUid === undefined)).toBe(true)
  })

  it('expands into the window it was last told about', async () => {
    expandInto()
    const subs = await withFeeds()
    subs.expandFeedsFor(MARCH)

    // Both feeds, and the window asked for rather than two years around today.
    expect(
      expansions()
        .slice(-2)
        .map((e) => e.window)
    ).toEqual([MARCH, MARCH])
  })

  it('expands a feed downloaded later into that same window', async () => {
    expandInto()
    const subs = await withFeeds()
    subs.expandFeedsFor(JULY)
    vi.mocked(parseEvents).mockClear()

    // A feed added after the user navigated must not land in the window that
    // happened to surround its download.
    subs.addSubscription('http://c.ics', 'C', '#0f0')
    await flush()

    expect(expansions().map((e) => e.window)).toEqual([JULY])
  })

  it('replaces the occurrences of every feed when the view moves', async () => {
    expandInto()
    const subs = await withFeeds()
    subs.expandFeedsFor(MARCH)
    expect(subs.subscriptionEvents.value.map((e) => e.title)).toEqual(['2026-02', '2026-02'])

    subs.expandFeedsFor(JULY)

    // Two events, not four: the old expansion of each feed is gone, and the
    // per-feed UID prefix is what keeps one feed from wiping the other.
    expect(subs.subscriptionEvents.value.map((e) => e.title)).toEqual(['2026-06', '2026-06'])
    expect(subs.subscriptionEvents.value.map((e) => e.uid)).toEqual(['sub_a_e1', 'sub_b_e1'])
  })

  it('leaves a disabled feed out of the re-expansion', async () => {
    expandInto()
    const subs = await withFeeds()
    subs.toggleSubscription('b')
    await flush()
    vi.mocked(parseEvents).mockClear()

    subs.expandFeedsFor(JULY)

    expect(expansions()).toHaveLength(1)
    expect(subs.subscriptionEvents.value.map((e) => e.uid)).toEqual(['sub_a_e1'])
  })

  it('reports a feed whose expansion dropped something', async () => {
    expandInto(true)
    const subs = await withFeeds()

    expect(subs.subscriptionsTruncated.value).toBe(true)
  })

  it('reports it when any one feed of several dropped something', async () => {
    // Only the first of the two. A flag computed as "every feed is truncated"
    // looks right whenever there is one subscription and is wrong the moment
    // there are two - which is the common case for anyone using feeds at all.
    vi.mocked(parseEvents).mockImplementation(((
      _ics: string,
      href: string,
      _etag?: string,
      budget?: ExpansionBudget
    ) => {
      if (budget && href === 'http://a.ics') budget.truncated = true
      return []
    }) as never)
    const subs = await withFeeds()

    expect(subs.subscriptionsTruncated.value).toBe(true)
  })

  it('says nothing while every feed came back whole', async () => {
    expandInto()
    const subs = await withFeeds()

    expect(subs.subscriptionsTruncated.value).toBe(false)
  })

  it('stops reporting once the feed that was cut short is gone', async () => {
    expandInto(true)
    const subs = await withFeeds()
    expect(subs.subscriptionsTruncated.value).toBe(true)

    subs.removeSubscription('a')
    subs.removeSubscription('b')

    // A notice that outlives the feed it was about would sit there for ever:
    // nothing re-expands a subscription that no longer exists.
    expect(subs.subscriptionsTruncated.value).toBe(false)
  })

  /** A feed with objects the expansion could not read at all (#112). */
  function expandWithUnreadable(n: number) {
    vi.mocked(parseEvents).mockImplementation(((
      _ics: string,
      _href: string,
      _etag?: string,
      budget?: ExpansionBudget
    ) => {
      if (budget) budget.unreadable += n
      return []
    }) as never)
  }

  it('reports a feed carrying an object it could not read', async () => {
    // A feed is somebody else's file, so it is the likelier place to meet one,
    // and the symptom is a CalDAV calendar's: an event that exists on the
    // server and is on no day of the grid.
    expandWithUnreadable(1)
    const subs = await withFeeds()

    // Two feeds in the fixture, one unreadable object each. Added rather than
    // or-ed, unlike the truncation flag next to it: two broken objects are two
    // events the user cannot see.
    expect(subs.subscriptionsUnreadable.value).toBe(2)
  })

  it('says nothing while every feed parsed whole', async () => {
    expandInto()
    const subs = await withFeeds()

    expect(subs.subscriptionsUnreadable.value).toBe(0)
  })

  it('stops counting a feed that is gone', async () => {
    expandWithUnreadable(1)
    const subs = await withFeeds()
    expect(subs.subscriptionsUnreadable.value).toBe(2)

    subs.removeSubscription('a')
    expect(subs.subscriptionsUnreadable.value).toBe(1)
    subs.removeSubscription('b')

    expect(subs.subscriptionsUnreadable.value).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #204: what the subscriptions file is allowed to contain.
//
// subscriptions.json lives in the user's own WebDAV space. Any other client,
// any script holding the user's token, and the user with a text editor can
// write it, and what it says ends up in a style binding, in the share dialog
// and in its QR code. `sanitizeSubscriptions` is the only thing between that
// file and the UI.
// ---------------------------------------------------------------------------

describe('what the subscriptions file is allowed to contain', () => {
  afterEach(() => vi.unstubAllGlobals())

  const feed = { id: 'ok', url: 'https://ok.example/f.ics', name: 'OK', color: '#112233' }

  it('skips an entry that is not an object at all', () => {
    // Not a cosmetic guard: without it the destructuring below runs against
    // `null` and throws, so one junk entry costs the user every feed in the
    // file rather than just itself.
    expect(sanitizeSubscriptions([null, 42, 'nope', feed]).map((s) => s.id)).toEqual(['ok'])
  })

  it('skips an entry whose id, url or name is not a string', () => {
    // The types say string, and nothing on the way in from JSON enforces that.
    // A number that reaches the UI is not rejected there either - it is used
    // as a key, printed, and compared against real ids that never match.
    const raw = [
      { id: 1, url: 'https://a.example/f.ics', name: 'A' },
      { id: 'b', url: 7, name: 'B' },
      { id: 'c', url: 'https://c.example/f.ics', name: { toString: () => 'C' } },
      feed
    ]

    expect(sanitizeSubscriptions(raw).map((s) => s.id)).toEqual(['ok'])
  })

  it('accepts a feed URL padded with whitespace', () => {
    // The scheme check runs on the trimmed URL on purpose: a file written by
    // hand, or exported by another client, carries URLs with a stray space,
    // and every other client reads them. Checked untrimmed, the feed simply
    // vanishes from the sidebar with nothing said.
    const subs = sanitizeSubscriptions([{ ...feed, url: '  https://ok.example/f.ics ' }])

    expect(subs).toHaveLength(1)
  })

  it('checks what the server hands back, not only what the dialog adds', async () => {
    // Every rule above is reachable from the dialog too, but the dialog is not
    // where the dangerous entries come from. This is the path that carries
    // them: a file another client wrote, loaded into this tab.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [
          { id: 'js', url: 'javascript:alert(1)', name: 'Nasty' },
          { id: 'paint', url: 'https://paint.example/f.ics', name: 'Paint', color: 'url(/t.gif)' },
          feed
        ],
        headers: { get: () => null }
      }))
    )

    const { subscriptions } = makeSubs('u', 'tok')
    await flush()

    expect(subscriptions.value.map((s) => s.id)).toEqual(['paint', 'ok'])
    expect(subscriptions.value.map((s) => s.color)).toEqual(['#e67e22', '#112233'])
  })
})

// ---------------------------------------------------------------------------
// Issue #204: the two URLs the store builds, and what it does with a read that
// did not go well. Both ends of the same trip: where the request goes, and
// which answers are allowed to become the user's subscription list.
// ---------------------------------------------------------------------------

describe('the requests the subscription store sends, and the answers it trusts', () => {
  afterEach(() => vi.unstubAllGlobals())

  const cached = [
    {
      id: 'cached',
      url: 'https://cached.example/f.ics',
      name: 'Cached',
      color: '#f00',
      enabled: true
    }
  ]

  // Each test gets its own user id. The composable is created once per test and
  // the one before it is never torn down - its watcher and its in-flight feed
  // fetches outlive the test - so two tests sharing a user id share a cache key
  // and tread on each other.
  const cache = (uid: string) =>
    (localStorageData[`calendar_subscriptions_${uid}`] = JSON.stringify(cached))

  type Reply = { status?: number; body?: unknown; etag?: string | null; throws?: boolean }
  type Call = { method: string; url: string; ifMatch?: string; auth?: string }

  /**
   * Answers each request by what it is for: `main` is subscriptions.json under
   * the current app id, `legacy` the copy a pre-rename build left in
   * `.agenda/`, `put` any write. Returns the calls as they were made.
   */
  function stubServer(replies: { main?: Reply; legacy?: Reply; put?: Reply }) {
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        const headers = (init.headers ?? {}) as Record<string, string>
        calls.push({
          method,
          url: String(url),
          ifMatch: headers['If-Match'],
          auth: headers.Authorization
        })
        const which =
          method !== 'GET'
            ? replies.put
            : String(url).includes('.agenda/')
              ? replies.legacy
              : replies.main
        const reply: Reply = which ?? { status: 404 }
        if (reply.throws) throw new TypeError('Failed to fetch')
        const status = reply.status ?? 200
        return {
          ok: status >= 200 && status < 300,
          status,
          json: async () => {
            if (reply.body === undefined) throw new SyntaxError('Unexpected token < in JSON')
            return reply.body
          },
          headers: { get: () => reply.etag ?? null }
        } as unknown as Response
      })
    )
    return calls
  }

  /** The subscriptions.json requests out of a recorded run, in order. */
  const fileCalls = (calls: Call[]) => calls.filter((c) => !c.url.includes('ics-proxy'))

  it('escapes the user id it puts in the WebDAV path', async () => {
    // A user id is not a path segment: OpenCloud ids can carry spaces, and a
    // slash in one would end the segment and send the request to a different
    // file in a different directory.
    const calls = stubServer({ main: { body: [] } })
    makeSubs('ana lópez/x', 'tok')
    await flush()

    expect(calls[0].url).toBe(
      '/remote.php/dav/files/ana%20l%C3%B3pez%2Fx/.calendar/subscriptions.json'
    )
  })

  it('escapes the feed URL it hands to the ICS proxy', async () => {
    // The feed URL is one path segment of the proxy's URL, not a URL joined to
    // it. Unescaped, its query string becomes the proxy's own query and its
    // fragment never leaves the browser, so a feed whose address carries a
    // token - the usual shape of a private calendar export - stops resolving.
    const calls = stubServer({ main: { body: [] } })
    const { addSubscription } = makeSubs('uproxy', 'tok')
    await flush()
    addSubscription('https://a.example/f.ics?token=s3cret#frag', 'A', '#f00')
    await flush()

    expect(calls.find((c) => c.url.includes('ics-proxy'))?.url).toBe(
      '/ics-proxy/https%3A%2F%2Fa.example%2Ff.ics%3Ftoken%3Ds3cret%23frag'
    )
  })

  it('does not read the body of a response that failed', async () => {
    // A 500 can carry a perfectly parseable body - an error document, or a
    // proxy's own JSON. Read as the subscription list it replaces the user's
    // feeds with whatever the error happened to say.
    cache('u500')
    stubServer({
      main: { status: 500, body: [{ id: 'ghost', url: 'https://g.example/f.ics', name: 'Ghost' }] }
    })

    const { subscriptions } = makeSubs('u500', 'tok')
    await flush()

    expect(subscriptions.value.map((s) => s.id)).toEqual(['cached'])
  })

  it('keeps the cached feeds when the server cannot be reached at all', async () => {
    // "Could not read" and "there is nothing there" are different answers, and
    // only the second one may empty the sidebar. Treating a dead network as an
    // empty list also makes the next write push that emptiness to the server.
    cache('unet')
    stubServer({ main: { throws: true } })

    const { subscriptions } = makeSubs('unet', 'tok')
    await flush()

    expect(subscriptions.value.map((s) => s.id)).toEqual(['cached'])
  })

  it('does not copy the old file onto the new one when reading it failed', async () => {
    // The legacy read is the one place in here that writes what it just read,
    // so an unchecked response is worse than junk on screen: the body of a 500
    // ends up stored as the user's subscriptions under the current app id.
    cache('ulegacy')
    const calls = stubServer({
      main: { status: 404 },
      legacy: {
        status: 500,
        body: [{ id: 'ghost', url: 'https://g.example/f.ics', name: 'Ghost' }]
      }
    })

    const { subscriptions } = makeSubs('ulegacy', 'tok')
    await flush()

    expect(fileCalls(calls).map((c) => c.method)).toEqual(['GET', 'GET'])
    expect(subscriptions.value.map((s) => s.id)).toEqual(['cached'])
  })

  it('asks for nothing until it knows whose subscriptions to ask for', async () => {
    // The composable is created while the user store is still empty. Loading
    // then would request `/remote.php/dav/files//.calendar/subscriptions.json`
    // and cache the answer under the empty user. Two guards stand in the way -
    // the watcher's and load()'s - and either one alone is enough, so this
    // asserts the behaviour rather than one of them.
    const calls = stubServer({ main: { body: [] } })
    const { userId } = makeSubs('', 'tok')
    await flush()
    expect(calls).toHaveLength(0)

    userId.value = 'ulate'
    await flush()
    expect(calls.length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #204: the writes, and the marker that outlives the tab.
//
// Every change replaces the whole file, so each write carries the ETag of the
// copy it is based on and a marker in localStorage says "this tab holds a
// change the server has not confirmed". The marker is set before the write and
// cleared only by a success, which is what makes a closed tab, a failed write
// and a second client resolvable rather than silently lost.
// ---------------------------------------------------------------------------

describe('the writes the subscription store sends, and what it remembers of them', () => {
  afterEach(() => vi.unstubAllGlobals())

  const marker = (uid: string) => localStorageData[`calendar_subscriptions_${uid}_unsynced`]

  type Put = { status?: number; etag?: string | null; throws?: boolean }
  type Call = { method: string; url: string; ifMatch?: string; body: string }

  /**
   * A server with a file in it. `gets` are the bodies to answer successive
   * reads with, `puts` the answers to successive writes; the last entry of
   * either is reused once the list runs out. Feed fetches are answered with an
   * empty calendar so adding a subscription does not need its own stub.
   */
  function stubServer(opts: { gets?: { body: unknown; etag?: string }[]; puts?: Put[] }) {
    const calls: Call[] = []
    let read = 0
    let written = 0
    const at = <T>(list: T[] | undefined, i: number): T | undefined =>
      list?.[Math.min(i, list.length - 1)]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        if (String(url).includes('ics-proxy')) {
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        }
        const headers = (init.headers ?? {}) as Record<string, string>
        calls.push({
          method,
          url: String(url),
          ifMatch: headers['If-Match'],
          body: String(init.body ?? '')
        })
        if (method === 'GET') {
          const reply = at(opts.gets, read++) ?? { body: [], etag: undefined }
          return {
            ok: true,
            status: 200,
            json: async () => reply.body,
            headers: { get: () => reply.etag ?? null }
          } as unknown as Response
        }
        const reply = at(opts.puts, written++) ?? { status: 204 }
        if (reply.throws) throw new TypeError('Failed to fetch')
        const status = reply.status ?? 204
        return {
          ok: status >= 200 && status < 300,
          status,
          headers: { get: () => reply.etag ?? null }
        } as unknown as Response
      })
    )
    return { calls, writes: () => calls.filter((c) => c.method === 'PUT') }
  }

  it('bases each write on the ETag the previous one came back with', async () => {
    // Without it the second write carries the ETag of the copy the first one
    // replaced: the server refuses it with a 412 and the store goes through
    // conflict resolution to produce the list it already had.
    const { writes } = stubServer({
      gets: [{ body: [], etag: '"srv-1"' }],
      puts: [{ etag: '"srv-2"' }, { etag: '"srv-3"' }]
    })
    const { addSubscription } = makeSubs('uetag', 'tok')
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()
    addSubscription('https://b.example/f.ics', 'B', '#0f0')
    await vi.advanceTimersByTimeAsync(400)
    await flush()

    expect(writes().map((c) => c.ifMatch)).toEqual(['"srv-1"', '"srv-2"'])
  })

  it('keeps the unsynced marker when the write never reached the server', async () => {
    // The marker is the whole retry mechanism: cleared on a write that failed,
    // the next load replaces the local list with the older server copy and the
    // change is gone with nothing said.
    const onSyncError = vi.fn()
    stubServer({ puts: [{ throws: true }] })
    const userId = ref('udead')
    const accessToken = ref('tok')
    const { addSubscription } = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      undefined,
      onSyncError
    )
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()

    expect(marker('udead')).toBe('1')
    expect(onSyncError).toHaveBeenCalled()
  })

  /** A fetch whose writes hang until the returned `release` is called. */
  function stubHeldWrites(stored: IcsSubscription[] = []) {
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        if (String(url).includes('ics-proxy'))
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        if (method === 'GET')
          return {
            ok: true,
            status: 200,
            json: async () => stored,
            headers: { get: () => '"srv-1"' }
          } as unknown as Response
        await held
        return { ok: true, status: 204, headers: { get: () => '"srv-2"' } } as unknown as Response
      })
    )
    return () => release()
  }

  it('does not clear the marker on a write that confirms an older list', async () => {
    // The token can lapse while a write is in flight - OpenCloud renews it -
    // and a change made in that gap gets no write of its own, only the marker.
    // Clearing it when the older write confirms makes the next load replace
    // that change with the server copy that predates it.
    //
    // A plain object rather than a ref on purpose: a reactive token going
    // empty is logout, which flushes and clears on its own. This is the token
    // simply not being there for a moment.
    const box = { token: 'tok' }
    const release = stubHeldWrites()
    const { addSubscription } = useSubscriptions(
      () => 'ulapse',
      () => box.token
    )
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()

    box.token = ''
    addSubscription('https://b.example/f.ics', 'B', '#0f0')
    await flush()

    release()
    await flush()

    expect(marker('ulapse')).toBe('1')
  })

  it('does not clear the marker while another write is still queued', async () => {
    // A change made inside the debounce window of nothing, with a write already
    // in flight, gets its own timer - and for the 300 ms until it fires the
    // only record that it exists outside this tab is the marker. Nothing runs
    // on unload, so a tab closed in that window loses the change: the next load
    // sees no marker and replaces the list with the server copy.
    const release = stubHeldWrites()
    const { addSubscription } = makeSubs('uqueued', 'tok')
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()
    addSubscription('https://b.example/f.ics', 'B', '#0f0')
    await flush()

    release()
    await flush()

    expect(marker('uqueued')).toBe('1')
  })

  it('does not clear the marker on the write a merge sends either', async () => {
    // The same decision, on the other write in here: the one `load()` sends
    // after merging a local change with the server copy. Reached only when the
    // marker is already set - a tab that was closed before its write landed -
    // which is exactly when losing it twice over would hurt.
    localStorageData['calendar_subscriptions_umerge'] = JSON.stringify([
      { id: 'a', url: 'https://a.example/f.ics', name: 'A', color: '#f00', enabled: true }
    ])
    localStorageData['calendar_subscriptions_umerge_unsynced'] = '1'
    const release = stubHeldWrites([
      { id: 'b', url: 'https://b.example/f.ics', name: 'B', color: '#0f0', enabled: true }
    ])
    const { subscriptions, addSubscription } = makeSubs('umerge', 'tok')
    await flush()
    // The merge happened and its write is hanging.
    expect(subscriptions.value.map((s) => s.id)).toEqual(['b', 'a'])

    addSubscription('https://c.example/f.ics', 'C', '#00f')
    await flush()

    release()
    await flush()

    expect(marker('umerge')).toBe('1')
  })

  it('sends one write for a burst of changes', async () => {
    // Each change replaces the whole file, so writing per change is both
    // pointless and a way to have two writes in flight against one ETag.
    const { writes } = stubServer({})
    const { addSubscription } = makeSubs('uburst', 'tok')
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(100)
    addSubscription('https://b.example/f.ics', 'B', '#0f0')
    await vi.advanceTimersByTimeAsync(100)
    addSubscription('https://c.example/f.ics', 'C', '#00f')
    await vi.advanceTimersByTimeAsync(1000)
    await flush()

    expect(writes()).toHaveLength(1)
    expect(JSON.parse(writes()[0].body).map((s: IcsSubscription) => s.name)).toEqual([
      'A',
      'B',
      'C'
    ])
  })

  it('shows the list the server ended up with after a conflict', async () => {
    // Another client wrote between the read and the write, so the 412 sends
    // the store back for a fresh copy and the write that lands holds the union
    // of both. The screen has to end up showing that union: the tab keeping
    // its own half means the feed the other client added is invisible here
    // until something else reloads.
    localStorageData['calendar_subscriptions_uconflict'] = JSON.stringify([
      { id: 'a', url: 'https://a.example/f.ics', name: 'A', color: '#f00', enabled: true }
    ])
    localStorageData['calendar_subscriptions_uconflict_unsynced'] = '1'
    stubServer({
      gets: [
        { body: [{ id: 'b', url: 'https://b.example/f.ics', name: 'B' }], etag: '"srv-1"' },
        {
          body: [
            { id: 'b', url: 'https://b.example/f.ics', name: 'B' },
            { id: 'c', url: 'https://c.example/f.ics', name: 'C' }
          ],
          etag: '"srv-2"'
        }
      ],
      puts: [{ status: 412 }, { status: 204, etag: '"srv-3"' }]
    })

    const { subscriptions } = makeSubs('uconflict', 'tok')
    await flush()

    expect(subscriptions.value.map((s) => s.id).sort()).toEqual(['a', 'b', 'c'])
  })

  it('holds the marker when an older write confirms after a newer one failed', async () => {
    // Two writes can be in the air at once: the debounce cancels a queued
    // timer, not a request already sent. If the one that failed leaves no
    // trace, the one that succeeds clears the marker on its way out and the
    // change that failed is dropped at the next load - silently, which is the
    // regression the error message was added for.
    const onSyncError = vi.fn()
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    let written = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        if (String(url).includes('ics-proxy'))
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        if (method === 'GET')
          return {
            ok: true,
            status: 200,
            json: async () => [],
            headers: { get: () => '"srv-1"' }
          } as unknown as Response
        if (written++ === 0) {
          await held
          return { ok: true, status: 204, headers: { get: () => '"srv-2"' } } as unknown as Response
        }
        throw new TypeError('Failed to fetch')
      })
    )
    const userId = ref('ustale')
    const accessToken = ref('tok')
    const { addSubscription } = useSubscriptions(
      () => userId.value,
      () => accessToken.value,
      undefined,
      onSyncError
    )
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()
    addSubscription('https://b.example/f.ics', 'B', '#0f0')
    await vi.advanceTimersByTimeAsync(400)
    await flush()
    expect(onSyncError).toHaveBeenCalled()

    release()
    await flush()

    expect(marker('ustale')).toBe('1')
  })

  it('does not leave a marker behind for a user that is not there', async () => {
    // A key under the empty user is a key no load will ever read: nothing
    // clears it either, so it sits in the profile for good.
    stubServer({})
    const { addSubscription } = makeSubs('', 'tok')
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    await vi.advanceTimersByTimeAsync(400)
    await flush()

    expect(marker('')).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #204: what ends up on the calendar, and what happens on the way out.
//
// A feed's occurrences are not the feed: they are produced from its text and
// carry its colour, and they have to disappear with it. On logout there is the
// opposite problem - a change that was never written, requests still in flight,
// and a cache full of feed URLs that are often capability URLs.
// ---------------------------------------------------------------------------

describe('what the subscription store puts on the calendar, and what it does on the way out', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(parseEvents).mockReturnValue([])
  })

  /** One occurrence per feed, with a colour of its own so its source shows. */
  const expandTo = (uid: string, color = '#123456') =>
    vi.mocked(parseEvents).mockReturnValue([
      {
        uid,
        title: 'Occurrence',
        start: new Date('2026-03-02T09:00:00Z'),
        end: new Date('2026-03-02T09:30:00Z'),
        allDay: false,
        color,
        calendarHref: 'placeholder'
      }
    ])

  type Call = { method: string; url: string; body: string; signal?: AbortSignal }

  /**
   * A server that answers reads with `stored` and feed fetches with a calendar,
   * holding those fetches until `release` is called when `hold` is set.
   */
  function stubServer({ stored = [], hold = false }: { stored?: unknown; hold?: boolean } = {}) {
    const calls: Call[] = []
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        calls.push({
          method,
          url: String(url),
          body: String(init.body ?? ''),
          signal: init.signal ?? undefined
        })
        if (String(url).includes('ics-proxy')) {
          if (hold) await held
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        }
        if (method === 'GET')
          return {
            ok: true,
            status: 200,
            json: async () => stored,
            headers: { get: () => '"srv-1"' }
          } as unknown as Response
        return { ok: true, status: 204, headers: { get: () => '"srv-2"' } } as unknown as Response
      })
    )
    return {
      calls,
      release: () => release(),
      writes: () => calls.filter((c) => c.method === 'PUT')
    }
  }

  const FEED = [
    { id: 'f1', url: 'https://f1.example/f.ics', name: 'F1', color: '#abcdef', enabled: true }
  ]

  it('paints an occurrence in the colour of the subscription it came from', async () => {
    // The colour in the file is the user's choice for the whole feed, and the
    // one the sidebar swatch shows. Whatever colour the ICS happens to carry
    // would leave the calendar disagreeing with the sidebar.
    expandTo('e1')
    stubServer({ stored: FEED })
    const { subscriptionEvents } = makeSubs('ucolour', 'tok')
    await flush()

    expect(subscriptionEvents.value.map((e) => e.color)).toEqual(['#abcdef'])
  })

  it('takes the occurrences of a subscription off the calendar with it', async () => {
    // Removing a feed is one click and no confirmation: if its days stay on the
    // calendar, nothing puts them right until a navigation re-expands the
    // feeds, and the user is left clicking events of a feed that is gone.
    expandTo('e1')
    stubServer({ stored: FEED })
    const { subscriptionEvents, removeSubscription } = makeSubs('udel', 'tok')
    await flush()
    expect(subscriptionEvents.value).toHaveLength(1)

    removeSubscription('f1')

    expect(subscriptionEvents.value).toEqual([])
  })

  it('does not draw a feed that was removed while it was downloading', async () => {
    // Feeds come through the proxy from third-party servers and can take
    // seconds. The user deleting one in that time is not unusual, and the
    // answer arriving afterwards would put a deleted feed back on the calendar
    // with nothing in the sidebar to remove it again.
    expandTo('e1')
    const { release } = stubServer({ stored: FEED, hold: true })
    const { subscriptionEvents, removeSubscription } = makeSubs('uremoved', 'tok')
    await flush()

    removeSubscription('f1')
    release()
    await flush()

    expect(subscriptionEvents.value).toEqual([])
  })

  it('does not draw a feed downloaded for the user who just left', async () => {
    // The same race across a user switch: user A's feed answering after user B
    // is on screen puts A's days on B's calendar.
    expandTo('e1')
    const { release } = stubServer({ stored: FEED, hold: true })
    const { subscriptionEvents, userId } = makeSubs('uleaves', 'tok')
    await flush()

    userId.value = ''
    await flush()
    release()
    await flush()

    expect(subscriptionEvents.value).toEqual([])
  })

  it('does not draw a download from before the token arrived', async () => {
    // The usual order on startup: the user id arrives first, the feeds are
    // expanded out of the cache, and the token turns up a moment later - which
    // reloads and re-downloads everything. The subscription is still there with
    // the same id all along, so the guard that drops a feed that went away does
    // not apply: only the session counter stops the first download, answering
    // last, from putting back what the second one replaced.
    localStorageData['calendar_subscriptions_useq'] = JSON.stringify(FEED)
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    let feedFetches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (String(url).includes('ics-proxy')) {
          if (feedFetches++ === 0) await held
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        }
        if ((init.method ?? 'GET') === 'GET')
          return {
            ok: true,
            status: 200,
            json: async () => FEED,
            headers: { get: () => '"srv-1"' }
          } as unknown as Response
        return { ok: true, status: 204, headers: { get: () => null } } as unknown as Response
      })
    )
    // Which occurrence each expansion produces, in the order they run: the
    // reload's first, the stale download's afterwards.
    let expansion = 0
    vi.mocked(parseEvents).mockImplementation(() => [
      {
        uid: expansion++ === 0 ? 'fresh' : 'stale',
        title: 'Occurrence',
        start: new Date('2026-03-02T09:00:00Z'),
        end: new Date('2026-03-02T09:30:00Z'),
        allDay: false,
        color: '#000000',
        calendarHref: 'placeholder'
      }
    ])

    const { subscriptionEvents, accessToken } = makeSubs('useq', '')
    await flush()
    accessToken.value = 'tok'
    await flush()
    release()
    await flush()

    expect(subscriptionEvents.value.map((e) => e.uid)).toEqual(['sub_f1_fresh'])
  })

  it('cancels the feeds it is downloading when the user leaves', async () => {
    // The session counter already stops a late answer being drawn, but the
    // request itself keeps running against a token that is being thrown away.
    // The abort is what stops it.
    const { calls } = stubServer({ stored: FEED, hold: true })
    const { userId } = makeSubs('uabort', 'tok')
    await flush()
    const feed = calls.find((c) => c.url.includes('ics-proxy'))

    userId.value = ''
    await flush()

    expect(feed?.signal?.aborted).toBe(true)
  })

  it('writes the cached list on the way out, not the one it just cleared', async () => {
    // The watcher empties the in-memory list before handing over to the logout
    // write, so the cache is not a fallback here - it is the only copy left.
    // Reading the ref instead writes an empty file over the user's feeds as the
    // last thing the session does.
    localStorageData['calendar_subscriptions_uout'] = JSON.stringify(FEED)
    localStorageData['calendar_subscriptions_uout_unsynced'] = '1'
    // The read fails, so the load leaves the marker alone and the write on the
    // way out is the only one: a successful load would resolve the marker
    // itself and there would be nothing left to flush.
    const calls: { method: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET'
        calls.push({ method, body: String(init.body ?? '') })
        if (String(url).includes('ics-proxy'))
          return {
            ok: true,
            status: 200,
            text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
            headers: { get: () => 'text/calendar' }
          } as unknown as Response
        if (method === 'GET')
          return { ok: false, status: 500, json: async () => [] } as unknown as Response
        return { ok: true, status: 204, headers: { get: () => null } } as unknown as Response
      })
    )
    const writes = () => calls.filter((c) => c.method === 'PUT')
    const { userId } = makeSubs('uout', 'tok')
    await flush()

    userId.value = ''
    await flush()

    expect(writes()).toHaveLength(1)
    expect(JSON.parse(writes()[0].body).map((s: IcsSubscription) => s.id)).toEqual(['f1'])
  })

  it('does not send a second write after the one it makes on the way out', async () => {
    // A change inside the debounce window when the user logs out is written by
    // flushAndForget, with the bearer that is still valid at that moment. The
    // timer it came from has to go with it, or it fires afterwards and writes
    // again - against a list the store has already cleared.
    const { writes } = stubServer({ stored: [] })
    const { userId, addSubscription } = makeSubs('utwice', 'tok')
    await flush()

    addSubscription('https://a.example/f.ics', 'A', '#f00')
    userId.value = ''
    await flush()
    await vi.advanceTimersByTimeAsync(400)
    await flush()

    expect(writes()).toHaveLength(1)
  })
})
