import { onBeforeUnmount } from 'vue'
import { formatEventRange } from '@/utils/eventFormat'
import type { CalendarEvent } from '@/services/caldav'
import { useI18n } from '@/composables/useI18n'

/**
 * The tooltip the grid shows while pointing at, or focused on, an event.
 *
 * Lifted out of CalendarView unchanged (#77). It owns one element appended to
 * <body>, because FullCalendar's scroll containers clip anything rendered
 * inside the grid, and it has to be torn down with the view: a tooltip left in
 * <body> by an unmounted component outlives whatever explained it.
 */
export function useEventTooltip() {
  const { localeTag } = useI18n()

  // Month view truncates titles, and subscription events are read-only so there is
  // no dialog to open. The tooltip is the only way to read the full entry there.

  const DESC_LIMIT = 400
  // One shared tooltip for the whole grid, so it needs a stable id for the
  // aria-describedby of whichever event is pointing at it.
  const TOOLTIP_ID = 'calendar-event-tooltip'

  let tooltipEl: HTMLDivElement | null = null

  function ensureTooltip(): HTMLDivElement {
    if (!tooltipEl) {
      // Appended to <body> rather than the component root: FullCalendar's scroll
      // containers would clip a tooltip rendered inside the grid.
      tooltipEl = document.createElement('div')
      tooltipEl.className = 'calendar-event-tooltip'
      tooltipEl.id = TOOLTIP_ID
      tooltipEl.setAttribute('role', 'tooltip')
      tooltipEl.hidden = true
      document.body.appendChild(tooltipEl)
    }
    return tooltipEl
  }

  function fillTooltip(ev: CalendarEvent) {
    const el = ensureTooltip()
    el.replaceChildren()
    const addLine = (text: string | undefined, cls: string) => {
      if (!text) return
      const line = document.createElement('div')
      line.className = cls
      // textContent, never innerHTML — subscription feeds are third-party content
      line.textContent = text.length > DESC_LIMIT ? text.slice(0, DESC_LIMIT) + '…' : text
      el.appendChild(line)
    }
    addLine(ev.title, 'tt-title')
    addLine(formatEventRange(ev, localeTag()), 'tt-time')
    addLine(ev.location, 'tt-location')
    addLine(ev.description, 'tt-desc')
  }

  function positionTooltip(x: number, y: number) {
    const el = ensureTooltip()
    const pad = 12
    const rect = el.getBoundingClientRect()
    let left = x + pad
    let top = y + pad
    // Flip to the other side of the cursor when the tooltip would leave the viewport
    if (left + rect.width > window.innerWidth - pad) left = x - rect.width - pad
    if (top + rect.height > window.innerHeight - pad) top = y - rect.height - pad
    el.style.left = `${Math.max(pad, left)}px`
    el.style.top = `${Math.max(pad, top)}px`
  }

  /**
   * Place the tooltip against an element rather than the cursor.
   *
   * The keyboard has no cursor, so the focused event's own box is what the
   * tooltip hangs off. Reusing positionTooltip keeps the viewport flipping in
   * one place.
   */
  function positionTooltipAt(el: HTMLElement) {
    const rect = el.getBoundingClientRect()
    positionTooltip(rect.left, rect.bottom)
  }

  function hideTooltip() {
    if (tooltipEl) tooltipEl.hidden = true
  }

  // A tooltip left visible while the grid scrolls away would float over unrelated
  // content, so any scroll dismisses it.
  window.addEventListener('scroll', hideTooltip, true)

  onBeforeUnmount(() => {
    window.removeEventListener('scroll', hideTooltip, true)
    tooltipEl?.remove()
    tooltipEl = null
  })

  /** Reveals it, creating the element on the first call. */
  function showTooltip() {
    ensureTooltip().hidden = false
  }

  return {
    TOOLTIP_ID,
    fillTooltip,
    showTooltip,
    positionTooltip,
    positionTooltipAt,
    hideTooltip
  }
}
