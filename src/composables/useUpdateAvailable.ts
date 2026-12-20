import { readonly, ref } from 'vue'
import { reloadPage } from '../utils/reload'

/**
 * Noticing that a new version has been deployed, before the user walks into it.
 *
 * `lazyView` catches the crash, but catching it costs the user a reload in the
 * middle of whatever they were doing. Asking the server now and then what it is
 * serving turns that into a banner they can act on when it suits them.
 *
 * What is compared is the version *and* the entrypoint's hash, not the version
 * alone: a rebuild of the same version - which is most of what a deploy is
 * while something is being fixed - keeps `0.13.0` and changes
 * `remoteEntry-CSOFYvsb.mjs`, and that tab is just as stale.
 *
 * The baseline is whatever the manifest said when the app started, which is the
 * honest answer for an extension: there is no build-time constant to compare
 * against, because the manifest version is produced by the SDK from
 * package.json rather than handed to the bundle.
 */

/** How often to ask while the tab is in front. Ten minutes, as the house pattern says. */
export const CHECK_INTERVAL_MS = 10 * 60 * 1000

const updateAvailable = ref(false)

/** The manifest's signature when the app started, or null until it is first read. */
let baseline: string | null = null
let timer: ReturnType<typeof setInterval> | null = null
let started = false
let onVisible: (() => void) | null = null

interface Manifest {
  version?: unknown
  entrypoint?: unknown
}

export interface UpdateCheckOptions {
  /**
   * Where the manifest is. Derived from this module's own URL by default: the
   * chunk is served from `<app>/js/`, so the manifest is one level up, which
   * holds wherever OpenCloud mounts the app and survives it being moved.
   */
  manifestUrl?: string
  fetchImpl?: typeof fetch
  intervalMs?: number
}

function defaultManifestUrl(): string {
  try {
    // The base is read into a variable first, and that is load-bearing rather
    // than a style choice. Vite resolves `new URL('<literal>', import.meta.url)`
    // at build time as an asset import: written that way, this became
    // `new URL('data:application/json;base64,...')` carrying a frozen copy of
    // src/manifest.json - the source file, not the one the build emits - so
    // every check read the same bytes, the signature never changed and the
    // banner could never appear. Measured in production: the deployed chunk
    // reported version 2.12.0 while the server was serving 2.15.0.
    //
    // With the base in a variable the pattern no longer matches, so the URL is
    // resolved in the browser against the chunk's real location. If a bundler
    // later folds the variable back in, the worst case is the correct runtime
    // behaviour, because by then Vite's transform has already run.
    const moduleUrl: string = import.meta.url
    return new URL('../manifest.json', moduleUrl).href
  } catch {
    // Unreachable from the tests and from a browser (#178, measured): a URL
    // built from this module's own URL always parses. It is here for a host
    // that leaves import.meta.url empty, where a relative path beats throwing
    // out of a function the caller treats as pure.
    return 'manifest.json'
  }
}

/** The signature of what the server is serving right now, or null if it could not be read. */
export async function readSignature(options: UpdateCheckOptions = {}): Promise<string | null> {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  // Equivalent to letting the call below throw, measured (#178): it sits inside
  // the try, and the catch answers the same null. Kept because "there is no way
  // to ask" is a different thing from "the request failed", even if both end in
  // the same silence.
  if (!doFetch) return null

  try {
    const response = await doFetch(options.manifestUrl ?? defaultManifestUrl(), {
      // Without this the week-long `max-age` OpenCloud serves means the browser
      // answers from its own cache and this check could never fire at all.
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) return null

    const manifest = (await response.json()) as Manifest
    const version = typeof manifest.version === 'string' ? manifest.version : ''
    const entrypoint = typeof manifest.entrypoint === 'string' ? manifest.entrypoint : ''
    if (!version && !entrypoint) return null

    return `${version}|${entrypoint}`
  } catch {
    // Offline, a proxy in a bad mood, a deploy halfway through: all of them say
    // nothing about whether there is a new version, so say nothing.
    return null
  }
}

async function check(options: UpdateCheckOptions): Promise<void> {
  const signature = await readSignature(options)
  if (signature === null) return

  // The first answer is what this tab is running, not evidence of a deploy.
  //
  // The `return` is for the reader, not for the logic: having just assigned it,
  // the comparison below cannot be true, so falling through would behave the
  // same. Deleting it is a mutation no test can catch, and that is a property
  // of the arithmetic rather than a gap in the tests - `check` is the only
  // writer of `baseline`, so `signature !== baseline` is false by construction
  // immediately after the assignment.
  if (baseline === null) {
    baseline = signature
    return
  }
  if (signature !== baseline) updateAvailable.value = true
}

/**
 * Start watching. Safe to call more than once: the second call does nothing.
 *
 * Idempotent because the banner is mounted per view - there is no shared layout
 * in an extension - and four views polling the same manifest on four timers is
 * four times the requests for one answer.
 */
export function startUpdateChecks(options: UpdateCheckOptions = {}): void {
  if (started) return
  started = true

  void check(options)

  timer = setInterval(() => {
    // An interval in a background tab is throttled to the point of uselessness,
    // and a tab nobody is looking at has nothing to be told.
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void check(options)
    }
  }, options.intervalMs ?? CHECK_INTERVAL_MS)

  if (typeof document !== 'undefined') {
    // Coming back to the tab is the moment that matters: it is both when a
    // deploy is most likely to have happened since they last looked, and when
    // they are about to click something.
    onVisible = () => {
      if (document.visibilityState === 'visible') void check(options)
    }
    document.addEventListener('visibilitychange', onVisible)
  }
}

export function useUpdateAvailable() {
  return {
    updateAvailable: readonly(updateAvailable),
    reload: reloadPage
  }
}

/** Test seam: forget everything this module remembers between tests. */
export function resetUpdateChecks(): void {
  if (timer !== null) clearInterval(timer)
  // The listener has to go too, or a test that starts the checks twice leaves
  // the first run's closure - and its fetch - alive behind the second.
  if (onVisible !== null && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisible)
  }
  timer = null
  onVisible = null
  started = false
  baseline = null
  updateAvailable.value = false
}
