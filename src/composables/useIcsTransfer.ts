import { ref, type Ref } from 'vue'
import { findCalendarByHref } from '@/utils/calendarMatch'
import { countEvents, exportFileName } from '@/services/icsTransfer'
import { useI18n } from '@/composables/useI18n'
import type { Calendar } from '@/services/caldav'

interface ImportReport {
  imported: number
  failed: unknown[]
  skipped: unknown[]
}

/**
 * Importing an .ics file into the active calendar, and exporting it back out.
 *
 * Lifted out of CalendarView unchanged (#77). The view keeps the file input and
 * the status line in its template; what moved is the work behind them, which is
 * where the counts, the three separate failure cases and the object URL live.
 */
export function useIcsTransfer(deps: {
  calendars: Ref<Calendar[]>
  activeCalendarHref: Ref<string | null>
  /** Re-reads the grid, so an import shows up without a page reload. */
  reload: () => Promise<void>
  // Taken from useCalendar by the caller rather than imported here: they are
  // bound to that composable's state, not free functions.
  importIcs: (href: string, ics: string) => Promise<ImportReport>
  exportIcs: (href: string) => Promise<string>
}) {
  const { calendars, activeCalendarHref, reload, importIcs, exportIcs } = deps
  const { t } = useI18n()

  const importInputRef = ref<HTMLInputElement | null>(null)
  const transferBusy = ref(false)
  const transferMessage = ref<string | null>(null)

  function activeCalendar() {
    return findCalendarByHref(calendars.value, activeCalendarHref.value ?? '')
  }

  function pickImportFile() {
    transferMessage.value = null
    importInputRef.value?.click()
  }

  async function handleImportFile(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    // Cleared right away so picking the same file twice fires change again.
    input.value = ''
    const href = activeCalendarHref.value
    if (!file || !href) return

    transferBusy.value = true
    transferMessage.value = t('Importing…')
    try {
      const { imported, failed, skipped } = await importIcs(href, await file.text())
      const parts = [t('Imported %{count} events').replace('%{count}', String(imported))]
      if (failed.length) {
        parts.push(t('%{count} could not be written').replace('%{count}', String(failed.length)))
      }
      if (skipped.length) {
        parts.push(t('%{count} were not importable').replace('%{count}', String(skipped.length)))
      }
      transferMessage.value = parts.join('. ')
      if (imported > 0) await reload()
    } catch (err: unknown) {
      transferMessage.value = err instanceof Error ? err.message : String(err)
    } finally {
      transferBusy.value = false
    }
  }

  async function handleExport() {
    const cal = activeCalendar()
    const href = activeCalendarHref.value
    if (!cal || !href) return

    transferBusy.value = true
    transferMessage.value = t('Exporting…')
    try {
      const ics = await exportIcs(href)
      const count = countEvents(ics)
      const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = exportFileName(cal.displayName)
      a.click()
      // Revoked on the next tick: revoking synchronously after click() can cancel
      // the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 0)
      transferMessage.value = t('Exported %{count} events').replace('%{count}', String(count))
    } catch (err: unknown) {
      transferMessage.value = err instanceof Error ? err.message : String(err)
    } finally {
      transferBusy.value = false
    }
  }

  return {
    importInputRef,
    transferBusy,
    transferMessage,
    pickImportFile,
    handleImportFile,
    handleExport
  }
}
