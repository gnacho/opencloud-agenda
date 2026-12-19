// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import ScopeDialog from './ScopeDialog.vue'
import { mountWithGettext } from '@/test-utils/mount'

const options = [
  { id: 'this', label: 'This event' },
  { id: 'following', label: 'This and following events' },
  { id: 'all', label: 'All events' }
]

describe('ScopeDialog', () => {
  it('mounts with the question and one option per choice', () => {
    const wrapper = mountWithGettext(ScopeDialog, {
      title: 'Save changes',
      question: 'Which events should the change apply to?',
      options,
      confirmLabel: 'Save'
    })

    expect(wrapper.find('h3').text()).toBe('Save changes')
    expect(wrapper.find('.scope-question').text()).toBe('Which events should the change apply to?')
    expect(wrapper.findAll('.scope-option')).toHaveLength(3)
    expect(wrapper.find('.scope-actions button.primary').text()).toBe('Save')
  })

  it('emits confirm with the chosen option', async () => {
    const wrapper = mountWithGettext(ScopeDialog, {
      title: 'Save changes',
      question: 'Which events should the change apply to?',
      options,
      confirmLabel: 'Save'
    })

    await wrapper.findAll('input[type="radio"]')[1].setValue()
    await wrapper.find('.scope-actions button.primary').trigger('click')

    expect(wrapper.emitted('confirm')?.[0]).toEqual(['following'])
  })

  it('emits cancel', async () => {
    const wrapper = mountWithGettext(ScopeDialog, {
      title: 'Save changes',
      question: 'Which events should the change apply to?',
      options,
      confirmLabel: 'Save'
    })

    await wrapper.find('.scope-actions button').trigger('click')

    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })
})
