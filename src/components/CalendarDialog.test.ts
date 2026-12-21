// @vitest-environment happy-dom
//
// Issue #101: CalendarDialog.vue was watched, but barely - three tests, which a
// mutation sweep showed cover the create path and nothing else. The dialog also
// owns the two-step deletion of a whole calendar, which is the most destructive
// action in the app, and none of it was pinned.
import { describe, it, expect } from 'vitest'
import { mountWithGettext } from '../test-utils/mount'
import CalendarDialog from '@/components/CalendarDialog.vue'
import { field, fill, button } from '../test-utils/forms'
import type { Calendar } from '@/services/calendarTypes'

function aCalendar(over: Partial<Calendar> = {}): Calendar {
  return {
    href: 'https://cloud.example/dav/calendars/alice/work/',
    displayName: 'Work',
    color: '#e67e22',
    supportsEvents: true,
    supportsTasks: false,
    ...over
  }
}

function dialog(props: Record<string, unknown> = {}) {
  return mountWithGettext(CalendarDialog, props)
}

const nameOf = (w: ReturnType<typeof dialog>) =>
  (field(w, 'Calendar name').element as HTMLInputElement).value
const colorOf = (w: ReturnType<typeof dialog>) =>
  (w.find('input[type="color"]').element as HTMLInputElement).value

describe('creating a calendar', () => {
  it('opens empty, on the default colour', () => {
    const w = dialog()
    expect(w.find('h2').text()).toBe('New Calendar')
    expect(nameOf(w)).toBe('')
    // Not black, which is what an unset colour input shows, and not a random
    // one either: the app has a default and the new calendar should wear it.
    expect(colorOf(w)).toBe('#0082c9')
  })

  it('reports the name without the spaces around it', async () => {
    const w = dialog()
    await fill(w, 'Calendar name', '  Work  ')
    await w.find('input[type="color"]').setValue('#ff0000')
    await button(w, 'Create').trigger('click')

    expect(w.emitted('create')![0]).toEqual(['Work', '#ff0000'])
    expect(w.emitted('save')).toBeFalsy()
  })

  it('refuses a name of nothing but spaces, and says so', async () => {
    const w = dialog()
    await fill(w, 'Calendar name', '   ')
    await button(w, 'Create').trigger('click')

    expect(w.emitted('create')).toBeFalsy()
    expect(w.find('.error-msg').text()).toBe('A calendar name is required.')
  })

  it('clears its own complaint once the name is given', async () => {
    const w = dialog()
    await button(w, 'Create').trigger('click')
    expect(w.find('.error-msg').exists()).toBe(true)

    await fill(w, 'Calendar name', 'Work')
    await button(w, 'Create').trigger('click')
    expect(w.find('.error-msg').exists()).toBe(false)
    expect(w.emitted('create')![0][0]).toBe('Work')
  })

  it('offers nothing to delete, there being nothing there yet', () => {
    expect(() => button(dialog(), 'Delete calendar')).toThrow()
  })
})

describe('editing a calendar', () => {
  it('arrives filled in with the calendar it was handed', () => {
    const w = dialog({ calendar: aCalendar() })
    expect(w.find('h2').text()).toBe('Edit calendar')
    expect(nameOf(w)).toBe('Work')
    expect(colorOf(w)).toBe('#e67e22')
  })

  it('falls back to the default colour for a calendar the server sent none for', () => {
    // CalDAV calendar-color is optional, and a shared calendar often arrives
    // without one. An empty colour input reads as #000000 and saving would
    // paint the calendar black.
    const w = dialog({ calendar: aCalendar({ color: undefined }) })
    expect(colorOf(w)).toBe('#0082c9')
  })

  it('saves rather than creates, which is a different request entirely', async () => {
    const w = dialog({ calendar: aCalendar() })
    await fill(w, 'Calendar name', 'Work and personal')
    await button(w, 'Save').trigger('click')

    expect(w.emitted('save')![0]).toEqual(['Work and personal', '#e67e22'])
    expect(w.emitted('create')).toBeFalsy()
  })

  // The trim is written once per path, and a rule written twice is a rule kept
  // in one place: only the create branch was pinned, and dropping the trim from
  // the save branch passed a full sweep. Both, from one table, from now on.
  it.each([
    { what: 'create', props: {}, action: 'Create', emitted: 'create' },
    { what: 'save', props: { calendar: aCalendar() }, action: 'Save', emitted: 'save' }
  ])('reports a trimmed name when it $what', async ({ props, action, emitted }) => {
    const w = dialog(props)
    await fill(w, 'Calendar name', '  Trimmed  ')
    await button(w, action).trigger('click')

    expect(w.emitted(emitted)![0][0], `${emitted} should trim`).toBe('Trimmed')
  })

  it('refuses to rename a calendar to nothing', async () => {
    const w = dialog({ calendar: aCalendar() })
    await fill(w, 'Calendar name', '')
    await button(w, 'Save').trigger('click')

    expect(w.emitted('save')).toBeFalsy()
    expect(w.find('.error-msg').text()).toBe('A calendar name is required.')
  })
})

