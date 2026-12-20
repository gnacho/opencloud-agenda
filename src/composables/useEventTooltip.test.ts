// @vitest-environment happy-dom
//
// #129: the tooltip owns one element appended to <body>, which is the part that
// needs watching - an element left behind by an unmounted view outlives
// whatever explained it, and a tooltip measured while hidden measures 0 x 0 and
// stops flipping away from the edge of the screen.
//
// Mounted in a throwaway host: the composable registers onBeforeUnmount and a
// capturing scroll listener, and both have to be able to go away.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { createGettext } from 'vue3-gettext'
import { useEventTooltip } from './useEventTooltip'
import type { CalendarEvent } from '@/services/caldav'
import translations from '../../l10n/translations.json'

type Tooltip = ReturnType<typeof useEventTooltip>

function setUp() {
  let api: Tooltip | undefined
  const wrapper = mount(
    defineComponent({
      setup() {
        api = useEventTooltip()
        return () => h('div')
      }
    }),
    {
      global: {
        plugins: [
          createGettext({
            availableLanguages: { en: 'English' },
            defaultLanguage: 'en',
            translations,
            silent: true
          })
        ]
      }
    }
  )
  return { wrapper, api: api as Tooltip }
}

const el = () => document.getElementById('calendar-event-tooltip')

function anEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    uid: 'evt-1',
    title: 'Standup',
    start: new Date(2026, 2, 2, 9, 0),
    end: new Date(2026, 2, 2, 9, 30),
    allDay: false,
    calendarHref: 'https://cloud.example/dav/calendars/alice/personal/evt-1.ics',
    ...over
  }
}

/** Gives the tooltip a size, which happy-dom does not compute on its own. */
function sized(width: number, height: number) {
  const node = el()
  if (!node) throw new Error('the tooltip element does not exist yet')
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({})
  } as DOMRect)
}

afterEach(() => {
  el()?.remove()
  vi.restoreAllMocks()
})

describe('the one element it owns', () => {
  it('is not created until something is pointed at', () => {
    // A view that never shows a tooltip should not leave a div in <body>.
    setUp()

    expect(el()).toBeNull()
  })

  it('is appended to the body rather than inside the grid', () => {
    // FullCalendar's scroll containers clip anything rendered inside the grid.
    const { api } = setUp()

    api.fillTooltip(anEvent())

    expect(el()?.parentElement).toBe(document.body)
  })

  it('carries the id the grid points at with aria-describedby', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent())

    expect(el()?.id).toBe(api.TOOLTIP_ID)
    expect(el()?.getAttribute('role')).toBe('tooltip')
  })

  it('starts hidden, so it does not flash in the corner', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent())

    expect(el()?.hidden).toBe(true)
  })

  it('is reused rather than stacked up', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent())
    api.fillTooltip(anEvent({ uid: 'evt-2', title: 'Retro' }))

    expect(document.querySelectorAll('.calendar-event-tooltip')).toHaveLength(1)
    expect(el()?.textContent).toContain('Retro')
    expect(el()?.textContent).not.toContain('Standup')
  })

  it('goes away with the view that explained it', () => {
    const { wrapper, api } = setUp()
    api.fillTooltip(anEvent())
    expect(el()).not.toBeNull()

    wrapper.unmount()

    expect(el()).toBeNull()
  })
})

describe('what it says', () => {
  it('shows the title, the time, the place and the notes', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent({ location: 'Room 2', description: 'bring the laptop' }))

    const lines = Array.from(el()?.children ?? []).map((c) => [c.className, c.textContent])
    expect(lines).toEqual([
      ['tt-title', 'Standup'],
      ['tt-time', expect.any(String)],
      ['tt-location', 'Room 2'],
      ['tt-desc', 'bring the laptop']
    ])
  })

  it('leaves out the lines the event has nothing for', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent())

    expect(Array.from(el()?.children ?? []).map((c) => c.className)).toEqual([
      'tt-title',
      'tt-time'
    ])
  })

  it('writes third-party text as text, never as markup', () => {
    // Subscription feeds are somebody else's content, and this element lives in
    // the host application's <body>.
    const { api } = setUp()

    api.fillTooltip(anEvent({ description: '<img src=x onerror="alert(1)">' }))

    expect(el()?.querySelector('img')).toBeNull()
    expect(el()?.textContent).toContain('<img src=x')
  })

  it('cuts a very long description rather than covering the grid with it', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent({ description: 'x'.repeat(900) }))

    const desc = el()?.querySelector('.tt-desc')?.textContent ?? ''
    expect(desc).toHaveLength(401)
    expect(desc.endsWith('…')).toBe(true)
  })

  it('leaves a description that fits exactly alone', () => {
    const { api } = setUp()

    api.fillTooltip(anEvent({ description: 'x'.repeat(400) }))

    expect(el()?.querySelector('.tt-desc')?.textContent).toBe('x'.repeat(400))
  })
})

