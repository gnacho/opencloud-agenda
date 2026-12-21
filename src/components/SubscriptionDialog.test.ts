// @vitest-environment happy-dom
//
// Issue #97: SubscriptionDialog.vue had no test - measured, not assumed.
//
// Small, and what it owns is a refusal: `canSave` is loose on purpose so the
// button lights up while typing, and `submit()` does the real check and
// explains a rejection. The two being out of step means either a dead button
// or a submit that fails with nothing said.
import { describe, it, expect } from 'vitest'
import { mountWithGettext } from '../test-utils/mount'
import SubscriptionDialog from '@/components/SubscriptionDialog.vue'
import { fill, button } from '../test-utils/forms'

function dialog() {
  return mountWithGettext(SubscriptionDialog, undefined)
}

const add = (w: ReturnType<typeof dialog>) => button(w, 'Add')
const enabled = (w: ReturnType<typeof dialog>) => !(add(w).element as HTMLButtonElement).disabled

describe('adding a feed', () => {
  it('reports the url, the name and the colour the user chose', async () => {
    const w = dialog()
    await fill(w, 'Name', '  Public Holidays  ')
    await fill(w, 'iCal URL', 'https://example.org/holidays.ics')
    await add(w).trigger('click')

    expect(w.emitted('add')![0]).toEqual([
      'https://example.org/holidays.ics',
      'Public Holidays',
      '#e67e22'
    ])
    // And gets out of the way, rather than leaving a form that looks unsaved.
    expect(w.emitted('close')!.length).toBe(1)
  })

  it('reports the colour the user picked, not the one it opened on', async () => {
    // Issue #244: the colour input was operated by no test, and the assertion
    // above accepts the default it opens on - so a picker whose value never
    // reaches the emit passed. Colour is how a subscribed calendar is told
    // apart from the others in the grid, which is most of what this dialog is
    // for after the URL.
    const w = dialog()
    await fill(w, 'Name', 'Team')
    await fill(w, 'iCal URL', 'https://example.org/team.ics')

    await w.find('input[type=color]').setValue('#1a73e8')
    await add(w).trigger('click')

    expect(w.emitted('add')![0]).toEqual(['https://example.org/team.ics', 'Team', '#1a73e8'])
  })

  it('closes on Escape', async () => {
    // Issue #244: the callback handed to useDialogA11y, executed by nothing.
    const w = dialog()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await w.vm.$nextTick()

    expect(w.emitted('close')!.length).toBe(1)
  })

  it('normalises the url before handing it over', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    await fill(w, 'iCal URL', ' WEBCAL://example.org/team.ics ')
    await add(w).trigger('click')

    // webcal is not a scheme any fetch understands; it is https in disguise,
    // and it arrives from QR codes and from other calendar apps.
    expect(w.emitted('add')![0][0]).toBe('https://example.org/team.ics')
  })
})

describe('the button that lights up while typing', () => {
  it('starts off, because an empty form adds nothing', () => {
    expect(enabled(dialog())).toBe(false)
  })

  it('stays off until both the name and a plausible url are there', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    expect(enabled(w)).toBe(false)

    await fill(w, 'iCal URL', 'https://example.org/team.ics')
    expect(enabled(w)).toBe(true)
  })

  it('stays off for a name of nothing but spaces', async () => {
    const w = dialog()
    await fill(w, 'Name', '   ')
    await fill(w, 'iCal URL', 'https://example.org/team.ics')
    expect(enabled(w)).toBe(false)
  })

  it('stays off for an address with no scheme at all', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    await fill(w, 'iCal URL', 'example.org/team.ics')
    expect(enabled(w)).toBe(false)
  })

  it('lights up for every scheme the app can actually fetch', async () => {
    for (const url of [
      'http://example.org/team.ics',
      'https://example.org/team.ics',
      'webcal://example.org/team.ics',
      'WEBCAL://example.org/team.ics'
    ]) {
      const w = dialog()
      await fill(w, 'Name', 'Team')
      await fill(w, 'iCal URL', url)
      expect(enabled(w), `${url} should be offered`).toBe(true)
    }
  })
})

describe('what it refuses, once the real check runs', () => {
  it('explains a url the loose check let through', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    // Scheme and slashes present, so the button is lit, and still not a URL.
    await fill(w, 'iCal URL', 'https://')
    expect(enabled(w)).toBe(true)

    await add(w).trigger('click')
    expect(w.emitted('add')).toBeFalsy()
    expect(w.emitted('close')).toBeFalsy()
    expect(w.find('.error-msg').text()).toBe('Please enter a valid http(s) or webcal URL.')
  })

  it('keeps the form so the user can fix it rather than retype it', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    await fill(w, 'iCal URL', 'https://')
    await add(w).trigger('click')

    await fill(w, 'iCal URL', 'https://example.org/team.ics')
    await add(w).trigger('click')
    expect(w.emitted('add')![0][0]).toBe('https://example.org/team.ics')
  })

  it('clears the complaint once it no longer applies', async () => {
    const w = dialog()
    await fill(w, 'Name', 'Team')
    await fill(w, 'iCal URL', 'https://')
    await add(w).trigger('click')
    expect(w.find('.error-msg').exists()).toBe(true)

    await fill(w, 'iCal URL', 'https://example.org/team.ics')
    await add(w).trigger('click')
    expect(w.find('.error-msg').exists()).toBe(false)
  })
})

describe('closing', () => {
  it('closes from Cancel and from the backdrop, but not from the dialog', async () => {
    const w = dialog()
    await w.find('.dialog').trigger('click')
    expect(w.emitted('close')).toBeFalsy()

    await w.find('.dialog-overlay').trigger('click')
    expect(w.emitted('close')!.length).toBe(1)

    await button(w, 'Cancel').trigger('click')
    expect(w.emitted('close')!.length).toBe(2)
  })

  it('names itself for a screen reader', () => {
    const w = dialog()
    expect(w.find('.dialog').attributes('aria-label')).toBe('Add Subscription')
    expect(w.find('.dialog').attributes('aria-modal')).toBe('true')
  })
})
