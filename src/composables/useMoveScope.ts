import { ref, computed } from 'vue'
import { useI18n } from '@/composables/useI18n'
import type { CalendarEvent } from '@/services/caldav'

/**
 * The question a drag or a resize asks when the event belongs to a series, and
 * the three different operations its three answers map to.
 *
 * Lifted out of CalendarView unchanged (#77). The revert the caller hands over
 * is what puts the event back when the write fails or the question is
 * dismissed: FullCalendar has already moved it on screen by then.
 */
export function useMoveScope(deps: {
  updateInstance: (event: CalendarEvent) => Promise<void>
  updateSeriesFrom: (event: CalendarEvent) => Promise<void>
  moveSeries: (event: CalendarEvent, originalStart: Date) => Promise<void>
  /** Re-reads the range on screen, so what is shown is what was stored. */
  loadEvents: (start: Date, end: Date) => Promise<void>
  /**
   * Read when the reload happens, not once at setup: the caller keeps the range
   * in a variable it rebinds on every view change, and a snapshot taken here
   * stayed on the one it held before the first of those (#229).
   */
  currentRange: () => { start: Date; end: Date }
}) {
  const { updateInstance, updateSeriesFrom, moveSeries, loadEvents, currentRange } = deps
  const { t } = useI18n()

  // Dragging an event of a series used to rewrite the whole series. Ask first,
  // the same way saving and deleting do.
  interface MovePrompt {
    /** The event as the calendar had it, before the drag. */
    original: CalendarEvent
    /** The event after the drag. */
    moved: CalendarEvent
    revert: () => void
  }

  const movePrompt = ref<MovePrompt | null>(null)
  const moveBusy = ref(false)
  const moveError = ref<string | null>(null)

  const moveOptions = computed(() => [
    {
      id: 'this',
      label: t('This event'),
      hint: t('Only this event changes. The rest of the series stays as it is.')
    },
    {
      id: 'following',
      label: t('This and following events'),
      hint: t('This event and the ones after it change. The earlier ones stay.')
    },
    {
      id: 'all',
      label: t('All events'),
      hint: t('The whole series changes, earlier events included.')
    }
  ])

  function promptMoveScope(original: CalendarEvent, moved: CalendarEvent, revert: () => void) {
    moveError.value = null
    movePrompt.value = { original, moved, revert }
  }

  async function applyMoveScope(scope: string) {
    const pending = movePrompt.value
    if (!pending) return
    // An id that is not one of the three used to fall through to moveSeries,
    // the widest write there is (#106). The dialog is generic and emits the
    // caller's own ids, so the check belongs here.
    if (scope !== 'this' && scope !== 'following' && scope !== 'all') return
    moveBusy.value = true
    moveError.value = null
    try {
      // The third test is redundant with the guard above and survives a mutation
      // sweep for that reason: it is here so the three answers read as three
      // branches, rather than two and a remainder.
      if (scope === 'this') await updateInstance(pending.moved)
      else if (scope === 'following') await updateSeriesFrom(pending.moved)
      else if (scope === 'all') await moveSeries(pending.moved, pending.original.start)
      // The server is the truth: reload whatever the operation wrote, so the
      // calendar shows exactly what is stored, not an optimistic guess.
      const range = currentRange()
      await loadEvents(range.start, range.end)
      movePrompt.value = null
    } catch (e: unknown) {
      pending.revert()
      moveError.value = e instanceof Error ? e.message : String(e)
    } finally {
      moveBusy.value = false
    }
  }

  function cancelMoveScope() {
    movePrompt.value?.revert()
    movePrompt.value = null
    moveError.value = null
  }

  return {
    movePrompt,
    moveBusy,
    moveError,
    moveOptions,
    promptMoveScope,
    applyMoveScope,
    cancelMoveScope
  }
}
