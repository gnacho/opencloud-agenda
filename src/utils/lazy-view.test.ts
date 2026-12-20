// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lazyView, clearReloadFlag, RELOAD_FLAG, type ReloadEnvironment } from './lazy-view'
import { APP_ID } from '@/constants'
import ViewUnavailable from '../components/ViewUnavailable.vue'

/**
 * What happens to a tab that has outlived a deploy.
 *
 * The bug being covered is not hypothetical: production serves
 * `js/CalendarView-I-BiwXnm.mjs` and a build of main already names the same
 * view `js/CalendarView-BCH6fYy-.mjs`, so the first navigation in a tab that
 * outlived the deploy rejects its dynamic import. Before this, nothing caught that - the route resolved to
 * nothing and mounted nothing, which looks to the user like a click that did
 * not register.
 *
 * The one thing these tests have to pin down is the *count*: reloading is the
 * fix, and reloading again is an infinite loop on a page that is genuinely
 * broken. "It reloads" is not the assertion; "it reloads once" is.
 */

/** A `sessionStorage` that is only a Map, so a test can see what was written. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v),
    read: (k: string) => data.get(k) ?? null
  }
}

function environment(storage: ReloadEnvironment['storage']) {
  const reload = vi.fn()
  const env: () => ReloadEnvironment = () => ({ reload, storage })
  return { env, reload }
}

const ok = { name: 'CalendarView' }
const missingChunk = () =>
  Promise.reject(new TypeError('Failed to fetch dynamically imported module'))

/** Resolving `lazyView` never settles when it reloads, so races need a limit. */
function settledWithin(promise: Promise<unknown>, ms = 20) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r('pending'), ms))])
}

describe('lazyView - the view loads', () => {
  it('hands back whatever the import resolved to', async () => {
    const { env, reload } = environment(fakeStorage())
    const loaded = await lazyView(() => Promise.resolve(ok), env)()
    expect(loaded).toBe(ok)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not touch the flag on a view that loaded', async () => {
    const storage = fakeStorage()
    const { env } = environment(storage)
    await lazyView(() => Promise.resolve(ok), env)()
    // Spending the reload on a success would leave the next real failure with
    // nothing to spend.
    expect(storage.read(RELOAD_FLAG)).toBeNull()
  })
})

describe('lazyView - the chunk is gone', () => {
  it('reloads the page, because the tab is holding a stale entrypoint', async () => {
    const { env, reload } = environment(fakeStorage())
    await settledWithin(lazyView(missingChunk, env)())
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not resolve while it reloads', async () => {
    const { env } = environment(fakeStorage())
    // Resolving anything here mounts it for the instant before the page goes
    // away, which is a flash of an error the user never needed to see.
    const outcome = await settledWithin(lazyView(missingChunk, env)())
    expect(outcome).toBe('pending')
  })

  it('records that the reload was spent', async () => {
    const storage = fakeStorage()
    const { env } = environment(storage)
    await settledWithin(lazyView(missingChunk, env)())
    expect(storage.read(RELOAD_FLAG)).toBe('yes')
  })
})

describe('lazyView - it is still broken after the reload', () => {
  it('does not reload a second time', async () => {
    const { env, reload } = environment(fakeStorage({ [RELOAD_FLAG]: 'yes' }))
    await lazyView(missingChunk, env)()
    // A deploy halfway through, or a chunk missing for any other reason, would
    // otherwise put the page in a reload loop nobody can get out of.
    expect(reload).not.toHaveBeenCalled()
  })

  it('shows the view that explains itself instead of mounting nothing', async () => {
    const { env } = environment(fakeStorage({ [RELOAD_FLAG]: 'yes' }))
    expect(await lazyView(missingChunk, env)()).toBe(ViewUnavailable)
  })

  it('says what happened, so a console has something to show', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { env } = environment(fakeStorage({ [RELOAD_FLAG]: 'yes' }))
    await lazyView(missingChunk, env)()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('lazyView - there is no session storage', () => {
  it('does not reload, having no way to remember doing it', async () => {
    const { env, reload } = environment(null)
    await lazyView(missingChunk, env)()
    expect(reload).not.toHaveBeenCalled()
  })

  it('falls straight through to the explaining view', async () => {
    const { env } = environment(null)
    // Private browsing can take `sessionStorage` away, and a reload loop in a
    // window with no memory would be unbreakable.
    expect(await lazyView(missingChunk, env)()).toBe(ViewUnavailable)
  })
})

describe('clearReloadFlag', () => {
  let storage: ReturnType<typeof fakeStorage>

  beforeEach(() => {
    storage = fakeStorage({ [RELOAD_FLAG]: 'yes' })
  })

  it('gives the next deploy its own reload', async () => {
    const { env, reload } = environment(storage)
    clearReloadFlag(env)
    await settledWithin(lazyView(missingChunk, env)())
    // Without this, one failed view in the morning leaves every deploy for the
    // rest of the tab's life with no reload to spend.
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('survives a window with no storage at all', () => {
    const { env } = environment(null)
    expect(() => clearReloadFlag(env)).not.toThrow()
  })
})

describe('the routes actually use it', () => {
  // Checked as text, like the component tags are, because there is no way to
  // ask a compiled route record whether its loader was wrapped: both shapes are
  // `() => Promise<Component>` and both type-check. A view added later with a
  // plain `() => import(...)` would reintroduce the exact bug this file is
  // about, and nothing else in the suite would notice.
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'index.ts'),
    'utf8'
  )

  it('wraps every lazily loaded route component', () => {
    const bare = [...source.matchAll(/component:\s*\(\)\s*=>\s*import\(/g)]
    expect(bare).toHaveLength(0)
  })

  it('wraps every one of them, however many there are', () => {
    // Counted against the routes themselves rather than against a number
    // written here: a fifth view was added in #134 and the only thing that
    // noticed was this assertion failing on the count.
    const all = [...source.matchAll(/component:/g)]
    const wrapped = [...source.matchAll(/component:\s*lazyView\(/g)]

    expect(all.length).toBeGreaterThan(0)
    expect(wrapped).toHaveLength(all.length)
  })
})

describe('the key the flag is stored under', () => {
  it('names the app, and keeps naming it', () => {
    // sessionStorage is shared with the host and every other extension, so an
    // unprefixed key is a collision waiting to happen. Spelling the prefix out
    // by hand is what let it go on saying `agenda` for a release after the
    // rename (#87): it has to come from the constant.
    expect(RELOAD_FLAG.startsWith(`${APP_ID}:`)).toBe(true)
  })
})
