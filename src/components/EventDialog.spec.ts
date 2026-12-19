// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import EventDialog from './EventDialog.vue'
import { mountWithGettext } from '@/test-utils/mount'
import type { Calendar, CalendarEvent } from '@/services/caldav'

const calendar: Calendar = {
  href: 'https://cloud.example/remote.php/dav/calendars/alice/personal/',
  displayName: 'Personal',
  supportsEvents: true,
  supportsTasks: false
}

const event: CalendarEvent = {
  uid: 'uid-1',
  title: 'Team standup',
  start: new Date('2026-12-20T09:00:00'),
  end: new Date('2026-12-20T09:30:00'),
  allDay: false,
  location: 'Room 4',
  description: 'Daily sync',
  calendarHref: 'https://cloud.example/remote.php/dav/calendars/alice/personal/event-1.ics'
}

describe('EventDialog', () => {
  it('mounts a new-event dialog', () => {
    const wrapper = mountWithGettext(EventDialog, { calendars: [calendar] })

    expect(wrapper.find('h2').text()).toBe('New Event')
    expect(wrapper.find('.actions button.primary').text()).toBe('Save')
  })

  it('prefills the form from an existing event', () => {
    const wrapper = mountWithGettext(EventDialog, { event, calendars: [calendar] })

    expect(wrapper.find('h2').text()).toBe('Edit Event')
    expect(wrapper.find<HTMLInputElement>('input[placeholder="Event title"]').element.value).toBe(
      'Team standup'
    )
    expect(wrapper.find<HTMLInputElement>('input[placeholder="Location"]').element.value).toBe(
      'Room 4'
    )
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe('Daily sync')
  })

  it('blocks saving when the end is before the start', async () => {
    const wrapper = mountWithGettext(EventDialog, { calendars: [calendar] })

    await wrapper.find('input[placeholder="Event title"]').setValue('Test')
    const dates = wrapper.findAll('input[type="datetime-local"]')
    await dates[0].setValue('2026-12-20T10:00')
    await dates[1].setValue('2026-12-20T09:00')
    await wrapper.find('.actions button.primary').trigger('click')

    expect(wrapper.emitted('save')).toBeUndefined()
    expect(wrapper.find('.error-msg').text()).toBe('End must be after start.')
  })
})
