// @vitest-environment happy-dom
//
// #129: the array-shaped template ref is the trap of #82 - a ref declared
// inside a v-for is filled with an ARRAY even when a v-if means only one can
// exist, so `?.select` sailed through a guard that looked like one and every
// rename threw a TypeError. Reintroducing that left 907 of 908 tests passing.
//
// The seam is the deps object: renameCalendar and reportError go in, and what
// comes out is which of them was called, with what.
import { describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { useCalendarRename } from './useCalendarRename'

const PERSONAL = 'https://cloud.example/dav/calendars/alice/personal/'

function setUp() {
  const renameCalendar = vi.fn().mockResolvedValue(undefined)
  const reportError = vi.fn()
  return { renameCalendar, reportError, ...useCalendarRename({ renameCalendar, reportError }) }
}

describe('selecting the name so it can be typed over', () => {
  it('reads through the array a v-for ref is filled with', async () => {
    // The defect of #82 in one assertion: annotated as a single element, the
    // `?.` guard passed the array straight through and `.select` was undefined.
    const r = setUp()
    const input = document.createElement('input')
    const select = vi.spyOn(input, 'select')
    r.renameInputRef.value = [input]

    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    await nextTick()

    expect(select).toHaveBeenCalledTimes(1)
  })

  it('still works when Vue hands over a single element', async () => {
    // Which it does outside a v-for, and the composable is not the thing that
    // decides which shape it gets.
    const r = setUp()
    const input = document.createElement('input')
    const select = vi.spyOn(input, 'select')
    r.renameInputRef.value = input

    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    await nextTick()

    expect(select).toHaveBeenCalledTimes(1)
  })

  it('does not throw when the input is not in the document yet', async () => {
    const r = setUp()
    r.renameInputRef.value = []

    r.startRename({ href: PERSONAL, displayName: 'Personal' })

    await expect(nextTick()).resolves.toBeUndefined()
  })

  it('opens the field on the current name', () => {
    const r = setUp()

    r.startRename({ href: PERSONAL, displayName: 'Personal' })

    expect(r.renamingHref.value).toBe(PERSONAL)
    expect(r.renameValue.value).toBe('Personal')
  })
})

describe('committing a rename', () => {
  it('saves the typed name and closes the field', async () => {
    const r = setUp()
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = 'Private'

    await r.commitRename(PERSONAL)

    expect(r.renameCalendar).toHaveBeenCalledWith(PERSONAL, 'Private')
    expect(r.renamingHref.value).toBeNull()
  })

  it('saves the name without the spaces around it', async () => {
    const r = setUp()
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = '  Private  '

    await r.commitRename(PERSONAL)

    expect(r.renameCalendar).toHaveBeenCalledWith(PERSONAL, 'Private')
  })

  it('refuses to save an empty name', async () => {
    // Blur and Enter both commit, so an emptied field would otherwise erase the
    // name of the calendar.
    const r = setUp()
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = '   '

    await r.commitRename(PERSONAL)

    expect(r.renameCalendar).not.toHaveBeenCalled()
    // The field still closes: the user said no.
    expect(r.renamingHref.value).toBeNull()
  })

  it('ignores a commit for a calendar that is not the one being renamed', async () => {
    // Blur arrives after the rename has already been committed or abandoned, so
    // without this the previous calendar gets saved a second time.
    const r = setUp()
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = 'Private'

    await r.commitRename('https://cloud.example/dav/calendars/alice/work/')

    expect(r.renameCalendar).not.toHaveBeenCalled()
    expect(r.renamingHref.value).toBe(PERSONAL)
  })

  it('shows a failure where the user is already looking', async () => {
    const r = setUp()
    const boom = new Error('CalDAV PROPPATCH -> 403 Forbidden')
    r.renameCalendar.mockRejectedValue(boom)
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = 'Private'

    await r.commitRename(PERSONAL)

    expect(r.reportError).toHaveBeenCalledWith(boom)
  })

  it('does not leave the field open after a failure', async () => {
    // The name in the sidebar is whatever the server still has; keeping the
    // editor open over it suggests the typed one is pending.
    const r = setUp()
    r.renameCalendar.mockRejectedValue(new Error('nope'))
    r.startRename({ href: PERSONAL, displayName: 'Personal' })
    r.renameValue.value = 'Private'

    await r.commitRename(PERSONAL)

    expect(r.renamingHref.value).toBeNull()
  })
})
