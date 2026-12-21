import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, ref, type App } from 'vue'
import { useDialogA11y } from './useDialogA11y'

/**
 * Mounted for real rather than stubbed: focus and keydown are browser
 * behaviour, and a test that asserted on the composable's own bookkeeping
 * would pass while the dialog stayed unusable.
 */

let app: App | null = null
let host: HTMLElement | null = null
const onClose = vi.fn()

function mountDialog(
  options: { buttons?: number; withAutofocus?: boolean; empty?: boolean; rootless?: boolean } = {}
) {
  const { buttons = 3, withAutofocus = false, empty = false, rootless = false } = options
  host = document.createElement('div')
  document.body.appendChild(host)

  const Dialog = defineComponent({
    setup() {
      const dialogEl = ref<HTMLElement | null>(null)
      useDialogA11y(dialogEl, () => onClose())
      // What a `v-if="open"` leaves behind: the composable is live and the ref
      // it was given is never filled.
      if (rootless) return () => h('p', 'the dialog is closed')
      return () =>
        h('div', { ref: dialogEl, role: 'dialog', 'aria-modal': 'true' }, [
          ...(empty
            ? [h('p', 'nothing to focus')]
            : Array.from({ length: buttons }, (_, i) =>
                h(
                  'button',
                  {
                    id: `b${i}`,
                    ...(withAutofocus && i === 1 ? { autofocus: '' } : {})
                  },
                  `b${i}`
                )
              ))
        ])
    }
  })

  app = createApp(Dialog)
  app.mount(host)
  return host
}

/**
 * Give an element the `offsetParent` a browser would give something it is not
 * displaying.
 *
 * Measured for #274: happy-dom does not implement the property at all - every
 * element answers `undefined`, in or out of the document, inside a
 * `display:none` parent or not - and `undefined !== null` is true, so the
 * filter in `focusableIn` passes everything here. Nor is a computed style any
 * better: a button inside a hidden div still reports `display: inline-block`.
 * What a test can hold the code to is `offsetParent` itself, whose contract is
 * defined per element, which is exactly what is defined here.
 */
function hide(el: HTMLElement) {
  el.style.display = 'none'
  Object.defineProperty(el, 'offsetParent', { get: () => null, configurable: true })
}

function pressTab(shiftKey = false) {
  const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
  document.dispatchEvent(e)
  return e
}

beforeEach(() => {
  onClose.mockReset()
  document.body.innerHTML = ''
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('useDialogA11y', () => {
  it('moves focus into the dialog on mount', () => {
    mountDialog()
    expect(document.activeElement?.id).toBe('b0')
  })

  it('honours an explicit autofocus over the first control', () => {
    mountDialog({ withAutofocus: true })
    expect(document.activeElement?.id).toBe('b1')
  })

  it('focuses the dialog itself when it has no controls', () => {
    const el = mountDialog({ empty: true })
    const dialog = el.querySelector('[role="dialog"]') as HTMLElement
    expect(document.activeElement).toBe(dialog)
    // Needed for a div to be focusable at all, and -1 keeps it out of the
    // tab order of the page behind.
    expect(dialog.getAttribute('tabindex')).toBe('-1')
  })

  it('closes on Escape', () => {
    mountDialog()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not close on any other key', () => {
    mountDialog()
    for (const key of ['Enter', 'a', 'ArrowDown', 'Esc']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    }
    expect(onClose).not.toHaveBeenCalled()
  })

  it('wraps Tab from the last control back to the first', () => {
    const el = mountDialog()
    ;(el.querySelector('#b2') as HTMLElement).focus()
    const e = pressTab()
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b0')
  })

  it('wraps Shift+Tab from the first control to the last', () => {
    const el = mountDialog()
    ;(el.querySelector('#b0') as HTMLElement).focus()
    const e = pressTab(true)
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b2')
  })

  it('leaves Tab alone in the middle of the dialog', () => {
    // The browser's own handling is correct there; preventing it would break
    // the normal order.
    const el = mountDialog()
    ;(el.querySelector('#b1') as HTMLElement).focus()
    const e = pressTab()
    expect(e.defaultPrevented).toBe(false)
    expect(document.activeElement?.id).toBe('b1')
  })

  it('pulls focus back in when it has escaped the dialog', () => {
    const outside = document.createElement('button')
    outside.id = 'outside'
    document.body.appendChild(outside)
    mountDialog()
    outside.focus()
    expect(document.activeElement?.id).toBe('outside')
    const e = pressTab()
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b0')
  })

  it('restores focus to whatever opened it', () => {
    const opener = document.createElement('button')
    opener.id = 'opener'
    document.body.appendChild(opener)
    opener.focus()

    mountDialog()
    expect(document.activeElement?.id).toBe('b0')

    app?.unmount()
    app = null
    expect(document.activeElement?.id).toBe('opener')
  })

  it('keeps Tab inside a dialog that has nothing to focus', () => {
    // Issue #274: nothing to move to, and Tab must still not leave. A dialog
    // that is only text while it loads is a real state, and the key that would
    // walk out of it is the one being held.
    const el = mountDialog({ empty: true })
    const dialog = el.querySelector('[role="dialog"]') as HTMLElement
    expect(document.activeElement).toBe(dialog)

    const e = pressTab()

    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog)
  })

  it('leaves a control the browser is not displaying out of the cycle', () => {
    // Issue #274: `el.offsetParent !== null`, the arm that keeps a dialog's
    // hidden branches - a confirmation step, a collapsed section - out of the
    // tab order. The last control is the hidden one, so that Tab from the last
    // *visible* one is the thing being asked: with the filter it wraps round,
    // without it the key walks out of the dialog into the page behind.
    const el = mountDialog({ buttons: 3 })
    hide(el.querySelector('#b2') as HTMLElement)
    const b1 = el.querySelector('#b1') as HTMLElement
    b1.focus()

    const e = pressTab()

    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b0')
  })

  it('still counts the control holding focus after it is hidden', () => {
    // Issue #274: the `|| el === document.activeElement` arm, which had never
    // run. A section can be collapsed while the focus is still inside it, and
    // dropping that element from the list breaks the trap at the worst moment:
    // the focused control is then in no list, matches neither end, and Tab
    // leaves the dialog.
    const el = mountDialog({ buttons: 2 })
    const b1 = el.querySelector('#b1') as HTMLElement
    b1.focus()
    hide(b1)

    const e = pressTab()

    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b0')
  })

  it('does nothing at all when there is no dialog element to guard', () => {
    // Issue #274: `dialogRef` is filled by the template, so a dialog whose root
    // sits behind a v-if has a null ref - on mount, and for every keydown that
    // arrives while it is closed, since the listener is on `document` and lives
    // until unmount. Both guards are for that, and a keystroke aimed at the page
    // behind must not be answered, or thrown on.
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()

    mountDialog({ rootless: true })

    // Focus was not taken from the page: there was nothing to give it to.
    expect(document.activeElement).toBe(outside)

    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    expect(() => document.dispatchEvent(esc)).not.toThrow()
    const tab = pressTab()

    expect(onClose).not.toHaveBeenCalled()
    expect(esc.defaultPrevented).toBe(false)
    expect(tab.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(outside)
  })

  it('stops listening once unmounted', () => {
    mountDialog()
    app?.unmount()
    app = null
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).not.toHaveBeenCalled()
  })
})
