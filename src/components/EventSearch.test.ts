// @vitest-environment happy-dom
//
// Issue #97: EventSearch.vue had no test - measured, not assumed: a broken
// branch in it left all 706 tests passing.
//
// This is the one component in the app with real timing logic, so the tests
// are about time: a debounce that must not fire per keystroke, and an answer
// that must not be allowed to arrive after a newer one. Fake timers and
// deferred promises rather than real waits, so a slow machine cannot make the
// suite flaky and a fast one cannot make it vacuous.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountWithGettext, textsOf } from '../test-utils/mount'
import EventSearch from '@/components/EventSearch.vue'
import type { CalendarEvent } from '@/services/caldav'

const CAL = 'https://cloud.example/dav/calendars/alice/personal/'

function anEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    uid: 'evt-1',
    title: 'Standup',
    start: new Date(2026, 2, 2, 9, 0),
    end: new Date(2026, 2, 2, 9, 30),
    allDay: false,
    calendarHref: `${CAL}evt-1.ics`,
    ...over
  }
}

type Answer = { events: CalendarEvent[]; failed: string[]; truncated: boolean }

/**
 * A search whose every call is resolved by hand, so a test can decide the
 * order the answers come back in. That order is the whole point: the component
 * exists to make a late answer harmless.
 */
function deferredSearch() {
  const calls: {
    query: string
    signal?: AbortSignal
    resolve: (a: Answer) => void
    reject: (e: unknown) => void
  }[] = []
  const search = (query: string, signal?: AbortSignal) =>
    new Promise<Answer>((resolve, reject) => {
      calls.push({ query, signal, resolve, reject })
    })
  return { calls, search }
}

function mountSearch(search: (q: string, s?: AbortSignal) => Promise<Answer>) {
  return mountWithGettext(EventSearch, { search })
}

/** Type into the field and let the watcher run, without letting time pass. */
async function type(w: ReturnType<typeof mountSearch>, text: string) {
  await w.find('input').setValue(text)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('not searching on every keystroke', () => {
  it('waits for the typing to stop', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    for (const text of ['s', 'st', 'sta', 'stan']) {
      await type(w, text)
      vi.advanceTimersByTime(100)
    }
    // 300 ms have passed in total, but never 300 ms since the last keystroke.
    // Without the reset this would already be four REPORTs per calendar.
    expect(calls.length).toBe(0)

    vi.advanceTimersByTime(300)
    expect(calls.map((c) => c.query)).toEqual(['stan'])
  })

  it('searches for what is typed, not for the spaces around it', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, '  standup  ')
    vi.advanceTimersByTime(300)

    expect(calls[0].query).toBe('standup')
  })

  it('treats a field of only spaces as nothing typed', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, '   ')
    vi.advanceTimersByTime(1000)

    expect(calls.length).toBe(0)
    // No results region either: the user has not asked anything yet.
    expect(w.find('.search-results').exists()).toBe(false)
  })
})

describe('an answer that arrives too late', () => {
  it('is ignored in favour of the newer query', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    await type(w, 'stand')
    vi.advanceTimersByTime(300)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    expect(calls.length).toBe(2)

    // The second answer comes back first, then the first one arrives late.
    calls[1].resolve({ events: [anEvent({ title: 'Standup' })], failed: [], truncated: false })
    await nextTick()
    calls[0].resolve({
      events: [anEvent({ uid: 'old', title: 'Stand down' })],
      failed: [],
      truncated: false
    })
    await nextTick()
    await nextTick()

    // Showing "Stand down" here would be the list contradicting the field the
    // user is looking at.
    expect(textsOf(w, '.result-title')).toEqual(['Standup'])
  })

  it('is told to stop before it answers at all', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    await type(w, 'stand')
    vi.advanceTimersByTime(300)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)

    expect(calls[0].signal!.aborted).toBe(true)
    expect(calls[1].signal!.aborted).toBe(false)
  })

  it('cannot turn the spinner off for a query that is no longer running', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    await type(w, 'stand')
    vi.advanceTimersByTime(300)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)

    // The abandoned request answers while the new one is still in flight. The
    // `finally` runs for it too, and clearing `searching` there would say the
    // search is done while it is not.
    calls[0].resolve({ events: [], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    expect(w.find('.search-status').text()).toBe('Searching…')
  })

  it('cannot report a failure for a query that is no longer running', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    await type(w, 'stand')
    vi.advanceTimersByTime(300)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)

    // The abandoned request rejects - which is what an aborted fetch does -
    // while the current one is still in flight. Reporting "all calendars
    // failed" here would blame the live query for the dead one's death.
    calls[0].reject(new Error('aborted'))
    await nextTick()
    await nextTick()

    expect(w.find('.search-failed').exists()).toBe(false)
    expect(w.find('.search-status').text()).toBe('Searching…')

    // And the live one still gets to answer.
    calls[1].resolve({ events: [anEvent({ title: 'Standup' })], failed: [], truncated: false })
    await nextTick()
    await nextTick()
    expect(textsOf(w, '.result-title')).toEqual(['Standup'])
  })

  it('does report a failure for the query that is running', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].reject(new Error('Network down'))
    await nextTick()
    await nextTick()

    expect(w.find('.search-failed').text()).toContain('all calendars')
  })
})

