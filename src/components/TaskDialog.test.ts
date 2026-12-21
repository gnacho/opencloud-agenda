// @vitest-environment happy-dom
//
// Issue #95: TaskDialog.vue had no test, measured rather than assumed - a
// deliberately broken branch in it left all 652 tests passing.
//
// Same seam as EventDialog (#93): the dialog writes nothing, it emits a
// payload and the view writes it, so what a test pins is the payload.
import { describe, it, expect } from 'vitest'
import { type VueWrapper } from '@vue/test-utils'
import TaskDialog from '@/components/TaskDialog.vue'
import { mountWithGettext } from '@/test-utils/mount'
import { field, fill, button, save, payload, firedOf } from '@/test-utils/forms'
import type { Calendar, CalendarTask } from '@/services/caldav'

const CALENDARS: Calendar[] = [
  { href: '/dav/c/one/', displayName: 'One', supportsTasks: true },
  { href: '/dav/c/two/', displayName: 'Two', supportsTasks: true }
] as Calendar[]

const ONE = CALENDARS[0].href
// The calendar the user is looking at is deliberately NOT the first one. A
// default whose job is to beat `calendars[0]` cannot be asserted against a
// fixture where the two agree, and that is exactly what this file had: removing
// `activeCalendarHref` from the dialog passed all 1023 tests (#137).
const TWO = CALENDARS[1].href
const DECLARED = ['save', 'update', 'delete', 'close'] as const
const fired = (w: VueWrapper) => firedOf(w, DECLARED)

function dialog(props: Record<string, unknown> = {}) {
  return mountWithGettext(TaskDialog, { calendars: CALENDARS, activeCalendarHref: TWO, ...props })
}

const BASE: CalendarTask = {
  uid: 'task-1',
  title: 'Pay rent',
  status: 'NEEDS-ACTION',
  percentComplete: 0,
  calendarHref: ONE + 'task.ics',
  etag: '"etag-1"'
}

const task = (o: Partial<CalendarTask> = {}): CalendarTask => ({ ...BASE, ...o })

describe('a new task', () => {
  it('starts it as not done, which the ICS triplet depends on', async () => {
    const w = dialog()
    await fill(w, 'Title', '  Pay rent  ')
    await save(w)

    const saved = payload(w, 'save')
    // STATUS, PERCENT-COMPLETE and COMPLETED are written together or not at
    // all (RFC 5545 §3.6.2), so the two that start a task have to agree.
    expect(saved.status).toBe('NEEDS-ACTION')
    expect(saved.percentComplete).toBe(0)
    expect(saved.title).toBe('Pay rent')
    expect(saved.calendarHref).toBe(TWO)
    expect(fired(w)).toEqual(['save'])
  })

  it('puts it in the calendar the user is looking at', async () => {
    // Not the first calendar in the list: a task typed while looking at one
    // calendar and saved into another is a task the user has to go and find.
    const w = dialog()
    await fill(w, 'Title', 'Pay rent')

    expect((field(w, 'Calendar').element as HTMLSelectElement).value).toBe(TWO)
    await save(w)

    expect(payload(w, 'save').calendarHref).toBe(TWO)
  })

  it('falls back to the first calendar when none is active', async () => {
    // Right after a reload the active calendar is null until the list arrives,
    // and a dialog opened in that gap still has to save somewhere.
    const w = dialog({ activeCalendarHref: null })
    await fill(w, 'Title', 'Pay rent')
    await save(w)

    expect(payload(w, 'save').calendarHref).toBe(ONE)
  })

  it('omits what the user left empty instead of writing empty properties', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Pay rent')
    await save(w)

    const saved = payload(w, 'save')
    expect(saved.description).toBeUndefined()
    expect(saved.due).toBeUndefined()
    expect(saved.priority).toBeUndefined()
  })
})

