import { describe, it, expect, vi, beforeEach } from 'vitest'
import { reactive, nextTick } from 'vue'

const authStore = reactive({ accessToken: 'bearer-1' })
// Both fields optional, which is what the composable's fallbacks are for: a
// provider can return an id without an account name, or the other way round,
// and the app is mounted before either exists (#250).
const userStore = reactive({
  user: { id: 'p1', onPremisesSamAccountName: 'alice' } as {
    id?: string
    onPremisesSamAccountName?: string
  } | null
})

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => authStore,
  useUserStore: () => userStore,
  useConfigStore: () => ({ serverUrl: 'https://cloud.example' })
}))

// Node's own Web Storage globals are not usable under vitest - stub both.
function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, String(v))
    },
    removeItem: (k: string) => {
      data.delete(k)
    },
    clear: () => data.clear()
  }
}
vi.stubGlobal('localStorage', memoryStorage())
vi.stubGlobal('sessionStorage', memoryStorage())

const { useAuth, registerTokenRevocationOnLogout } = await import('./useAuth')

const KEY = 'oc-calendar-token:p1'
const fetchMock = vi.fn()

function deleteCalls() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response(JSON.stringify({ token: 'app-1' }))
    if (!init?.method) return new Response('[]')
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', fetchMock)
  authStore.accessToken = 'bearer-1'
  userStore.user = { id: 'p1', onPremisesSamAccountName: 'alice' }
})

