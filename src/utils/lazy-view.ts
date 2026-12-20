import type { Component } from 'vue'
import ViewUnavailable from '../components/ViewUnavailable.vue'
import { reloadPage } from './reload'
import { APP_ID } from '@/constants'

/**
 * Loading a route's component in a tab that has outlived a deploy.
 *
 * Vite names every chunk after a hash of its contents, and a deploy replaces
 * the lot: `CalendarView-I-BiwXnm.mjs` is what production serves today and a build of
 * main already names it `CalendarView-BCH6fYy-.mjs`. A tab opened beforehand still holds the old entrypoint, so the
 * first navigation asks for a file that no longer exists, the dynamic import
 * rejects, and the route mounts nothing at all. Nothing in the app noticed:
 * there was no error handler of any kind, so it was a line in the console and a
 * navigation that silently did nothing.
 *
 * Two answers, in this order:
 *
 * 1. Reload once. The old entrypoint is the whole problem and a reload fetches
 *    the current one, which is why this works at all. Once per session, though,
 *    tracked in `sessionStorage`: a chunk can also be missing because the
 *    deploy is still in flight or because something upstream is broken, and a
 *    page that reloads itself forever over that is worse than the bug.
 * 2. Having spent that, show something. The host mounts whatever the route
 *    resolves to, so resolving to a component that explains itself is the only
 *    way an extension gets an error boundary: we do not own the app root or the
 *    `<router-view>`, OpenCloud does, so there is nowhere to put one.
 *
 * `ViewUnavailable` is imported statically on purpose. A fallback that lived in
 * a chunk of its own would be fetched over the same network, from the same
 * deploy, and would be missing for exactly the same reason.
 */

/**
 * Key of the once-per-session flag. Namespaced: `sessionStorage` is shared with
 * the host, so the prefix has to name this app and keep naming it. Written out
 * by hand, it went on saying `agenda` for a release after the app stopped being
 * called that (#87), which is what `APP_ID` is for.
 */
export const RELOAD_FLAG = `${APP_ID}:reloaded-after-a-failed-view`

/**
 * The pieces of the browser this needs, injectable so that a test can watch
 * them. Replacing `window.location` wholesale in jsdom works but leaks into
 * every test in the file, and stubbing `window` itself breaks mounting
 * outright - jsdom's event constructors go with it.
 */
export interface ReloadEnvironment {
  reload: () => void
  storage: Pick<Storage, 'getItem' | 'setItem'> | null
}

function browserEnvironment(): ReloadEnvironment {
  return {
    reload: reloadPage,
    // Private browsing can make this throw on access rather than on use.
    storage: (() => {
      try {
        return window.sessionStorage
      } catch {
        return null
      }
    })()
  }
}

export function lazyView(
  load: () => Promise<unknown>,
  environment: () => ReloadEnvironment = browserEnvironment
): () => Promise<Component> {
  return async () => {
    try {
      return (await load()) as Component
    } catch (error) {
      const { reload, storage } = environment()

      // No storage means no way to remember having reloaded, and a reload loop
      // is worse than a failed view, so don't.
      const spent = storage?.getItem(RELOAD_FLAG) === 'yes'
      if (storage && !spent) {
        storage.setItem(RELOAD_FLAG, 'yes')
        reload()
        // The navigation is over; resolving anything here would mount it for
        // the instant before the page goes away.
        return new Promise<Component>(() => {})
      }

      console.error(`${APP_ID}: a view failed to load`, error)
      return ViewUnavailable
    }
  }
}

/**
 * Called once the app is running to let the next deploy have its own reload.
 *
 * Without this the flag is spent for the life of the tab: one failed view in
 * the morning and the reload is gone for every deploy until the tab is closed.
 */
export function clearReloadFlag(environment: () => ReloadEnvironment = browserEnvironment): void {
  try {
    const { storage } = environment()
    storage?.setItem(RELOAD_FLAG, 'no')
  } catch {
    // Not worth failing a boot over.
  }
}