describe('the due date', () => {
  it('stays the day the user picked, instead of drifting a timezone', async () => {
    // `new Date('2026-03-10')` is parsed as UTC midnight, which is the previous
    // day anywhere west of Greenwich. The field is split by hand for exactly
    // that reason, and this is the test that notices if it stops being.
    const w = dialog()
    await fill(w, 'Title', 'Pay rent')
    await fill(w, 'Due date', '2026-03-10')
    await save(w)

    const due = payload(w, 'save').due as Date
    expect(due.getFullYear()).toBe(2026)
    expect(due.getMonth()).toBe(2)
    expect(due.getDate()).toBe(10)
    expect(due.getHours()).toBe(0)
  })

  it('shows a stored due date and writes the same day back untouched', async () => {
    const w = dialog({ task: task({ due: new Date(2026, 2, 10) }) })
    expect((field(w, 'Due date').element as HTMLInputElement).value).toBe('2026-03-10')

    await save(w)
    expect(payload(w, 'update').due).toEqual(new Date(2026, 2, 10))
  })

  it('removes the date when the user clears the field', async () => {
    const w = dialog({ task: task({ due: new Date(2026, 2, 10) }) })
    await fill(w, 'Due date', '')
    await save(w)
    // undefined is what makes the ICS layer remove DUE; an empty string would
    // reach `new Date('')` and become an Invalid Date.
    expect(payload(w, 'update').due).toBeUndefined()
  })
})

describe('priority, which is nine values shown as three', () => {
  // RFC 5545 §3.8.1.9: 1-4 high, 5 medium, 6-9 low. The dialog offers one
  // value per bucket, so a task stored as 4 edits as High and is written back
  // as 1. Deliberate and lossy, which is why it is pinned rather than trusted.
  it.each([
    [4, 1, 'High'],
    [1, 1, 'High'],
    [5, 5, 'Medium'],
    [9, 9, 'Low'],
    [6, 9, 'Low']
  ])('reads a stored %i as the %i bucket (%s)', async (stored, bucket) => {
    const w = dialog({ task: task({ priority: stored }) })
    expect((field(w, 'Priority').element as HTMLSelectElement).value).toBe(String(bucket))

    await save(w)
    expect(payload(w, 'update').priority).toBe(bucket)
  })

  it.each([0, 10, -1, undefined])('treats %s as no priority at all', async (stored) => {
    // Out-of-range values exist in the wild; a 10 shown as "Low" would be a
    // claim the file does not make.
    const w = dialog({ task: task({ priority: stored as number | undefined }) })
    expect((field(w, 'Priority').element as HTMLSelectElement).value).toBe('0')

    await save(w)
    expect(payload(w, 'update').priority).toBeUndefined()
  })

  it('sends a number, not the string the select holds', async () => {
    const w = dialog()
    await fill(w, 'Title', 'Pay rent')
    await field(w, 'Priority').setValue('1')
    await save(w)
    expect(payload(w, 'save').priority).toBe(1)
  })
})

describe('editing an existing task', () => {
  it('sends the description the user typed', async () => {
    // Issue #244: the only multi-line field in this dialog and nothing had ever
    // typed into it. The test below proves a stored description survives a save
    // that did not touch it, which is the opposite direction and passes even if
    // what the user writes never leaves the form.
    const w = dialog()
    await fill(w, 'Title', 'Pay rent')
    await w.find('textarea').setValue('Bring the receipt')
    await save(w)

    expect(payload(w, 'save').description).toBe('Bring the receipt')
  })

  it('keeps a description it was not asked to change', async () => {
    // Not inert on the way out: `handleSave` sends `description: form.description
    // || undefined` and taskIcs calls `removeProperty('description')` for that,
    // so an unfilled textarea deletes the notes. Measured in #151 - opening the
    // form without preloading the description passed all 1056 tests, which means
    // ticking a task off would have wiped whatever it carried.
    const w = dialog({ task: task({ description: 'Bring the receipt' }) })
    expect((field(w, 'Description').element as HTMLTextAreaElement).value).toBe('Bring the receipt')

    await fill(w, 'Title', 'Pay rent today')
    await save(w)
    expect(payload(w, 'update').description).toBe('Bring the receipt')
  })

  it('keeps the identity the write is matched on', async () => {
    const w = dialog({ task: task() })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    const updated = payload(w, 'update')
    expect(updated.uid).toBe('task-1')
    expect(updated.etag).toBe('"etag-1"')
    expect(updated.calendarHref).toBe(ONE + 'task.ics')
    expect(updated.title).toBe('Renamed')
  })

  it('leaves a completed task completed rather than reopening it', async () => {
    const completedAt = new Date(2026, 2, 1, 12, 0)
    const w = dialog({
      task: task({ status: 'COMPLETED', percentComplete: 100, completedAt })
    })
    await fill(w, 'Title', 'Renamed')
    await save(w)

    const updated = payload(w, 'update')
    // The dialog has no control for completion - the list does - so an edit
    // here must carry the triplet through untouched.
    expect(updated.status).toBe('COMPLETED')
    expect(updated.percentComplete).toBe(100)
    expect(updated.completedAt).toEqual(completedAt)
  })

  it('does not offer to move it to another calendar', () => {
    // There is no move for tasks, and a select that silently did nothing
    // would be worse than its absence.
    const w = dialog({ task: task() })
    expect(() => field(w, 'Calendar')).toThrow()
  })

  it('hands the whole task back for a delete, not just its href', async () => {
    const w = dialog({ task: task() })
    await button(w, 'Delete').trigger('click')
    expect(payload(w, 'delete').uid).toBe('task-1')
    expect(fired(w)).toEqual(['delete'])
  })

  it('has nothing to delete when the task is new', () => {
    expect(() => button(dialog(), 'Delete')).toThrow()
  })
})

