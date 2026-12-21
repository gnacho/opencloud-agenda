// @vitest-environment happy-dom
//
// Issue #97: ScopeDialog.vue was unwatched despite having a spec, because the
// parents drive it through `vm.$emit('confirm')` rather than its markup - on
// purpose, so their tests do not break when this changes - and the spec only
// covered mounting and the two emits. Its branches were untouched.
//
// What it decides matters more than its size: the three answers differ in blast
// radius, from one occurrence to a whole series.
import { describe, it, expect } from 'vitest'
import { mountWithGettext, textsOf } from '../test-utils/mount'
import ScopeDialog from '@/components/ScopeDialog.vue'
import { button } from '../test-utils/forms'

const OPTIONS = [
  { id: 'this', label: 'This event', hint: 'Only this occurrence' },
  { id: 'following', label: 'This and following' },
  { id: 'all', label: 'All events in the series' }
]

function ask(props: Record<string, unknown> = {}) {
  return mountWithGettext(ScopeDialog, {
    title: 'Save changes',
    question: 'Which events should the change apply to?',
    options: OPTIONS,
    confirmLabel: 'Save',
    ...props
  })
}

const radios = (w: ReturnType<typeof ask>) => w.findAll('input[type=radio]')
const checkedIndex = (w: ReturnType<typeof ask>) =>
  radios(w).findIndex((r) => (r.element as HTMLInputElement).checked)

describe('the question it asks', () => {
  it('shows one choice per option, with its hint', () => {
    const w = ask()
    expect(textsOf(w, '.scope-option strong')).toEqual([
      'This event',
      'This and following',
      'All events in the series'
    ])
    expect(w.find('.scope-option small').text()).toBe('Only this occurrence')
  })

  it('shows the title and question it was given, verbatim', () => {
    const w = ask()
    // Both are passed in because the same dialog asks about saving, deleting
    // and moving, and each needs its own wording.
    expect(w.find('h3').text()).toBe('Save changes')
    expect(w.find('.scope-question').text()).toBe('Which events should the change apply to?')
    expect(w.find('.scope-actions button.primary').text()).toBe('Save')
  })

  it('wraps each radio in its label, so the whole row is clickable', () => {
    const w = ask()
    // A 16 px radio is a poor target, and three of them stacked is worse.
    expect(w.findAll('label.scope-option').length).toBe(3)
    expect(radios(w).length).toBe(3)
  })

  it('announces itself as a modal dialog named after its title', () => {
    const w = ask()
    const card = w.find('.scope-card')
    expect(card.attributes('role')).toBe('dialog')
    expect(card.attributes('aria-modal')).toBe('true')
    expect(card.attributes('aria-label')).toBe('Save changes')
  })
})

describe('what it starts on', () => {
  it('starts on the first option, which is the narrowest one', () => {
    // Every caller lists them narrowest first, and the narrowest is the only
    // answer that cannot surprise the user: it changes one occurrence.
    expect(checkedIndex(ask())).toBe(0)
  })

  it('starts each question fresh, not on whatever was answered last', async () => {
    // The dialog used to carry a `lastChoice` for this, inside `<script
    // setup>` and so per instance, which with a `v-if` parent meant it never
    // remembered anything (#98). Removed rather than fixed: a remembered "All
    // events in the series" would make the widest answer the default for the
    // next event, chosen once, on a different event. This is the behaviour,
    // not an accident of where a variable was declared.
    const first = ask()
    await radios(first)[2].setValue(true)
    await button(first, 'Save').trigger('click')
    expect(first.emitted('confirm')![0][0]).toBe('all')
    first.unmount()

    expect(checkedIndex(ask())).toBe(0)
  })

  it('drops a choice that the new options no longer contain', async () => {
    const w = ask()
    await radios(w)[2].setValue(true)
    await w.setProps({ options: [{ id: 'only', label: 'The only one' }] })

    // Another event, another question: answering with an id that is not on
    // offer would ask the parent to do something it never proposed.
    expect(checkedIndex(w)).toBe(0)
    await button(w, 'Save').trigger('click')
    expect(w.emitted('confirm')![0][0]).toBe('only')
  })

  it('keeps a choice the new options still contain', async () => {
    const w = ask()
    await radios(w)[1].setValue(true)
    await w.setProps({ options: [...OPTIONS] })
    expect(checkedIndex(w)).toBe(1)
  })
})

describe('answering', () => {
  it('reports the id, not the label the user read', async () => {
    const w = ask()
    await radios(w)[1].setValue(true)
    await button(w, 'Save').trigger('click')

    // The label is translated; the id is the contract.
    expect(w.emitted('confirm')![0]).toEqual(['following'])
  })

  it("uses the caller's own word for the action", () => {
    expect(button(ask({ confirmLabel: 'Delete' }), 'Delete').exists()).toBe(true)
  })

  it('refuses to answer when there is nothing to answer with', async () => {
    // Two guards for one case: the button is disabled, and `confirm()` returns
    // early. Removing the early return survives a mutation sweep and should -
    // with no option there is no choice, so the button is always disabled and
    // the function cannot be entered. It stays as defence in depth, and this
    // test pins the half of it a user can actually reach.
    const w = ask({ options: [] })
    expect((w.find('button.primary').element as HTMLButtonElement).disabled).toBe(true)
    await w.find('button.primary').trigger('click')
    expect(w.emitted('confirm')).toBeFalsy()
  })

  it('cancels from the button and from the backdrop, but not from the card', async () => {
    const w = ask()
    await w.find('.scope-card').trigger('click')
    expect(w.emitted('cancel')).toBeFalsy()

    await w.find('.scope-overlay').trigger('click')
    expect(w.emitted('cancel')!.length).toBe(1)

    await button(w, 'Cancel').trigger('click')
    expect(w.emitted('cancel')!.length).toBe(2)
  })
})

describe('while the answer is being applied', () => {
  it('locks the question rather than letting it be answered twice', async () => {
    const w = ask({ busy: true })
    expect(radios(w).every((r) => (r.element as HTMLInputElement).disabled)).toBe(true)
    expect((button(w, 'Cancel').element as HTMLButtonElement).disabled).toBe(true)

    const primary = w.find('button.primary')
    expect(primary.text()).toBe('Applying…')
    expect((primary.element as HTMLButtonElement).disabled).toBe(true)

    await primary.trigger('click')
    expect(w.emitted('confirm')).toBeFalsy()
  })

  it('shows a failure next to the question it belongs to', () => {
    const w = ask({ error: 'Moving recurring events is not supported.' })
    expect(w.find('.scope-error').text()).toBe('Moving recurring events is not supported.')
    // And the question stays answerable, so the user can pick a narrower scope.
    expect((w.find('button.primary').element as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('backing out of the question', () => {
  it('cancels on Escape, rather than confirming anything', async () => {
    // Issue #244: the callback this dialog hands useDialogA11y was executed by
    // nothing, and here the two events are not interchangeable. This question
    // decides between one occurrence and a whole series, so an Escape that
    // confirmed instead of cancelling would answer it with whatever the radio
    // happens to be on.
    const w = ask()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await w.vm.$nextTick()

    expect(w.emitted('cancel')!.length).toBe(1)
    expect(w.emitted('confirm')).toBeFalsy()
  })
})
