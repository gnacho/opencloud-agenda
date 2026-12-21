import { onMounted, onBeforeUnmount, type Ref } from 'vue'

/**
 * The keyboard half of a modal dialog.
 *
 * `role="dialog"` and `aria-modal` are markup and belong in each template. What
 * cannot be expressed in markup is behaviour: Escape closes, Tab stays inside,
 * focus starts in the dialog and goes back where it came from. Those four were
 * missing from every dialog in the app, which is what made them unusable
 * without a mouse.
 *
 * It lives in a composable rather than a wrapper component because the five
 * dialogs have unrelated layouts, and wrapping them would have meant
 * restructuring markup that works in order to fix behaviour that does not.
 */

/** Elements that can hold focus, in document order. `[hidden]` is excluded because it is not focusable. */
const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    // offsetParent is null for a display:none ancestor, which is how a
    // dialog's hidden branches (a confirmation step, a collapsed section)
    // stay out of the tab order. The second arm keeps the element that holds
    // focus even once it is hidden: dropping it would leave the focused control
    // in no list, matching neither end, and Tab would walk out of the dialog.
    //
    // Note for whoever tests this (#274): happy-dom does not implement
    // offsetParent - every element answers `undefined`, in or out of the
    // document, hidden or not - and `undefined !== null` is true, so this
    // filter passes everything unless a test defines the property itself.
    // A computed style is no better there: a button inside a display:none div
    // still reports `display: inline-block`. useDialogA11y.test.ts defines
    // offsetParent per element, which is the browser contract this relies on.
    (el) => el.offsetParent !== null || el === document.activeElement
  )
}

export function useDialogA11y(dialogRef: Ref<HTMLElement | null>, onClose: () => void) {
  // Captured before the dialog takes focus, restored on unmount: without it,
  // closing a dialog drops focus on <body> and keyboard navigation restarts
  // from the top of the page.
  let previouslyFocused: HTMLElement | null = null

  function onKeydown(e: KeyboardEvent) {
    const root = dialogRef.value
    if (!root) return

    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      return
    }

    if (e.key !== 'Tab') return

    const items = focusableIn(root)
    if (items.length === 0) {
      // Nothing to move to, so Tab must not leave the dialog either.
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement as HTMLElement | null

    // Focus outside the dialog (the browser moved it, or it was never set)
    // is pulled back in rather than left where it is.
    if (!active || !root.contains(active)) {
      e.preventDefault()
      first.focus()
      return
    }
    if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    } else if (e.shiftKey && active === first) {
      e.preventDefault()
      last.focus()
    }
  }

  onMounted(() => {
    previouslyFocused = document.activeElement as HTMLElement | null
    document.addEventListener('keydown', onKeydown, true)
    const root = dialogRef.value
    if (!root) return
    // An explicit autofocus wins; otherwise the first control, and the dialog
    // itself when it has none, so the screen reader announces it.
    const autofocus = root.querySelector<HTMLElement>('[autofocus]')
    const target = autofocus ?? focusableIn(root)[0] ?? root
    if (target === root && !root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1')
    target.focus()
  })

  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeydown, true)
    // Only if the element is still in the document: restoring focus to a node
    // that has been removed throws focus onto <body>, which is what this is
    // meant to avoid.
    if (previouslyFocused?.isConnected) previouslyFocused.focus()
  })
}
