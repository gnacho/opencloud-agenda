// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import FeedStatus from './FeedStatus.vue'
import { mountWithGettext } from '@/test-utils/mount'

describe('FeedStatus', () => {
  it('shows nothing for a feed that fetched fine', () => {
    const wrapper = mountWithGettext(FeedStatus, { name: 'Holidays' })

    expect(wrapper.find('.mini-spinner').exists()).toBe(false)
    expect(wrapper.find('.sub-error').exists()).toBe(false)
  })

  it('shows a spinner while the feed is in flight', () => {
    const wrapper = mountWithGettext(FeedStatus, { name: 'Holidays', loading: true })

    expect(wrapper.find('.mini-spinner').exists()).toBe(true)
    expect(wrapper.find('.mini-spinner').attributes('role')).toBe('status')
    expect(wrapper.find('.sub-error').exists()).toBe(false)
  })

  // The point of the issue: the composable has recorded the failure all along
  // and the row said nothing about it.
  it('marks a feed whose last fetch failed', () => {
    const wrapper = mountWithGettext(FeedStatus, {
      name: 'Holidays',
      error: 'HTTP 404 - Calendar not found'
    })

    const marker = wrapper.find('.sub-error')
    expect(marker.exists()).toBe(true)
    expect(marker.attributes('title')).toBe(
      '“Holidays” could not be refreshed: HTTP 404 - Calendar not found'
    )
  })

  // A pointer user reads the tooltip; a screen reader user needs the same text
  // as the accessible name, since the glyph on its own says nothing.
  it('gives the warning an accessible name carrying feed and reason', () => {
    const wrapper = mountWithGettext(FeedStatus, {
      name: 'Team',
      error: 'Calendar feed unreachable or rejected by the proxy'
    })

    const marker = wrapper.find('.sub-error')
    expect(marker.attributes('role')).toBe('img')
    expect(marker.attributes('aria-label')).toBe(
      '“Team” could not be refreshed: Calendar feed unreachable or rejected by the proxy'
    )
  })

  // A feed being retried is described as loading: the warning returns on its
  // own if the retry fails, and two markers in one slot would just fight.
  it('shows nothing for an error that is an empty string', () => {
    // The adjacent case to the fallback measured in #280: `subscriptionErrors`
    // is indexed by id, so a row can be handed '' as easily as undefined, and
    // either way there is nothing to report. A `v-if="error !== undefined"`
    // would have put an empty warning on a healthy feed.
    const wrapper = mountWithGettext(FeedStatus, { name: 'Festivos', error: '' })

    expect(wrapper.find('.sub-error').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('prefers the spinner while a failed feed is being retried', () => {
    const wrapper = mountWithGettext(FeedStatus, {
      name: 'Holidays',
      loading: true,
      error: 'HTTP 500 - Server error'
    })

    expect(wrapper.find('.mini-spinner').exists()).toBe(true)
    expect(wrapper.find('.sub-error').exists()).toBe(false)
  })

  it('translates the message', () => {
    const wrapper = mountWithGettext(
      FeedStatus,
      { name: 'Festivos', error: 'HTTP 404 - Calendar not found' },
      { language: 'es' }
    )

    expect(wrapper.find('.sub-error').attributes('title')).toBe(
      'No se ha podido actualizar «Festivos»: HTTP 404 - Calendar not found'
    )
  })
})
