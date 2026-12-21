// @vitest-environment happy-dom
//
// #293: the sibling file covers the fallback - no pinia, scheme worked out from
// the surface colour - because that is what a bare mount gets. This one covers
// the path production takes, where the host's theme store answers directly.
//
// The case that separates the two is a theme whose surface does not look like
// its own answer: the derivation reads brightness, so a dark theme on a mid
// surface, or one sitting behind a background image, is a guess. Every test
// here sets a surface that disagrees with the store, so a pass can only come
// from the store having been asked.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { defineComponent, h, nextTick, reactive } from 'vue'
import { mount } from '@vue/test-utils'

const holder = vi.hoisted(() => ({ theme: { isDark: false } }))
vi.mock('@opencloud-eu/web-pkg', () => ({
  useThemeStore: () => ({ currentTheme: holder.theme })
}))
holder.theme = reactive(holder.theme)

const { useColorScheme } = await import('./useColorScheme')

const Host = defineComponent({
  setup() {
    const { rootEl } = useColorScheme()
    return () => h('div', { ref: rootEl }, 'host')
  }
})

function mountHost() {
  return mount(Host, { attachTo: document.body })
}

/** A surface colour that contradicts the store, so only the store can be right. */
function contradictingSurface(color: string) {
  document.documentElement.style.setProperty('--oc-role-surface', color)
}

afterEach(() => {
  holder.theme.isDark = false
  document.documentElement.style.removeProperty('--oc-role-surface')
  vi.restoreAllMocks()
})

describe('taking the scheme from the theme rather than from a colour', () => {
  it('is dark under a dark theme whose surface reads as light', () => {
    holder.theme.isDark = true
    contradictingSurface('#ffffff')

    expect((mountHost().element as HTMLElement).style.colorScheme).toBe('dark')
  })

  it('is light under a light theme whose surface reads as dark', () => {
    holder.theme.isDark = false
    contradictingSurface('#111111')

    expect((mountHost().element as HTMLElement).style.colorScheme).toBe('light')
  })

  it('follows the theme being switched', async () => {
    contradictingSurface('#ffffff')
    const wrapper = mountHost()
    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('light')

    holder.theme.isDark = true
    await nextTick()

    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('dark')
  })

  it('does not also watch <html> for attribute changes', () => {
    // Counting rather than timing: with the store answering, the observer is
    // dead weight, and leaving it in place would make a later regression here
    // invisible - the attributes it watches change on every theme switch, so
    // the fallback would quietly keep the element right on its own.
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    mountHost()

    expect(observe).not.toHaveBeenCalled()
  })

  it('stops following the theme once the component is gone', async () => {
    // Deliberate survivor: this one passes against the old code too, because
    // code that never follows the store cannot be caught still following it
    // after unmount. It is here for the leak, not for the difference - the
    // other four are what pin the behaviour (4 of 5 fail without the fix).
    contradictingSurface('#ffffff')
    const wrapper = mountHost()
    const element = wrapper.element as HTMLElement
    expect(element.style.colorScheme).toBe('light')

    wrapper.unmount()
    holder.theme.isDark = true
    await nextTick()

    expect(element.style.colorScheme).toBe('light')
  })
})
