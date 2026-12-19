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

function mountDialog(options: { buttons?: number; withAutofocus?: boolean; empty?: boolean } = {}) {
  const { buttons = 3, withAutofocus = false, empty = false } = options
  host = document.createElement('div')
  document.body.appendChild(host)

  const Dialog = defineComponent({
    setup() {
      const dialogEl = ref<HTMLElement | null>(null)
      useDialogA11y(dialogEl, () => onClose())
      return () =>
        h('div', { ref: dialogEl, role: 'dialog', 'aria-modal': 'true' }, [
          ...(empty
            ? [h('p', 'nothing to focus')]
            : Array.from({ length: buttons }, (_, i) =>
                h(
                  'button',
                  {
                    id: `b${i}`,
                    ...(withAutofocus && i === 1 ? { autofocus: '' } : {}),
                  },
                  `b${i}`,
                ),
              )),
        ])
    },
  })

  app = createApp(Dialog)
  app.mount(host)
  return host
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

  it('stops listening once unmounted', () => {
    mountDialog()
    app?.unmount()
    app = null
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).not.toHaveBeenCalled()
  })
})
