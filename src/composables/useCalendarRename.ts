import { ref, nextTick } from 'vue'

/**
 * Renaming a calendar in place, from the sidebar.
 *
 * Lifted out of CalendarView unchanged (#77). It keeps the array-shaped
 * template ref from #82 next to the only function that reads it, which is where
 * that trap belongs.
 */
export function useCalendarRename(deps: {
  renameCalendar: (href: string, name: string) => Promise<void>
  /** Shows a failed rename where the user is already looking. */
  reportError: (e: unknown) => void
}) {
  const { renameCalendar, reportError } = deps

  const renamingHref = ref<string | null>(null)
  const renameValue = ref('')
  // A template ref declared inside a v-for is filled with an ARRAY, even though
  // the v-if on this input means only one can exist at a time. Annotating it as a
  // single element was a claim TypeScript never checks against the template, and
  // the `?.` below looked like a guard while the array sailed straight through it:
  // `.select` is undefined on an array, so every rename threw a TypeError and the
  // name was never selected (#82).
  const renameInputRef = ref<HTMLInputElement[] | HTMLInputElement | null>(null)

  function renameInput(): HTMLInputElement | null {
    const held = renameInputRef.value
    return Array.isArray(held) ? (held[0] ?? null) : held
  }

  function startRename(cal: { href: string; displayName: string }) {
    renamingHref.value = cal.href
    renameValue.value = cal.displayName
    nextTick(() => renameInput()?.select())
  }

  async function commitRename(href: string) {
    if (renamingHref.value !== href) return
    renamingHref.value = null
    const name = renameValue.value.trim()
    if (!name) return
    try {
      await renameCalendar(href, name)
    } catch (e: unknown) {
      reportError(e)
    }
  }

  return { renamingHref, renameValue, renameInputRef, startRename, commitRename }
}
