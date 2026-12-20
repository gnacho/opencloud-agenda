import { describe, it, expect, vi, beforeEach } from 'vitest'
import { reactive, nextTick } from 'vue'

const authStore = reactive({ accessToken: 'bearer-1' })
const userStore = reactive({
  user: { id: 'p1', onPremisesSamAccountName: 'alice' } as {
    id: string
    onPremisesSamAccountName: string
  } | null
})

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => authStore,
  useUserStore: () => userStore,
  useConfigStore: () => ({ serverUrl: 'https://cloud.example' })
}))

// Node's own Web Storage globals are not usable under vitest — stub both.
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
