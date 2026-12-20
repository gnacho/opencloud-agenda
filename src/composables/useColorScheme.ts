import { ref, onMounted, onBeforeUnmount } from 'vue'
import { schemeForBackground } from '@/utils/theme'

/**
 * Keeps native controls - date pickers, selects - on the same scheme as the
 * theme around them.
 *
 * Lifted out of CalendarView unchanged (#77). The caller binds the returned ref
 * to the element whose `color-scheme` should follow the theme.
 */
export function useColorScheme() {
  // OpenCloud has no theme class to key on, so `color-scheme` — which native date
  // pickers and selects obey — is derived from the theme's own surface colour.
  // Left at the CSS default it follows the operating system, which is how a dark
  // picker ended up inside a light dialog.

  const rootEl = ref<HTMLElement | null>(null)
  let themeObserver: MutationObserver | null = null

  function syncColorScheme() {
    if (!rootEl.value) return
    const surface = getComputedStyle(document.documentElement).getPropertyValue('--oc-role-surface')
    rootEl.value.style.colorScheme = schemeForBackground(surface)
  }

  onMounted(() => {
    syncColorScheme()
    // OpenCloud rewrites the custom properties in place when the theme changes;
    // that shows up as an attribute change on <html>, not as an event.
    themeObserver = new MutationObserver(syncColorScheme)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class']
    })
  })

  onBeforeUnmount(() => {
    themeObserver?.disconnect()
    themeObserver = null
  })

  return { rootEl, syncColorScheme }
}
