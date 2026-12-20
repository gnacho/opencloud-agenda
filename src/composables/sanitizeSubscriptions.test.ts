import { describe, it, expect } from 'vitest'
import { sanitizeSubscriptions } from './useSubscriptions'

describe('sanitizeSubscriptions', () => {
  it('answers an empty list when the stored body is not a list at all', () => {
    // The file is in the user's own storage and written by any client, so it
    // can hold anything that is valid JSON. Without the Array.isArray check the
    // object below reaches `raw.flatMap` and throws, and one bad write by
    // another client takes the whole subscription list down - measured in #159,
    // where dropping the check passed every other test in the repo.
    expect(sanitizeSubscriptions({ 'https://example.com/a.ics': true })).toEqual([])
    expect(sanitizeSubscriptions('[]')).toEqual([])
    expect(sanitizeSubscriptions(null)).toEqual([])
  })

  it('drops entries whose URL is not http(s)', () => {
    const subs = sanitizeSubscriptions([
      { id: 'a', name: 'ok', url: 'https://example.com/a.ics' },
      { id: 'b', name: 'js', url: 'javascript:alert(1)' },
      { id: 'c', name: 'data', url: 'data:text/calendar,BEGIN' }
    ])
    expect(subs.map((s) => s.id)).toEqual(['a'])
  })

  it('refuses a colour that is not one, because it goes into a style', () => {
    // The sidebar renders it as `:style="{ backgroundColor: sub.color }"`, so a
    // value out of the subscriptions file reaches CSS untouched. `url(...)` in
    // a background is a request to whatever host the file names, made by
    // opening the calendar. The file is in the user's own storage and written
    // by any client, which is the whole reason this function exists.
    //
    // Measured in #143: handing the raw value through instead of `safeColor`
    // passed all 1043 tests, with the comment above it in the source already
    // saying this must not happen.
    const subs = sanitizeSubscriptions([
      { id: 'a', name: 'hex', url: 'https://example.com/a.ics', color: '#3498db' },
      { id: 'b', name: 'named', url: 'https://example.com/b.ics', color: 'rebeccapurple' },
      {
        id: 'c',
        name: 'css',
        url: 'https://example.com/c.ics',
        color: 'url(https://t.example/p.gif)'
      },
      { id: 'd', name: 'expr', url: 'https://example.com/d.ics', color: 'red; background: url(x)' },
      { id: 'e', name: 'none', url: 'https://example.com/e.ics' }
    ])

    // The entry is kept - losing a feed over its colour would be worse - with a
    // colour the app chose. Asserted as the whole list: this is the kind of rule
    // that is satisfied by returning the default for everything.
    expect(subs.map((s) => s.color)).toEqual([
      '#3498db',
      'rebeccapurple',
      '#e67e22',
      '#e67e22',
      '#e67e22'
    ])
  })

  it('treats a subscription with no `enabled` field as enabled', () => {
    // The field came later than the format. An entry written before it, or by a
    // client that does not know it, has to arrive switched on: the opposite
    // reads to the user as their subscriptions having disappeared, with the
    // checkboxes to turn them back on hidden behind a dialog.
    //
    // Measured in #143: `enabled !== false` turned into `=== true` passed all
    // 1043 tests, which is exactly that failure.
    const subs = sanitizeSubscriptions([
      { id: 'a', name: 'old', url: 'https://example.com/a.ics' },
      { id: 'b', name: 'off', url: 'https://example.com/b.ics', enabled: false },
      { id: 'c', name: 'on', url: 'https://example.com/c.ics', enabled: true },
      // Not a boolean at all, which is what a hand-edited file tends to hold.
      { id: 'd', name: 'string', url: 'https://example.com/d.ics', enabled: 'false' }
    ])

    // Only a literal `false` turns a feed off. The string is deliberately the
    // other way: guessing at truthiness here would disable a feed over a quoted
    // value, and the user never typed either.
    expect(subs.map((s) => s.enabled)).toEqual([true, false, true, true])
  })
})