describe('deleting a calendar', () => {
  it('asks first, rather than deleting on the click', async () => {
    const w = dialog({ calendar: aCalendar() })
    await button(w, 'Delete calendar').trigger('click')

    // The first click must not be the last word: this removes a whole
    // collection from the server.
    expect(w.emitted('delete')).toBeFalsy()
    expect(w.find('.confirm-text').exists()).toBe(true)
    // And the form goes away, so there is one question on screen, not two.
    expect(w.find('input[type="text"]').exists()).toBe(false)
  })

  it('names the calendar and counts what is in it', async () => {
    const w = dialog({ calendar: aCalendar(), eventCount: 12 })
    await button(w, 'Delete calendar').trigger('click')

    const text = w.find('.confirm-text').text()
    expect(text).toContain('"Work"')
    expect(text).toContain('It currently holds 12 events.')
    expect(text).toContain('cannot be undone')
  })

  it('counts one event in the singular', async () => {
    const w = dialog({ calendar: aCalendar(), eventCount: 1 })
    await button(w, 'Delete calendar').trigger('click')
    expect(w.find('.confirm-text').text()).toContain('It currently holds 1 event.')
  })

  it('says zero rather than nothing when the calendar is empty', async () => {
    // No count passed is not "unknown": the parent only omits it when it has
    // nothing loaded, and "holds 0 events" is the reassurance that makes this
    // an easy yes.
    const w = dialog({ calendar: aCalendar() })
    await button(w, 'Delete calendar').trigger('click')
    expect(w.find('.confirm-text').text()).toContain('It currently holds 0 events.')
  })

  it('deletes only on the second confirmation', async () => {
    const w = dialog({ calendar: aCalendar() })
    await button(w, 'Delete calendar').trigger('click')
    await w.find('button.danger.primary').trigger('click')

    expect(w.emitted('delete')!.length).toBe(1)
  })

  it('takes a no for an answer and goes back to the form', async () => {
    const w = dialog({ calendar: aCalendar() })
    await button(w, 'Delete calendar').trigger('click')
    await button(w, 'Cancel').trigger('click')

    // Back to editing, not closed: the user asked to delete, not to leave.
    expect(w.emitted('delete')).toBeFalsy()
    expect(w.emitted('close')).toBeFalsy()
    expect(nameOf(w)).toBe('Work')
  })
})

describe('while the server is working on it', () => {
  it('locks every button, so nothing is asked for twice', async () => {
    const w = dialog({ calendar: aCalendar(), busy: true })
    const buttons = w.findAll('.actions button')
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons.every((b) => (b.element as HTMLButtonElement).disabled)).toBe(true)

    await w.find('button.primary').trigger('click')
    expect(w.emitted('save')).toBeFalsy()
  })

  it('locks the confirmation too, deletion being the slow one', async () => {
    const w = dialog({ calendar: aCalendar() })
    await button(w, 'Delete calendar').trigger('click')
    await w.setProps({ busy: true })

    await w.find('button.danger.primary').trigger('click')
    expect(w.emitted('delete')).toBeFalsy()
  })
})

describe('what it says went wrong', () => {
  it('shows the failure the parent reports', () => {
    const w = dialog({ calendar: aCalendar(), error: 'The server refused the rename.' })
    expect(w.find('.error-msg').text()).toBe('The server refused the rename.')
  })

  it('lets the server have the last word over its own complaint', async () => {
    const w = dialog({ calendar: aCalendar(), error: 'The server refused the rename.' })
    await fill(w, 'Calendar name', '')
    await button(w, 'Save').trigger('click')

    // Both are true at once; the one from the network is the one the user can
    // do nothing about, so it must not be hidden by a field-level complaint.
    expect(w.find('.error-msg').text()).toBe('The server refused the rename.')
  })

  it('keeps the failure visible while the user is confirming a deletion', async () => {
    const w = dialog({ calendar: aCalendar(), error: 'Deleting failed.' })
    await button(w, 'Delete calendar').trigger('click')
    expect(w.find('.error-msg').text()).toBe('Deleting failed.')
  })
})

describe('closing', () => {
  it('closes from Cancel and from the backdrop, but not from the card', async () => {
    const w = dialog()
    await w.find('.cal-dialog').trigger('click')
    expect(w.emitted('close')).toBeFalsy()

    await w.find('.cal-dialog-overlay').trigger('click')
    expect(w.emitted('close')!.length).toBe(1)

    await button(w, 'Cancel').trigger('click')
    expect(w.emitted('close')!.length).toBe(2)
  })

  it('closes on Escape', async () => {
    // Issue #244: the callback this dialog hands useDialogA11y was executed by
    // nothing. The composable's own tests cover the key; what they cannot see
    // is which event the dialog emits when it fires - wired to nothing, Escape
    // leaves the dialog on screen, and wired to the wrong one it closes
    // without telling the view.
    const w = dialog()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await w.vm.$nextTick()

    expect(w.emitted('close')!.length).toBe(1)
  })

  it('names itself for a screen reader after what it is doing', () => {
    expect(dialog().find('.cal-dialog').attributes('aria-label')).toBe('New Calendar')
    expect(dialog({ calendar: aCalendar() }).find('.cal-dialog').attributes('aria-label')).toBe(
      'Edit calendar'
    )
  })
})