describe('app token storage', () => {
  it('keeps a new token in sessionStorage, not localStorage', async () => {
    const { getAppToken } = useAuth()
    expect(await getAppToken()).toBe('app-1')
    expect(sessionStorage.getItem(KEY)).toContain('app-1')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('reuses the cached token without asking the server again', async () => {
    const { getAppToken } = useAuth()
    await getAppToken()
    fetchMock.mockClear()
    expect(await getAppToken()).toBe('app-1')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('ignores a stored session entry with the wrong shape instead of using it', async () => {
    // A corrupted or hand-edited session entry must not reach the request
    // path: token must be a string and expiresAt a number, else the entry is
    // discarded and a fresh token is requested.
    sessionStorage.setItem(KEY, JSON.stringify({ token: 123, expiresAt: 'soon' }))
    const { getAppToken } = useAuth()
    expect(await getAppToken()).toBe('app-1')
    expect(fetchMock).toHaveBeenCalled()
  })

  it('stamps the entry with the lifetime it asked the server for', async () => {
    // EXPIRY and the local lifetime are two constants that have to agree, and
    // nothing tied them together (#172). Stamp the entry with 24 days and the
    // app keeps serving a cached token the server stopped honouring 23 days
    // earlier, answering 401 to every CalDAV request until something calls
    // clearAppToken.
    const now = Date.UTC(2026, 5, 1, 12)
    vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await useAuth().getAppToken()
      const stored = JSON.parse(sessionStorage.getItem(KEY)!)
      expect(stored.expiresAt - now).toBe(24 * 60 * 60 * 1000)
    } finally {
      vi.mocked(Date.now).mockRestore()
    }
  })

  it('ignores a stored entry whose token is not a string', async () => {
    // The test above breaks both halves of the check at once, so either half
    // could be deleted and nothing would say so (#172). The token ends up in a
    // request URL, so a number there is a request built out of garbage.
    sessionStorage.setItem(KEY, JSON.stringify({ token: 123, expiresAt: Date.now() + 60_000 }))
    expect(await useAuth().getAppToken()).toBe('app-1')
  })

  it('ignores a stored entry whose expiresAt is not a number', async () => {
    // Compared against Date.now(): a string there makes every comparison false,
    // so the entry would be treated as valid for ever (#172).
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'ok', expiresAt: 'soon' }))
    expect(await useAuth().getAppToken()).toBe('app-1')
  })

  it('replaces an entry past its expiry without a pointless DELETE', async () => {
    // The server has already dropped it, so revoking it would be a request for
    // nothing; the local copy still has to go, or the next read finds it again
    // (#172).
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'stale', expiresAt: Date.now() - 1_000 }))
    expect(await useAuth().getAppToken()).toBe('app-1')
    expect(deleteCalls()).toHaveLength(0)
    expect(sessionStorage.getItem(KEY)).toContain('app-1')
  })

  it('does not use an entry that expires exactly now', async () => {
    // The boundary the comparison is written on (#172).
    const now = Date.UTC(2026, 5, 1, 12)
    vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ token: 'on-the-edge', expiresAt: now }))
      expect(await useAuth().getAppToken()).toBe('app-1')
    } finally {
      vi.mocked(Date.now).mockRestore()
    }
  })

  it('shares one request between two callers asking at the same time', async () => {
    // Why the in-flight map exists: two views mounting together must not each
    // create a token on the server, and both have to see the same one (#172).
    const { getAppToken } = useAuth()
    expect(await Promise.all([getAppToken(), getAppToken()])).toEqual(['app-1', 'app-1'])
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })

  it('uses the account name for Basic auth and the id for the collection path', async () => {
    // Two different identifiers that happen to be interchangeable when a user
    // has only one of them (#172). Radicale keys the collection by the UUID; the
    // Basic username is the human-readable name.
    const { userId, userPathId } = useAuth()
    expect([userId.value, userPathId.value]).toEqual(['alice', 'p1'])
  })

  it('falls back to the id as the Basic username when there is no account name', async () => {
    // Issue #250: the fallback the test above cannot see, because a user with
    // both fields cannot tell a preference from a fallback. An identity
    // provider that returns only a uuid leaves the app with no username, and
    // Basic auth with an empty one is a 401 against every calendar.
    userStore.user = { id: 'p1' }
    const { userId, userPathId } = useAuth()
    expect([userId.value, userPathId.value]).toEqual(['p1', 'p1'])
  })

  it('falls back to the account name as the collection path when there is no id', async () => {
    // The mirror image, and the reason userPathId ends in `|| userId` rather
    // than in an empty string: a path of '' asks the server for the root
    // collection instead of this user's.
    userStore.user = { onPremisesSamAccountName: 'alice' }
    const { userId, userPathId } = useAuth()
    expect([userId.value, userPathId.value]).toEqual(['alice', 'alice'])
  })

  it('has no identity at all while the user is still loading', async () => {
    // Both end up as '' rather than undefined: they are the arguments of
    // `new CalDavClient(serverUrl, userPathId, userId, token)`, which takes
    // strings, and `undefined` would be built into a request URL verbatim.
    userStore.user = null
    const { userId, userPathId } = useAuth()
    expect([userId.value, userPathId.value]).toEqual(['', ''])
  })

  it('reads the server to talk to from the config store', async () => {
    // Never read by a test before (#250). It is the first argument of the same
    // constructor, so wired to another field of that store the app would ask
    // the wrong host for every calendar it has.
    expect(useAuth().serverUrl.value).toBe('https://cloud.example')
  })

  it('clearAppToken drops the cached token and revokes it on the server', async () => {
    const { getAppToken, clearAppToken } = useAuth()
    await getAppToken()
    clearAppToken()
    expect(sessionStorage.getItem(KEY)).toBeNull()
    const [[url, init]] = deleteCalls()
    expect(url).toBe('/auth-app/tokens?token=app-1')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer bearer-1')
  })
})