describe('what it says while and after searching', () => {
  it('says it is working, then what it found', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)

    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(w.find('.search-status').text()).toBe('Searching…')

    calls[0].resolve({
      events: [anEvent(), anEvent({ uid: 'evt-2' })],
      failed: [],
      truncated: false
    })
    await nextTick()
    await nextTick()
    expect(w.find('.search-status').text()).toBe('2 events found')
  })

  it('counts one event in the singular', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    expect(w.find('.search-status').text()).toBe('1 event found')
  })

  it('says nothing at all between the keystroke and the search', async () => {
    const { search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    await nextTick()

    // The region is already open because something is typed, but no search has
    // run yet. "No events match." here would be an answer to a question that
    // has not been asked - and it is one empty result list away.
    expect(w.find('.search-results').exists()).toBe(true)
    expect(w.find('.search-status').text()).toBe('')
  })

  it('says nothing again after the field is cleared and retyped', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [], failed: [], truncated: false })
    await nextTick()
    await nextTick()
    expect(w.find('.search-status').text()).toBe('No events match.')

    await type(w, '')
    await type(w, 'stand')
    await nextTick()
    // Clearing has to forget that a search ever happened, or the next query
    // shows the previous verdict while it is still being typed.
    expect(w.find('.search-status').text()).toBe('')
  })

  it('tells "found nothing" apart from "not asked yet"', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    // Both have an empty result list, and only one of them is an answer.
    expect(w.find('.search-status').text()).toBe('No events match.')
  })

  it('announces the status to a screen reader without moving the focus', async () => {
    const { search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    await nextTick()

    expect(w.find('.search-status').attributes('role')).toBe('status')
    expect(w.find('.search-results').attributes('role')).toBe('region')
    expect(w.find('.search-results').attributes('aria-label')).toBe('Search results')
  })

  it('names the calendars it could not search', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: ['Work', 'Shared'], truncated: false })
    await nextTick()
    await nextTick()

    // Results and a partial failure at the same time: the user has to know the
    // list is incomplete, or they will conclude the event does not exist.
    expect(w.find('.search-failed').text()).toContain('Work, Shared')
    expect(textsOf(w, '.result-title')).toEqual(['Standup'])
  })

  it('blames every calendar when the search itself threw', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].reject(new Error('Network down'))
    await nextTick()
    await nextTick()

    // The per-calendar detail only exists when the composable got far enough
    // to produce it; a total failure has no list to show.
    expect(w.find('.search-failed').text()).toContain('all calendars')
    expect(w.find('.result-list').exists()).toBe(false)
  })
})

