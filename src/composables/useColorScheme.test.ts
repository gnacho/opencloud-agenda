// @vitest-environment happy-dom
//
// #129: this composable exists because of a real defect - a dark date picker
// inside a light dialog - and pinning its result to 'dark' left 907 of 908
// tests passing. OpenCloud has no theme class to key on, so the scheme is
// derived from the theme's own surface colour, and the derivation is the thing
// worth holding still.
//
// Mounted in a throwaway component because the composable registers lifecycle
// hooks: calling it bare would warn and never clean up.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { useColorScheme } from './useColorScheme'

// One host for every case, because `bound: false` - the element ref never
// filled - is a real state: the view exposes syncColorScheme so a dialog can
// call it when it opens, which can happen before the ref exists.
const Host = defineComponent({
  props: { bound: { type: Boolean, default: true } },
  setup(props) {
    const { rootEl, syncColorScheme } = useColorScheme()
    return () =>
      h('div', { ref: props.bound ? rootEl : undefined, onClick: syncColorScheme }, 'host')
  }
})

/** Mounts a host whose root element is the one the composable drives. */
function mountHost(bound = true) {
  return mount(Host, { props: { bound }, attachTo: document.body })
}

/** The custom property the host application rewrites when the theme changes. */
function themeSurface(color: string) {
  document.documentElement.style.setProperty('--oc-role-surface', color)
}

afterEach(() => {
  document.documentElement.style.removeProperty('--oc-role-surface')
  vi.restoreAllMocks()
})

describe('keeping native controls on the theme of the dialog around them', () => {
  it('asks for a dark scheme under a dark theme', () => {
    themeSurface('#1b1b1b')
    const wrapper = mountHost()

    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('dark')
  })

  it('asks for a light scheme under a light theme', () => {
    themeSurface('#ffffff')
    const wrapper = mountHost()

    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('light')
  })

  it('sets it on mount rather than waiting for a theme change', () => {
    // Left at the CSS default it follows the operating system, which is how a
    // dark picker ended up inside a light dialog in the first place.
    themeSurface('#ffffff')
    const wrapper = mountHost()

    expect((wrapper.element as HTMLElement).style.colorScheme).not.toBe('')
  })

  it('follows the theme being rewritten in place', async () => {
    // The host rewrites the custom properties rather than emitting an event,
    // so the only notice is an attribute change on <html>.
    themeSurface('#ffffff')
    const wrapper = mountHost()
    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('light')

    themeSurface('#1b1b1b')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('dark')
  })

  it('does not write to the element of a view that is gone', async () => {
    themeSurface('#ffffff')
    const wrapper = mountHost()
    const el = wrapper.element as HTMLElement

    wrapper.unmount()
    themeSurface('#1b1b1b')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(el.style.colorScheme).toBe('light')
  })

  it('leaves no observer behind watching the document', () => {
    // Measured: the assertion above passes with the disconnect removed, because
    // Vue empties the template ref on unmount and the guard then does the
    // hiding. What the disconnect actually prevents is an observer of <html>
    // living on for the life of the page, once per view that was ever mounted,
    // and the only way to see that is the browser API itself.
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const wrapper = mountHost()

    wrapper.unmount()

    expect(disconnect).toHaveBeenCalled()
  })

  it('does nothing before the element it drives exists', async () => {
    const wrapper = mountHost(false)
    await nextTick()

    await expect(wrapper.find('div').trigger('click')).resolves.toBeUndefined()
  })
})