describe('when the token endpoint misbehaves', () => {
  // Four of the tests above assert the request. Nothing asserted what any of
  // these answers do (#172), and the difference matters: a rejected creation
  // has to raise, or `undefined` travels on into a Basic header.

  it('raises with the status when the server refuses to create a token', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response('nope', { status: 500, statusText: 'Boom' })
      if (!init?.method) return new Response('[]')
      return new Response(null, { status: 204 })
    })
    await expect(useAuth().getAppToken()).rejects.toThrow('Failed to create app token: 500 Boom')
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('drops a stale entry even when the replacement never arrives', async () => {
    // Dropping the expired entry as it is read looks redundant, because a
    // successful creation overwrites it anyway - and it is, until the creation
    // fails. Then the only thing that keeps a dead credential out of storage is
    // that read (#172).
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'stale', expiresAt: Date.now() - 1_000 }))
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response('nope', { status: 503, statusText: 'Down' })
      if (!init?.method) return new Response('[]')
      return new Response(null, { status: 204 })
    })

    await expect(useAuth().getAppToken()).rejects.toThrow('503')

    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('raises when the answer carries no token', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ expires: 'later' }))
      if (!init?.method) return new Response('[]')
      return new Response(null, { status: 204 })
    })
    await expect(useAuth().getAppToken()).rejects.toThrow('No app token in response')
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('still hands out a token when the cleanup listing fails', async () => {
    // Reaping expired tokens is housekeeping. A server that cannot list them
    // must not stop the user from opening the calendar, which is why that whole
    // block sits in a try with nothing in the catch (#172).
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ token: 'app-1' }))
      if (!init?.method) return new Response('<html>error</html>', { status: 500 })
      return new Response(null, { status: 204 })
    })
    expect(await useAuth().getAppToken()).toBe('app-1')
    expect(deleteCalls()).toHaveLength(0)
  })

  it('releases the in-flight slot after a failure, so the next call retries', async () => {
    // The `finally` that clears the map: without it one rejected creation would
    // be handed to every later caller for the life of the tab (#172).
    let fail = true
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST')
        return fail
          ? new Response('nope', { status: 503, statusText: 'Down' })
          : new Response(JSON.stringify({ token: 'app-2' }))
      if (!init?.method) return new Response('[]')
      return new Response(null, { status: 204 })
    })
    const { getAppToken } = useAuth()
    await expect(getAppToken()).rejects.toThrow('503')
    fail = false
    expect(await getAppToken()).toBe('app-2')
  })
})

describe('revoking the app token', () => {
  it('escapes the token into the DELETE url', async () => {
    // It goes into a query string, so a token carrying + or & would otherwise
    // revoke something else, or nothing (#172).
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ token: 'a+b&c=d', expiresAt: Date.now() + 60_000 })
    )
    useAuth().clearAppToken()
    expect(deleteCalls().map(([url]) => url)).toEqual(['/auth-app/tokens?token=a%2Bb%26c%3Dd'])
  })

  it('does not revoke a token that has already expired', async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'stale', expiresAt: Date.now() - 1_000 }))
    useAuth().clearAppToken()
    expect(deleteCalls()).toHaveLength(0)
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('survives a revocation the server refuses', async () => {
    // Issue #250: the `.catch` on that fetch was executed by no test. The DELETE
    // is sent with `keepalive` while the page is already navigating to the
    // identity provider's logout endpoint, so there is nothing left to handle a
    // rejection - offline, a 401, the server gone - and an unhandled rejection
    // is what the user would get instead of a logout.
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'doomed', expiresAt: Date.now() + 60_000 }))
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') throw new TypeError('Failed to fetch')
      return new Response(null, { status: 204 })
    })

    useAuth().clearAppToken()
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The local entry goes regardless, which is the half the user depends on:
    // the token expires on its own server-side anyway.
    expect(sessionStorage.getItem(KEY)).toBeNull()

    // The `.catch` itself is a deliberate survivor, measured rather than
    // assumed: this test executes it, but removing it changes nothing any
    // assertion here can see. Under this runner an unhandled rejection out of a
    // fire-and-forget call is not surfaced at all - instrumented with the
    // rejection in flight, with and without the `.catch`:
    //
    //     with     node=0 window=0
    //     without  node=0 window=0
    //
    // where `node` counts `process.on('unhandledRejection')` and `window` the
    // `unhandledrejection` events, both with a macrotask to drain the queue. It
    // stays in the code because a real browser does surface it, in a page that
    // is already navigating to the logout endpoint with nothing left to handle
    // it.
  })

  it('drops the local entry even when there is no bearer to revoke with', async () => {
    // A DELETE with no Authorization is a 401, so it is not attempted - but the
    // cached credential has to go regardless (#172).
    sessionStorage.setItem(KEY, JSON.stringify({ token: 'orphan', expiresAt: Date.now() + 60_000 }))
    authStore.accessToken = ''
    useAuth().clearAppToken()
    expect(deleteCalls()).toHaveLength(0)
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })
})