describe('where it is put', () => {
  it('sits below and to the right of the cursor', () => {
    const { api } = setUp()
    api.showTooltip()
    sized(200, 100)

    api.positionTooltip(300, 400)

    expect(el()?.style.left).toBe('312px')
    expect(el()?.style.top).toBe('412px')
  })

  it('flips to the other side when it would leave the screen', () => {
    // Measured, not guessed: the flip is decided from getBoundingClientRect,
    // which reports 0 x 0 for a hidden element - so this only works because the
    // view shows the tooltip before positioning it.
    const { api } = setUp()
    api.showTooltip()
    sized(200, 100)

    api.positionTooltip(window.innerWidth - 20, window.innerHeight - 20)

    expect(el()?.style.left).toBe(`${window.innerWidth - 20 - 200 - 12}px`)
    expect(el()?.style.top).toBe(`${window.innerHeight - 20 - 100 - 12}px`)
  })

  it('never puts it off the top left corner', () => {
    const { api } = setUp()
    api.showTooltip()
    // Bigger than the viewport, so the flip has nowhere to go: without the
    // floor the tooltip would be positioned off the screen entirely.
    sized(window.innerWidth + 500, window.innerHeight + 500)

    api.positionTooltip(10, 10)

    expect(el()?.style.left).toBe('12px')
    expect(el()?.style.top).toBe('12px')
  })

  it('hangs off the focused event when there is no cursor', () => {
    // The keyboard has no pointer, so the event's own box is what it follows.
    const { api } = setUp()
    api.showTooltip()
    sized(50, 50)
    const event = document.createElement('div')
    vi.spyOn(event, 'getBoundingClientRect').mockReturnValue({
      left: 120,
      bottom: 240,
      width: 80,
      height: 20,
      top: 220,
      right: 200,
      x: 120,
      y: 220,
      toJSON: () => ({})
    } as DOMRect)

    api.positionTooltipAt(event)

    expect(el()?.style.left).toBe('132px')
    expect(el()?.style.top).toBe('252px')
  })
})

describe('when it goes away', () => {
  it('is hidden rather than destroyed, so the next one is cheap', () => {
    const { api } = setUp()
    api.fillTooltip(anEvent())
    api.showTooltip()
    expect(el()?.hidden).toBe(false)

    api.hideTooltip()

    expect(el()?.hidden).toBe(true)
    expect(el()).not.toBeNull()
  })

  it('does not mind being hidden before it exists', () => {
    const { api } = setUp()

    expect(() => api.hideTooltip()).not.toThrow()
    expect(el()).toBeNull()
  })

  it('is dismissed by the grid scrolling away under it', () => {
    // Captured on the window: the scroll happens in FullCalendar's own
    // container, which does not bubble.
    const { api } = setUp()
    api.fillTooltip(anEvent())
    api.showTooltip()

    document.body.dispatchEvent(new Event('scroll', { bubbles: false }))

    expect(el()?.hidden).toBe(true)
  })

  it('stops listening for scrolls once the view is gone', () => {
    const { wrapper, api } = setUp()
    api.fillTooltip(anEvent())
    wrapper.unmount()

    // Nothing left to hide, and nothing left listening: this would throw on a
    // removed element if the listener still held it.
    expect(() => document.body.dispatchEvent(new Event('scroll'))).not.toThrow()
    expect(el()).toBeNull()
  })
})
