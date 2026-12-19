// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import CalendarDialog from './CalendarDialog.vue'
import { mountWithGettext } from '@/test-utils/mount'

describe('CalendarDialog', () => {
  it('mounts', () => {
    const wrapper = mountWithGettext(CalendarDialog)

    expect(wrapper.find('h2').text()).toBe('New Calendar')
  })

  it('emits create with the trimmed name and the chosen colour', async () => {
    const wrapper = mountWithGettext(CalendarDialog)

    await wrapper.find('input[type="text"]').setValue('  Work  ')
    await wrapper.find('input[type="color"]').setValue('#ff0000')
    await wrapper.find('.actions button.primary').trigger('click')

    expect(wrapper.emitted('create')?.[0]).toEqual(['Work', '#ff0000'])
  })

  it('blocks creation when the name is empty', async () => {
    const wrapper = mountWithGettext(CalendarDialog)

    await wrapper.find('.actions button.primary').trigger('click')

    expect(wrapper.emitted('create')).toBeUndefined()
    expect(wrapper.find('.error-msg').text()).toBe('A calendar name is required.')
  })
})