describe('registerTokenRevocationOnLogout', () => {
  it('purges legacy localStorage tokens and revokes the session token on logout', async () => {
    localStorage.setItem(
      'oc-calendar-token:old',
      JSON.stringify({ token: 'legacy', expiresAt: Date.now() + 1000 })
    )
    localStorage.setItem('calendar_subscriptions_p1', '[]')
    registerTokenRevocationOnLogout()
    expect(localStorage.getItem('oc-calendar-token:old')).toBeNull()
    expect(localStorage.getItem('calendar_subscriptions_p1')).toBe('[]')

    await useAuth().getAppToken()
    fetchMock.mockClear()

    // OpenCloud Web clears the access token in the auth store on logout.
    authStore.accessToken = ''
    await nextTick()

    expect(sessionStorage.getItem(KEY)).toBeNull()
    const [[url, init]] = deleteCalls()
    expect(url).toBe('/auth-app/tokens?token=app-1')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer bearer-1')
    expect(init.keepalive).toBe(true)
  })

  it('revokes with the bearer it last saw, not the one it started with', async () => {
    // The test above sets the access token once and then clears it, so the
    // remembered bearer was already right before the watch ever ran and the
    // assignment that keeps it right could be deleted with nothing failing
    // (#172). A real session does not look like that: an OIDC access token
    // lives minutes and is refreshed over and over across a session of hours,
    // so by the time the user logs out the bearer the app started with is long
    // dead - and the DELETE authenticated with it would leave the app token, a
    // Basic credential good for 24 hours, alive on the server.
    await useAuth().getAppToken()
    authStore.accessToken = 'bearer-2' // the identity provider refreshes it
    await nextTick()
    fetchMock.mockClear()

    authStore.accessToken = ''
    await nextTick()

    const [[url, init]] = deleteCalls()
    expect(url).toBe('/auth-app/tokens?token=app-1')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer bearer-2')
  })

  it('revokes once even if the app setup runs more than once', async () => {
    // One watch per tab. Registering a second would send a second DELETE for a
    // token the first one already revoked (#172).
    registerTokenRevocationOnLogout()
    registerTokenRevocationOnLogout()
    await useAuth().getAppToken()
    fetchMock.mockClear()

    authStore.accessToken = ''
    await nextTick()

    expect(deleteCalls()).toHaveLength(1)
  })
})

describe('tokens left over from the rename', () => {
  it('reaps expired tokens under the old label as well as the new one', async () => {
    // The app created its tokens under the label `agenda` until 2.16.0. Nothing
    // else on the server knows about them, so a cleanup that only looks for the
    // current label leaves them to pile up until the account hits its token
    // limit (#84).
    const past = new Date(Date.now() - 60_000).toISOString()
    const future = new Date(Date.now() + 3_600_000).toISOString()
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ token: 'app-1' }))
      if (!init?.method)
        return new Response(
          JSON.stringify([
            { token: 'old-expired', label: 'agenda', expiration_date: past },
            { token: 'new-expired', label: 'calendar', expiration_date: past },
            { token: 'old-valid', label: 'agenda', expiration_date: future },
            { token: 'someone-else', label: 'other-app', expiration_date: past }
          ])
        )
      return new Response(null, { status: 204 })
    })

    await useAuth().getAppToken()

    const deleted = deleteCalls().map(([url]) => url)
    expect(deleted).toContain('/auth-app/tokens?token=old-expired')
    expect(deleted).toContain('/auth-app/tokens?token=new-expired')
    // A valid token under the old label belongs to a tab still using it, and
    // another app's tokens are none of our business.
    expect(deleted).not.toContain('/auth-app/tokens?token=old-valid')
    expect(deleted).not.toContain('/auth-app/tokens?token=someone-else')
  })
})