describe('what it refuses to write', () => {
  it('rejects a title of nothing but spaces, and says why', async () => {
    const w = dialog()
    await fill(w, 'Title', '   ')
    await save(w)

    expect(fired(w)).toEqual([])
    expect(w.find('.error-msg').text()).toBe('Title is required.')
  })

  it('rejects a new task with no calendar to put it in', async () => {
    const w = dialog({ calendars: [], activeCalendarHref: null })
    await fill(w, 'Title', 'Pay rent')
    await save(w)

    expect(fired(w)).toEqual([])
    expect(w.find('.error-msg').text()).toBe('Please select a calendar.')
  })

  it('clears the complaint once the form is fixed', async () => {
    const w = dialog()
    await save(w)
    expect(w.find('.error-msg').exists()).toBe(true)

    await fill(w, 'Title', 'Pay rent')
    await save(w)
    expect(w.find('.error-msg').exists()).toBe(false)
    expect(fired(w)).toEqual(['save'])
  })
})

describe('while the parent is writing', () => {
  it('disables every action rather than accepting a second submit', () => {
    const w = dialog({ task: task(), saving: true })
    for (const label of ['Delete', 'Cancel']) {
      expect((button(w, label).element as HTMLButtonElement).disabled).toBe(true)
    }
    expect(w.find('button.primary').text()).toBe('Saving…')
    expect((w.find('button.primary').element as HTMLButtonElement).disabled).toBe(true)
  })
})

// Issue #244: both ways out of this dialog, executed by no test - the same hole
// the event dialog turned out to have (#236). A dialog that could not be closed
// would have passed the suite.
describe('closing without saving', () => {
  it('closes when the user clicks the backdrop', async () => {
    const w = dialog({ task: BASE })

    await w.find('.task-dialog-overlay').trigger('click')

    expect(fired(w)).toEqual(['close'])
  })

  it('stays open when the click lands inside the dialog', async () => {
    // What `@click.self` is for. Without it every click on a label, a field or
    // the Save button bubbles to the overlay and closes the dialog mid-edit.
    const w = dialog({ task: BASE })

    await w.find('.task-dialog').trigger('click')

    expect(fired(w)).toEqual([])
  })

  it('closes on Cancel and writes nothing', async () => {
    // Asserted on the whole list of events rather than on `close` alone: a
    // Cancel that saves first is the one failure the user cannot undo.
    const w = dialog({ task: BASE })
    await fill(w, 'Title', 'Renamed')

    await button(w, 'Cancel').trigger('click')

    expect(fired(w)).toEqual(['close'])
  })

  it('announces itself as a modal dialog named after what it is doing', async () => {
    // Issue #245: this was the only dialog of the six without any of it, so a
    // screen reader read it as a group of form fields that appeared in the
    // middle of the page. The name follows the heading because "New Task" and
    // "Edit Task" are different answers to "what is this asking me".
    const card = dialog({ task: BASE }).find('.task-dialog')
    expect(card.attributes('role')).toBe('dialog')
    expect(card.attributes('aria-modal')).toBe('true')
    expect(card.attributes('aria-label')).toBe('Edit Task')

    expect(dialog().find('.task-dialog').attributes('aria-label')).toBe('New Task')
  })

  it('closes on Escape', async () => {
    // The key handling lives in useDialogA11y and has its own tests. What those
    // cannot see is the callback this dialog hands it: wired to nothing, or to
    // the wrong event, Escape leaves the dialog on screen or closes it without
    // telling the view, and the composable's tests stay green either way.
    const w = dialog({ task: BASE })

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await w.vm.$nextTick()

    expect(fired(w)).toEqual(['close'])
  })
})
