// @vitest-environment jsdom
//
// The module exists so that a test can watch a reload happen - its own comment
// says so - and until #129 nothing watched this one. Every other test in the
// app mocks it, so a `reloadPage` that stopped reloading left all 908 passing,
// measured. The one way out of a stale tab after a release deserves better.
//
// jsdom rather than the happy-dom this suite otherwise uses: happy-dom actually
// performs navigation for `location.reload()` and logs it as an unhandled
// error, while jsdom raises "not implemented" without touching the document.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { reloadPage } from './reload'

afterEach(() => vi.restoreAllMocks())

describe('reloading the page', () => {
  it('asks the browser to reload', () => {
    // Not spied on directly: the property is not configurable under jsdom,
    // which is the whole reason this module is a module. Redefined for the
    // length of one test and restored by hand.
    const reload = vi.fn()
    const original = Object.getOwnPropertyDescriptor(window, 'location')
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload }
    })
    try {
      reloadPage()
      expect(reload).toHaveBeenCalledTimes(1)
    } finally {
      if (original) Object.defineProperty(window, 'location', original)
    }
  })
})
