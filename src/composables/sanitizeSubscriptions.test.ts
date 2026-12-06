import { describe, it, expect } from 'vitest'
import { sanitizeSubscriptions } from './useSubscriptions'

describe('sanitizeSubscriptions', () => {
  it('drops entries whose URL is not http(s)', () => {
    const subs = sanitizeSubscriptions([
      { id: 'a', name: 'ok', url: 'https://example.com/a.ics' },
      { id: 'b', name: 'js', url: 'javascript:alert(1)' },
      { id: 'c', name: 'data', url: 'data:text/calendar,BEGIN' },
    ])
    expect(subs.map((s) => s.id)).toEqual(['a'])
  })
})