// #127: the search expands two years either side of now with a per-series cap,
// so it can return fewer matches than exist and used to announce its count as
// if it stood behind it.
describe('a search that could not be run in full', () => {
  it('says so, without calling it a failure', async () => {
    // role="status" rather than "alert": the results that are there are real
    // and usable, which is the same trade the grid's notice makes.
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: true })
    await nextTick()
    await nextTick()

    const notice = w.find('.search-truncated')
    expect(notice.exists()).toBe(true)
    expect(notice.attributes('role')).toBe('status')
    expect(notice.text()).toContain('too many to expand')
  })

  it('stays quiet when the search was complete', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    expect(w.find('.search-truncated').exists()).toBe(false)
  })

  it('drops the notice when the next search is complete', async () => {
    // Held in component state, so a stale true would outlive the answer that
    // set it and warn about a search that did not need warning about.
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: true })
    await nextTick()
    await nextTick()
    expect(w.find('.search-truncated').exists()).toBe(true)

    await type(w, 'dentist')
    vi.advanceTimersByTime(300)
    calls[1].resolve({ events: [anEvent()], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    expect(w.find('.search-truncated').exists()).toBe(false)
  })

  it('drops the notice when the field is emptied', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: true })
    await nextTick()
    await nextTick()

    await type(w, '')
    await nextTick()

    expect(w.find('.search-truncated').exists()).toBe(false)
  })

  it('does not warn about expansion when the search itself failed', async () => {
    // A rejected search reports the calendars instead, and a leftover notice
    // would say the answer was merely incomplete.
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: [], truncated: true })
    await nextTick()
    await nextTick()

    await type(w, 'dentist')
    vi.advanceTimersByTime(300)
    calls[1].reject(new Error('CalDAV REPORT -> 500'))
    await nextTick()
    await nextTick()

    expect(w.find('.search-truncated').exists()).toBe(false)
    expect(w.find('.search-failed').exists()).toBe(true)
  })
})

describe('clearing the field', () => {
  it('abandons the search in flight', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)

    await type(w, '')
    expect(calls[0].signal!.aborted).toBe(true)
  })

  it('goes back to having asked nothing, not to having found nothing', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent()], failed: ['Work'], truncated: false })
    await nextTick()
    await nextTick()

    await type(w, '')
    await nextTick()
    expect(w.find('.search-results').exists()).toBe(false)
  })

  it('stops claiming to be searching when the search was abandoned mid-flight', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(w.find('.search-status').text()).toBe('Searching…')

    // Cleared while the request is still open. Nothing will ever answer for it
    // - it was aborted - so a spinner left on is on for good, and it reappears
    // the moment the user types the next character.
    await type(w, '')
    await type(w, 'sta')
    await nextTick()

    expect(calls[0].signal!.aborted).toBe(true)
    expect(w.find('.search-status').text()).toBe('')
  })

  it('does so on Escape, without closing whatever is behind it', async () => {
    const { search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    await w.find('input').trigger('keydown.escape')
    await nextTick()

    expect((w.find('input').element as HTMLInputElement).value).toBe('')
    expect(w.find('.search-results').exists()).toBe(false)
  })

  it('does not fire a search queued before the field was cleared', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(200)
    await type(w, '')
    vi.advanceTimersByTime(1000)

    expect(calls.length).toBe(0)
  })
})

describe('picking a result', () => {
  it('hands the whole event up, so the parent need not look it up again', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    calls[0].resolve({ events: [anEvent({ location: 'Room 2' })], failed: [], truncated: false })
    await nextTick()
    await nextTick()

    await w.find('.result').trigger('click')
    expect(w.emitted('select')).toBeTruthy()
    expect((w.emitted('select')![0][0] as CalendarEvent).uid).toBe('evt-1')
    expect(w.text()).toContain('Room 2')
  })

  it('keys a recurring event by its occurrence, not by its uid', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)
    // Two occurrences of one series share a uid and a calendar; keyed by uid
    // alone, Vue would render one row and drop the other.
    calls[0].resolve({
      events: [
        anEvent({ start: new Date(2026, 2, 2, 9, 0) }),
        anEvent({ start: new Date(2026, 2, 9, 9, 0) })
      ],
      failed: [],
      truncated: false
    })
    await nextTick()
    await nextTick()

    expect(w.findAll('.result').length).toBe(2)
  })
})

describe('being taken off screen', () => {
  it('abandons its request instead of writing into a dead component', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(300)

    w.unmount()
    expect(calls[0].signal!.aborted).toBe(true)
  })

  it('does not search after being unmounted', async () => {
    const { calls, search } = deferredSearch()
    const w = mountSearch(search)
    await type(w, 'standup')
    vi.advanceTimersByTime(200)

    w.unmount()
    vi.advanceTimersByTime(1000)
    // A pending callback on a torn-down component resolves into refs nobody
    // reads, and in a test it is an unhandled rejection.
    expect(calls.length).toBe(0)
  })
})
