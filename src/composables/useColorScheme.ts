import { ref, onMounted, onBeforeUnmount, watch, type WatchStopHandle } from 'vue'
import { useThemeStore } from '@opencloud-eu/web-pkg'
import { schemeForBackground } from '@/utils/theme'

/**
 * Keeps native controls - date pickers, selects - on the same scheme as the
 * theme around them.
 *
 * Lifted out of CalendarView unchanged (#77). The caller binds the returned ref
 * to the element whose `color-scheme` should follow the theme.
 */
export function useColorScheme() {
  // `color-scheme` is what native date pickers and selects obey. Left at the CSS
  // default it follows the operating system, which is how a dark picker ended up
  // inside a light dialog (#77).
  //
  // The theme states whether it is dark, so ask it rather than work it out from
  // a colour (#293). Reachable because this app already calls useAuthStore,
  // useUserStore and useConfigStore - the same piniaStores directory - against
  // the running host, so the extension does get the host's pinia instance.

  const rootEl = ref<HTMLElement | null>(null)
  let themeObserver: MutationObserver | null = null
  let stopWatching: WatchStopHandle | null = null

  // Not reachable outside a pinia context - a unit test mounting this bare, or a
  // host that stopped providing the store. The surface colour is then still
  // there to read, so the fallback below is the behaviour this had before.
  const themeStore = (() => {
    try {
      return useThemeStore()
    } catch {
      return null
    }
  })()

  function syncColorScheme() {
    if (!rootEl.value) return
    if (themeStore) {
      rootEl.value.style.colorScheme = themeStore.currentTheme.isDark ? 'dark' : 'light'
      return
    }
    // Derived from the theme's own surface colour. A mid-grey surface, or one
    // behind a background image, is a guess here and a fact above.
    const surface = getComputedStyle(document.documentElement).getPropertyValue('--oc-role-surface')
    rootEl.value.style.colorScheme = schemeForBackground(surface)
  }

  onMounted(() => {
    syncColorScheme()
    if (themeStore) {
      // The store is reactive, so the theme changing is a value changing.
      stopWatching = watch(() => themeStore.currentTheme.isDark, syncColorScheme)
      return
    }
    // Without it: OpenCloud rewrites the custom properties in place when the
    // theme changes, and that shows up as an attribute change on <html> rather
    // than as an event.
    themeObserver = new MutationObserver(syncColorScheme)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class']
    })
  })

  onBeforeUnmount(() => {
    themeObserver?.disconnect()
    themeObserver = null
    stopWatching?.()
    stopWatching = null
  })

  return { rootEl, syncColorScheme }
}
