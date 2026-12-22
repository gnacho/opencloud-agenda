// @vitest-environment happy-dom
//
// Issue #77: CalendarView.vue is 1,644 lines and had no test at all, which is
// why #50 was narrowed to caldav.ts rather than carried out here. Splitting a
// file with no net is rewriting it blind, so the net comes first and the split
// comes second - and the proof the split was faithful is that not one line of
// this file has to change for it.
//
// Everything is driven through the contract the view really has with
// FullCalendar: the `options` object it passes down. The stub captures it, and
// the tests call `select`, `eventClick`, `eventDidMount`, `eventDrop` and the
// rest the way FullCalendar would. That is deliberately not a unit test of
// private functions - those are what the split is going to move, and a test
// bound to them would have to be rewritten by the very commit it is meant to
// police.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h, ref, computed, nextTick } from 'vue'
import type { CalendarEvent } from '@/services/caldav'

// --- the seam: whatever the view hands to FullCalendar ----------------------

type Options = Record<string, any>

// vi.mock is hoisted above everything, so the holder the stub writes into has
// to be hoisted with it.
const seam = vi.hoisted(() => ({
  captured: null as { options: Options } | null,
  // The one imperative call the view makes on FullCalendar, recorded: the grid
  // has to be moved to a search result before the dialog over it means
  // anything.
  gotoDate: [] as Date[]
}))

vi.mock('@fullcalendar/vue3', () => ({
  default: defineComponent({
    name: 'FullCalendarStub',
    props: { options: { type: Object, required: true } },
    setup(props, { expose }) {
      seam.captured = props as unknown as { options: Options }
      expose({ getApi: () => ({ gotoDate: (d: Date) => seam.gotoDate.push(d) }) })
      return () => h('div', { class: 'fc-stub' })
    }
  })
}))

/** The options as they stand now: a computed, so it is re-read every time. */
const fc = (): Options => {
  if (!seam.captured) throw new Error('FullCalendar was never mounted')
  return seam.captured.options
}

// --- the host application ---------------------------------------------------

const shownErrors: unknown[] = []
vi.mock('@opencloud-eu/web-pkg', () => ({
  useMessages: () => ({ showErrorMessage: (m: unknown) => shownErrors.push(m) }),
  useAuthStore: () => ({ accessToken: 'token' }),
  useUserStore: () => ({ user: { id: 'p1', onPremisesSamAccountName: 'alice' } }),
  useConfigStore: () => ({ serverUrl: 'https://cloud.example' })
}))

vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({
    userId: computed(() => 'p1'),
    accessToken: computed(() => 'token'),
    authUsername: computed(() => 'alice'),
    serverUrl: computed(() => 'https://cloud.example')
  })
}))

// --- the calendars and events the view is given -----------------------------

const PERSONAL = 'https://cloud.example/dav/calendars/alice/personal/'
const WORK = 'https://cloud.example/dav/calendars/alice/work/'

function anEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    uid: 'evt-1',
    title: 'Standup',
    start: new Date(2026, 2, 2, 9, 0),
    end: new Date(2026, 2, 2, 9, 30),
    allDay: false,
    calendarHref: `${PERSONAL}evt-1.ics`,
    ...over
  }
}

// Shared state the mocked composables hand back, reset per test.
const calendars = ref<any[]>([])
const events = ref<CalendarEvent[]>([])
const hiddenCalendars = ref<Set<string>>(new Set())
const activeCalendarHref = ref<string | null>(PERSONAL)
const subscriptionEvents = ref<any[]>([])
const loading = ref<boolean>(false)
const eventsTruncated = ref<boolean>(false)
const subscriptionsTruncated = ref<boolean>(false)
const eventsUnreadable = ref<number>(0)
const subscriptionsUnreadable = ref<number>(0)
const expandFeedsFor = vi.fn()
const fetchingSubscriptions = ref<Set<string>>(new Set())

// Hoisted out of the mock factory so a test can drive it: inline it was a new
// ref per `useCalendar()` call and the sidebar's error line was unreachable
// from here, which is why nothing had ever asserted it (#253).
const viewError = ref<string | null>(null)

const calls = {
  updateEvent: vi.fn(),
  createEvent: vi.fn(),
  deleteEvent: vi.fn(),
  loadEvents: vi.fn(),
  loadCalendars: vi.fn(),
  invalidateEvents: vi.fn(),
  importIcs: vi.fn(),
  exportIcs: vi.fn(),
  moveSeries: vi.fn(),
  updateSeriesFrom: vi.fn(),
  updateInstance: vi.fn(),
  deleteOccurrence: vi.fn(),
  deleteSeriesFrom: vi.fn(),
  createCalendar: vi.fn(),
  renameCalendar: vi.fn(),
  setCalendarColor: vi.fn(),
  deleteCalendar: vi.fn(),
  searchEvents: vi.fn(),
  toggleCalendar: vi.fn()
}

vi.mock('@/composables/useCalendar', () => ({
  useCalendar: () => ({
    loading,
    error: viewError,
    eventsTruncated,
    eventsUnreadable,
    calendars,
    events,
    activeCalendarHref,
    hiddenCalendars,
    ...calls
  })
}))

// The subscriptions the sidebar is given, and the two callbacks the view hands
// down with them: those callbacks are the whole of its error reporting for feeds
// (#223), and nothing was holding them.
const subscriptions = ref<any[]>([])
// A Record, like the composable really returns: the template reads it by index,
// and a Map here would pass whatever the template did with it.
const subscriptionErrors = ref<Record<string, string>>({})
const subCalls = {
  addSubscription: vi.fn(),
  removeSubscription: vi.fn(),
  toggleSubscription: vi.fn(),
  fetchAll: vi.fn()
}
const subSeam = {
  feedError: null as ((name: string, msg: string) => void) | null,
  saveError: null as ((msg: string) => void) | null,
  // The identity the feeds are fetched with, read through the getters the view
  // hands down rather than copied once at mount (#223).
  userId: null as (() => string) | null,
  token: null as (() => string) | null
}

// The QR dialog draws into a canvas through a third-party renderer, which
// happy-dom has nothing to draw on. Mocked exactly as its own test mocks it, so
// mounting it here is about the wiring and not about the picture.
vi.mock('qr-creator', () => ({ default: { render: () => {} } }))

vi.mock('@/composables/useSubscriptions', () => ({
  useSubscriptions: (
    userId: () => string,
    token: () => string,
    feedError: (name: string, msg: string) => void,
    saveError: (msg: string) => void
  ) => {
    subSeam.feedError = feedError
    subSeam.saveError = saveError
    subSeam.userId = userId
    subSeam.token = token
    return {
      subscriptions,
      subscriptionEvents,
      subscriptionErrors,
      fetchingSubscriptions,
      ...subCalls,
      subscriptionsTruncated,
      subscriptionsUnreadable,
      expandFeedsFor
    }
  }
}))

import { mountWithGettext } from '../test-utils/mount'
import CalendarView from './CalendarView.vue'
import EventDialog from '@/components/EventDialog.vue'
import FeedStatus from '@/components/FeedStatus.vue'
import SubscriptionDialog from '@/components/SubscriptionDialog.vue'
import SubscriptionShareDialog from '@/components/SubscriptionShareDialog.vue'

function mountView() {
  return mountWithGettext(CalendarView, undefined)
}

beforeEach(() => {
  seam.captured = null
  seam.gotoDate.length = 0
  fetchingSubscriptions.value = new Set()
  shownErrors.length = 0
  Object.values(calls).forEach((fn) => fn.mockReset())
  calendars.value = [
    { href: PERSONAL, displayName: 'Personal', color: '#3498db', supportsEvents: true },
    { href: WORK, displayName: 'Work', color: '#e67e22', supportsEvents: true }
  ]
  events.value = []
  viewError.value = null
  subscriptionEvents.value = []
  hiddenCalendars.value = new Set()
  activeCalendarHref.value = PERSONAL
  loading.value = false
  eventsTruncated.value = false
  subscriptionsTruncated.value = false
  eventsUnreadable.value = 0
  subscriptionsUnreadable.value = 0
  expandFeedsFor.mockClear()
  subscriptions.value = []
  subscriptionErrors.value = {}
  Object.values(subCalls).forEach((fn) => fn.mockReset())
  subSeam.feedError = null
  subSeam.saveError = null
  subSeam.userId = null
  subSeam.token = null
})

afterEach(() => {
  document.querySelectorAll('.calendar-event-tooltip').forEach((el) => el.remove())
})

// A guard dropping occurrences used to be invisible: the view drew the part it
// managed and a day with events in it looked exactly like a day with none.
// Issue #118.
describe('saying that the calendar is incomplete', () => {
  it('says nothing while everything asked for was expanded', async () => {
    const w = mountView()
    await nextTick()

    expect(w.find('.truncation-notice').exists()).toBe(false)
  })

  it('shows a notice once something was dropped', async () => {
    const w = mountView()
    eventsTruncated.value = true
    await nextTick()

    const notice = w.find('.truncation-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('not shown')
    // Announced, but without interrupting: the calendar still works, and
    // "alert" would cut a screen reader off mid-sentence over a day that is
    // merely incomplete.
    expect(notice.attributes('role')).toBe('status')
  })

  it('shows the same notice when a subscribed calendar was the one cut short', async () => {
    // A feed is expanded by useSubscriptions, not by useCalendar, so it has a
    // flag of its own - and a user who cannot see today's event does not care
    // which of the two dropped it (#120).
    const w = mountView()
    subscriptionsTruncated.value = true
    await nextTick()

    expect(w.find('.truncation-notice').exists()).toBe(true)
  })

  it('takes the notice away when a later load has everything', async () => {
    const w = mountView()
    eventsTruncated.value = true
    await nextTick()
    expect(w.find('.truncation-notice').exists()).toBe(true)

    eventsTruncated.value = false
    await nextTick()

    expect(w.find('.truncation-notice').exists()).toBe(false)
  })

  // The other half of the same silence, with a different cause: the object
  // could not be read at all, so there is no occurrence to be missing and
  // nothing was too big to expand. Same symptom, separate sentence (#112).
  it('says an event could not be read, in words that are not the expansion ones', async () => {
    const w = mountView()
    eventsUnreadable.value = 1
    await nextTick()

    const notice = w.find('.truncation-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('could not be read')
    expect(notice.text()).not.toContain('too many to expand')
    expect(notice.attributes('role')).toBe('status')
  })

  it('says it for a subscribed calendar too', async () => {
    const w = mountView()
    subscriptionsUnreadable.value = 2
    await nextTick()

    expect(w.find('.truncation-notice').text()).toContain('could not be read')
  })

  it('keeps the two notices apart when both are true', async () => {
    // Two causes, two sentences: collapsing them would tell the user events
    // were too many to expand when the server sent one that cannot be parsed.
    const w = mountView()
    eventsTruncated.value = true
    eventsUnreadable.value = 1
    await nextTick()

    const notices = w.findAll('.truncation-notice')
    expect(notices).toHaveLength(2)
    expect(notices[0].text()).toContain('too many to expand')
    expect(notices[1].text()).toContain('could not be read')
  })

  it('takes the unreadable notice away once nothing is unreadable', async () => {
    const w = mountView()
    eventsUnreadable.value = 1
    await nextTick()
    expect(w.find('.truncation-notice').exists()).toBe(true)

    eventsUnreadable.value = 0
    await nextTick()

    expect(w.find('.truncation-notice').exists()).toBe(false)
  })
})

// --- what reaches the grid --------------------------------------------------

describe('the events handed to FullCalendar', () => {
  it('colours an event by its calendar, not by a colour left in the .ics', async () => {
    // A per-event COLOR is not a feature this app offers, and a stale one
    // written by an earlier version must not override the calendar the event
    // now lives in.
    events.value = [anEvent({ color: '#ff0000' })]
    mountView()
    await nextTick()
    expect(fc().events[0].backgroundColor).toBe('#3498db')
    expect(fc().events[0].extendedProps.readonly).toBe(false)
  })

  it('takes the colour of the calendar the event is in, not of the active one', async () => {
    events.value = [anEvent({ calendarHref: `${WORK}evt-1.ics` })]
    mountView()
    await nextTick()
    expect(fc().events[0].backgroundColor).toBe('#e67e22')
  })

  it('leaves out the events of a hidden calendar', async () => {
    events.value = [anEvent(), anEvent({ uid: 'evt-2', calendarHref: `${WORK}evt-2.ics` })]
    hiddenCalendars.value = new Set([WORK])
    mountView()
    await nextTick()
    expect(fc().events.map((e: any) => e.id)).toEqual(['evt-1'])
  })

  it('keeps an event whose calendar is not in the list', async () => {
    // A collection the listing did not return is not a reason to hide what was
    // already fetched from it.
    events.value = [
      anEvent({ calendarHref: 'https://cloud.example/dav/calendars/alice/gone/x.ics' })
    ]
    mountView()
    await nextTick()
    expect(fc().events).toHaveLength(1)
  })

  it('marks feed events read-only and not editable', async () => {
    subscriptionEvents.value = [
      {
        uid: 'feed-1',
        title: 'Public holiday',
        start: new Date(),
        end: new Date(),
        allDay: true,
        color: '#8e44ad'
      }
    ]
    mountView()
    await nextTick()
    const [feed] = fc().events
    expect([feed.editable, feed.extendedProps.readonly, feed.backgroundColor]).toEqual([
      false,
      true,
      '#8e44ad'
    ])
  })

  it('gives a near-white calendar a visible border instead of its own colour', async () => {
    calendars.value = [
      { href: PERSONAL, displayName: 'Pale', color: '#ffffff', supportsEvents: true }
    ]
    events.value = [anEvent()]
    mountView()
    await nextTick()
    const [ev] = fc().events
    expect(ev.backgroundColor).toBe('#ffffff')
    expect(ev.borderColor).not.toBe('#ffffff')
    expect(ev.textColor).toBe('#000000')
  })

  it('marks a recurring event with a class an isolated one does not get', async () => {
    const single = { event: { extendedProps: { event: anEvent() } } }
    const series = { event: { extendedProps: { event: anEvent({ seriesUid: 's-1' }) } } }
    const byRule = { event: { extendedProps: { event: anEvent({ rrule: 'FREQ=WEEKLY' }) } } }
    mountView()
    await nextTick()
    expect(fc().eventClassNames(single as any)).toEqual([])
    expect(fc().eventClassNames(series as any)).toEqual(['fc-event-recurring'])
    expect(fc().eventClassNames(byRule as any)).toEqual(['fc-event-recurring'])
  })
})

// --- clicking and selecting -------------------------------------------------

describe('opening the dialog from the grid', () => {
  it('shifts an all-day selection back a day, because FullCalendar ends exclusive', async () => {
    mountView()
    await nextTick()
    fc().select({
      start: new Date(2026, 2, 2),
      end: new Date(2026, 2, 5),
      allDay: true
    } as any)
    await nextTick()
    // The dialog shows the last day the user dragged over, the 4th, rather than
    // the exclusive end FullCalendar reports.
    const dialog = document.querySelector('input[type="date"]') as HTMLInputElement | null
    expect(dialog).not.toBeNull()
    const dates = [...document.querySelectorAll('input[type="date"]')].map(
      (el) => (el as HTMLInputElement).value
    )
    expect(dates).toEqual(['2026-03-02', '2026-03-04'])
  })

  it('keeps a timed selection exactly as dragged', async () => {
    mountView()
    await nextTick()
    fc().select({
      start: new Date(2026, 2, 2, 10, 0),
      end: new Date(2026, 2, 2, 11, 0),
      allDay: false
    } as any)
    await nextTick()
    const times = [...document.querySelectorAll('input[type="datetime-local"]')].map(
      (el) => (el as HTMLInputElement).value
    )
    expect(times).toEqual(['2026-03-02T10:00', '2026-03-02T11:00'])
  })

  it('does not open anything for a read-only feed event', async () => {
    // An event out of someone else's feed is an ICS the app only reads, so an
    // edit dialog over it offers a save that cannot happen. `editable: false`
    // is what stops it being dragged or resized; clicking is not covered by
    // that, which is why this handler needs a guard of its own.
    //
    // Asserted on the dialog itself, and measured in #147: the earlier version
    // of this test looked for `input[type="date"]`, which a timed event does
    // not render even when the dialog IS open - so it passed with the guard
    // deleted. A negative assertion has to name something the positive case
    // actually produces, and the test right below is what proves this one does.
    mountView()
    await nextTick()
    fc().eventClick({ event: { extendedProps: { readonly: true, event: anEvent() } } } as any)
    await nextTick()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
  })

  it('opens an editable event with its own title', async () => {
    mountView()
    await nextTick()
    fc().eventClick({
      event: { extendedProps: { readonly: false, event: anEvent({ title: 'Retro' }) } }
    } as any)
    await nextTick()
    const titles = [...document.querySelectorAll('input[type="text"]')].map(
      (el) => (el as HTMLInputElement).value
    )
    expect(titles).toContain('Retro')
    // The counterpart of the assertion above: the same click on an editable
    // event does open a dialog, which is what makes "no dialog" mean something.
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  })
})

// --- the window the grid asks for -------------------------------------------

describe('what the sidebar shows about the calendars themselves', () => {
  it('shows a failure to load the calendar list where the list would be', async () => {
    // Issue #253: `v-if="error"` had never been true in a test, and this line
    // is the only place a failure to list the calendars is shown at all - the
    // grid just stays empty, which reads as "no events" rather than "not
    // loaded".
    viewError.value = 'Could not reach the server'
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('aside .error-msg').text()).toBe('Could not reach the server')
  })

  it('says nothing where the error would be when there is none', async () => {
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('aside .error-msg').exists()).toBe(false)
  })

  it('gives a calendar the server left uncoloured the app default', async () => {
    // Issue #253: the `??` arm. The server only sends a colour if someone set
    // one, and the dot is the only thing telling the calendars apart at a
    // glance - without a background it is not a dot at all.
    calendars.value = [
      { href: PERSONAL, displayName: 'Personal', color: '#3498db', supportsEvents: true },
      { href: WORK, displayName: 'Work', supportsEvents: true }
    ]
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.findAll('.calendar-list .cal-dot').map((d) => d.attributes('style'))).toEqual([
      'background-color: #3498db;',
      'background-color: #0082c9;'
    ])
  })
})

describe('fetching for the visible range', () => {
  it('loads the range FullCalendar reports', async () => {
    mountView()
    await nextTick()
    const start = new Date(2026, 1, 23)
    const end = new Date(2026, 3, 6)
    fc().datesSet({ start, end } as any)
    expect(calls.loadEvents).toHaveBeenCalledWith(start, end)
  })

  it('reloads when the calendar list arrives, and asks for nothing when it empties', async () => {
    // Issue #253: the empty arm of the guard on that watch. The list emptying
    // is a real state - the last calendar deleted, or a reload that failed -
    // and a REPORT for no collections is a request that can only come back
    // empty, sent at the moment the view has least to say.
    mountView()
    await nextTick()
    calls.loadEvents.mockClear()

    calendars.value = [{ href: WORK, displayName: 'Work', supportsEvents: true }]
    await nextTick()
    expect(calls.loadEvents).toHaveBeenCalledTimes(1)

    calendars.value = []
    await nextTick()
    expect(calls.loadEvents).toHaveBeenCalledTimes(1)
  })

  it('re-expands the feeds for the range it just moved to', async () => {
    // Feeds used to be expanded once, around the moment they were downloaded,
    // and never again: a daily event older than the per-series cap was drawn
    // months in the past and nowhere near the days being looked at (#120).
    mountView()
    await nextTick()
    const start = new Date(2026, 1, 23)
    const end = new Date(2026, 3, 6)
    fc().datesSet({ start, end } as any)

    expect(expandFeedsFor).toHaveBeenCalledTimes(1)
    const window = expandFeedsFor.mock.calls[0][0] as {
      from: Date
      to: Date
      focus: { from: Date; to: Date }
    }
    // The padded range, the same one the CalDAV calendars are asked for, so
    // arrow navigation finds the neighbouring month already expanded.
    expect(window.from.getTime()).toBeLessThan(start.getTime())
    expect(window.to.getTime()).toBeGreaterThan(end.getTime())
    // And which part of it is on screen, or a dense feed spends its occurrence
    // cap on the padding and these days come out empty (#122).
    expect(window.focus.from.getTime()).toBe(start.getTime())
    expect(window.focus.to.getTime()).toBe(end.getTime())
  })

  it('tells the search which dates are on screen', async () => {
    // A search has no range of its own: before #127 it expanded two years
    // either side of now and spent the per-series cap at the oldest end, so a
    // daily series was findable only in the far past. The grid is the only
    // thing that knows what the user is looking at.
    vi.useFakeTimers()
    try {
      const wrapper = mountView()
      await nextTick()
      const start = new Date(2026, 1, 23)
      const end = new Date(2026, 3, 6)
      fc().datesSet({ start, end } as any)
      calls.searchEvents.mockResolvedValue({ events: [], failed: [], truncated: false })

      await wrapper.find('input[type="search"], .search-input').setValue('standup')
      vi.advanceTimersByTime(300)
      await nextTick()

      expect(calls.searchEvents).toHaveBeenCalledTimes(1)
      // The grid's own range, not the padded one: a list of results has no
      // neighbouring month to prefetch for.
      expect(calls.searchEvents.mock.calls[0][2]).toEqual({ from: start, to: end })
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshing discards the cache and re-reads the same range', async () => {
    const wrapper = mountView()
    await nextTick()
    const start = new Date(2026, 1, 23)
    const end = new Date(2026, 3, 6)
    fc().datesSet({ start, end } as any)
    calls.loadEvents.mockClear()

    const refresh = wrapper
      .findAll('button')
      .find((b) => (b.attributes('title') ?? '').toLowerCase().includes('refresh'))
    expect(refresh, 'the toolbar has a refresh button').toBeTruthy()
    await refresh!.trigger('click')
    await nextTick()

    // Invalidating is the point: the button is the way out when the server's
    // ctag did not move, so trusting the cache would make it do nothing.
    expect(calls.invalidateEvents).toHaveBeenCalled()
    expect(calls.loadCalendars).toHaveBeenCalled()
    expect(calls.loadEvents).toHaveBeenCalledWith(start, end)
  })
})

// --- what an event element becomes once mounted -----------------------------

/** Mounts one event the way FullCalendar does, and hands back its element. */
function mountEvent(ev: CalendarEvent): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  fc().eventDidMount({ el, event: { extendedProps: { event: ev } } } as any)
  return el
}

const tooltip = () => document.querySelector('.calendar-event-tooltip') as HTMLElement | null

describe('an event element, once FullCalendar has mounted it', () => {
  it('says which calendar it belongs to in words, not only in colour', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ location: 'Room 2', calendarHref: `${WORK}evt-1.ics` }))
    const label = el.getAttribute('aria-label') ?? ''
    expect(label).toContain('Standup')
    expect(label).toContain('Room 2')
    // The part colour alone used to carry: unreadable to a screen reader, and
    // not much use to anyone who cannot tell two palette entries apart.
    expect(label).toContain('Work')
  })

  it('leaves out the parts an event does not have', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ title: 'Solo' }))
    expect(el.getAttribute('aria-label')).not.toMatch(/,\s*,/)
  })

  it('makes a read-only feed event focusable, since nothing else would', async () => {
    mountView()
    await nextTick()
    // FullCalendar only gives a tabindex to an event it considers clickable, so
    // a feed event would be unreachable by keyboard and its tooltip is the only
    // way to read a truncated title in month view.
    const el = mountEvent(anEvent())
    expect(el.getAttribute('tabindex')).toBe('0')
    expect(el.getAttribute('aria-describedby')).toBe('calendar-event-tooltip')
  })

  it('does not overwrite a tabindex FullCalendar already set', async () => {
    mountView()
    await nextTick()
    const el = document.createElement('div')
    el.setAttribute('tabindex', '-1')
    document.body.appendChild(el)
    fc().eventDidMount({ el, event: { extendedProps: { event: anEvent() } } } as any)
    expect(el.getAttribute('tabindex')).toBe('-1')
  })

  it('does nothing at all for an element carrying no event', async () => {
    mountView()
    await nextTick()
    const el = document.createElement('div')
    fc().eventDidMount({ el, event: { extendedProps: {} } } as any)
    expect(el.getAttribute('aria-label')).toBeNull()
  })
})

// --- the tooltip ------------------------------------------------------------

describe('the hover tooltip', () => {
  it('appears on hover with the full entry and goes away on leave', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ location: 'Room 2', description: 'Bring the laptop' }))
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 10, clientY: 10 }))

    const tip = tooltip()
    expect(tip).not.toBeNull()
    expect(tip!.hidden).toBe(false)
    expect(tip!.textContent).toContain('Standup')
    expect(tip!.textContent).toContain('Room 2')
    expect(tip!.textContent).toContain('Bring the laptop')

    el.dispatchEvent(new MouseEvent('mouseleave'))
    expect(tip!.hidden).toBe(true)
  })

  it('is visible before it is measured, or it stops avoiding the screen edge', async () => {
    // #129: the flip to the other side of the cursor is decided from
    // getBoundingClientRect, and a hidden element measures 0 x 0 - so the
    // tooltip would hang off the screen near the right or bottom edge. The
    // order in the view is the only thing that prevents it, and swapping the
    // two calls left all 908 tests passing before this one existed.
    mountView()
    await nextTick()
    const el = mountEvent(anEvent())
    // Read through the element itself rather than through the composable: what
    // matters is whether the DOM is visible at the moment it is measured.
    const order: string[] = []
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 10, clientY: 10 }))
    const tip = tooltip()
    expect(tip).not.toBeNull()

    const measured = vi.spyOn(tip!, 'getBoundingClientRect')
    measured.mockImplementation(() => {
      order.push(tip!.hidden ? 'measured while hidden' : 'measured while shown')
      return new DOMRect(0, 0, 200, 100)
    })
    // Back to hidden first. The element is shared and stays visible between
    // hovers, so measuring on a second hover would pass whatever the order is -
    // measured: without this the assertion holds even with the calls swapped.
    el.dispatchEvent(new MouseEvent('mouseleave'))
    expect(tip!.hidden).toBe(true)
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 20, clientY: 20 }))

    expect(order).toContain('measured while shown')
    expect(order).not.toContain('measured while hidden')
    measured.mockRestore()
  })

  it('answers the keyboard too, which the mouse listeners left out', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent())
    el.dispatchEvent(new FocusEvent('focus'))
    expect(tooltip()!.hidden).toBe(false)
    el.dispatchEvent(new FocusEvent('blur'))
    expect(tooltip()!.hidden).toBe(true)
  })

  it('never renders feed content as markup', async () => {
    // Subscription feeds are third-party text. The tooltip is built with
    // textContent for that reason, and this is the assertion that says so.
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ description: '<img src=x onerror=alert(1)>' }))
    el.dispatchEvent(new MouseEvent('mouseenter'))
    const tip = tooltip()!
    expect(tip.querySelector('img')).toBeNull()
    expect(tip.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('cuts a very long description instead of filling the screen', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ description: 'x'.repeat(900) }))
    el.dispatchEvent(new MouseEvent('mouseenter'))
    const desc = tooltip()!.querySelector('.tt-desc')!.textContent ?? ''
    expect(desc).toHaveLength(401)
    expect(desc.endsWith('…')).toBe(true)
  })

  it('leaves a description at the limit untouched', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent({ description: 'x'.repeat(400) }))
    el.dispatchEvent(new MouseEvent('mouseenter'))
    expect(tooltip()!.querySelector('.tt-desc')!.textContent).toHaveLength(400)
  })

  it('is one shared element, not one per event', async () => {
    mountView()
    await nextTick()
    mountEvent(anEvent()).dispatchEvent(new MouseEvent('mouseenter'))
    mountEvent(anEvent({ uid: 'evt-2' })).dispatchEvent(new MouseEvent('mouseenter'))
    // Shared because every event points at it by the same aria-describedby id,
    // and an id has to be unique in the document.
    expect(document.querySelectorAll('.calendar-event-tooltip')).toHaveLength(1)
  })

  it('keeps itself inside the viewport instead of hanging off the edge', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent())
    // A tooltip with a measurable box, so the flip has something to flip.
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 10, clientY: 10 }))
    const tip = tooltip()!
    vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue({ width: 300, height: 200 } as DOMRect)

    el.dispatchEvent(new MouseEvent('mousemove', { clientX: window.innerWidth - 5, clientY: 10 }))
    expect(parseInt(tip.style.left, 10)).toBeLessThan(window.innerWidth - 300)
    expect(parseInt(tip.style.left, 10)).toBeGreaterThanOrEqual(12)

    el.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 }))
    // Never flush against the edge, on either side.
    expect(parseInt(tip.style.left, 10)).toBeGreaterThanOrEqual(12)
    expect(parseInt(tip.style.top, 10)).toBeGreaterThanOrEqual(12)
  })

  it('stays on screen even when it is wider than the window', async () => {
    mountView()
    await nextTick()
    const el = mountEvent(anEvent())
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 10, clientY: 10 }))
    const tip = tooltip()!
    // Flipping a box bigger than the viewport puts its left edge off-screen,
    // which is the case the lower bound exists for: a tooltip nobody can read
    // is the same as no tooltip.
    vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue({
      width: window.innerWidth + 400,
      height: window.innerHeight + 400
    } as DOMRect)

    el.dispatchEvent(
      new MouseEvent('mousemove', {
        clientX: window.innerWidth - 5,
        clientY: window.innerHeight - 5
      })
    )
    expect(parseInt(tip.style.left, 10)).toBe(12)
    expect(parseInt(tip.style.top, 10)).toBe(12)
  })

  it('gets out of the way when the grid scrolls', async () => {
    mountView()
    await nextTick()
    mountEvent(anEvent()).dispatchEvent(new MouseEvent('mouseenter'))
    expect(tooltip()!.hidden).toBe(false)
    // Captured on window, so a scroll in any of FullCalendar's inner containers
    // counts - otherwise the tooltip floats over unrelated content.
    document.body.dispatchEvent(new Event('scroll', { bubbles: false }))
    expect(tooltip()!.hidden).toBe(true)
  })

  it('is taken down with the view, listener and all', async () => {
    const wrapper = mountView()
    await nextTick()
    mountEvent(anEvent()).dispatchEvent(new MouseEvent('mouseenter'))
    expect(tooltip()).not.toBeNull()
    wrapper.unmount()
    expect(tooltip()).toBeNull()
  })
})

// --- dragging and resizing --------------------------------------------------

/** The argument FullCalendar passes after a drag or a resize. */
function dropArg(ev: CalendarEvent, start: Date, end: Date | null, allDay = false) {
  const revert = vi.fn()
  return {
    arg: { event: { start, end, allDay, extendedProps: { event: ev } }, revert } as any,
    revert
  }
}

describe('dragging an event', () => {
  it('writes the new times straight away when it is not part of a series', async () => {
    mountView()
    await nextTick()
    const ev = anEvent()
    const { arg } = dropArg(ev, new Date(2026, 2, 3, 11, 0), new Date(2026, 2, 3, 11, 30))
    await fc().eventDrop(arg)
    expect(calls.updateEvent).toHaveBeenCalledTimes(1)
    const written = calls.updateEvent.mock.calls[0][0] as CalendarEvent
    expect([written.uid, written.start, written.end]).toEqual([
      'evt-1',
      new Date(2026, 2, 3, 11, 0),
      new Date(2026, 2, 3, 11, 30)
    ])
  })

  it('gives a dragged all-day event an hour when FullCalendar reports no end', async () => {
    mountView()
    await nextTick()
    const { arg } = dropArg(anEvent(), new Date(2026, 2, 3, 11, 0), null)
    await fc().eventDrop(arg)
    const written = calls.updateEvent.mock.calls[0][0] as CalendarEvent
    expect(written.end.getTime() - written.start.getTime()).toBe(3600 * 1000)
  })

  it('puts the event back and says why when the server refuses', async () => {
    calls.updateEvent.mockRejectedValueOnce(new Error('Precondition Failed'))
    const wrapper = mountView()
    await nextTick()
    const { arg, revert } = dropArg(
      anEvent(),
      new Date(2026, 2, 3, 11, 0),
      new Date(2026, 2, 3, 12, 0)
    )
    await fc().eventDrop(arg)
    await nextTick()
    // Reverting is the whole point: the grid must not keep showing a time the
    // server did not accept.
    expect(revert).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Precondition Failed')
  })

  it('asks which events to move when the one dragged belongs to a series', async () => {
    const wrapper = mountView()
    await nextTick()
    const { arg, revert } = dropArg(
      anEvent({ seriesUid: 'series-1' }),
      new Date(2026, 2, 3, 11, 0),
      new Date(2026, 2, 3, 11, 30)
    )
    await fc().eventDrop(arg)
    await nextTick()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    // Nothing is written until the question is answered, and nothing is
    // reverted either - the event stays where it was dropped meanwhile.
    expect(calls.updateInstance).not.toHaveBeenCalled()
    expect(calls.updateSeriesFrom).not.toHaveBeenCalled()
    expect(calls.moveSeries).not.toHaveBeenCalled()
    expect(revert).not.toHaveBeenCalled()
  })

  it('resizing a series asks the same question', async () => {
    const wrapper = mountView()
    await nextTick()
    const { arg } = dropArg(
      anEvent({ seriesUid: 'series-1' }),
      new Date(2026, 2, 2, 9, 0),
      new Date(2026, 2, 2, 10, 30)
    )
    await fc().eventResize(arg)
    await nextTick()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
  })

  it('resizing a single event writes the new end', async () => {
    mountView()
    await nextTick()
    const { arg } = dropArg(anEvent(), new Date(2026, 2, 2, 9, 0), new Date(2026, 2, 2, 10, 30))
    await fc().eventResize(arg)
    const written = calls.updateEvent.mock.calls[0][0] as CalendarEvent
    expect(written.end).toEqual(new Date(2026, 2, 2, 10, 30))
  })
})

describe('the last three things the grid and the toolbar do', () => {
  it('puts a resized occurrence back when the question is dismissed', async () => {
    // Cancelling a resize has its own revert, separate from the one a cancelled
    // drag uses (#223). Without it the occurrence keeps the length the user
    // dragged it to, which was never written: the grid shows a duration the
    // server does not have until the next reload.
    const wrapper = mountView()
    await nextTick()
    const { arg, revert } = dropArg(
      anEvent({ seriesUid: 'series-1' }),
      new Date(2026, 2, 2, 9, 0),
      new Date(2026, 2, 2, 10, 30)
    )
    await fc().eventResize(arg)
    await nextTick()

    const buttons = wrapper.findAll('[role="dialog"] button')
    await buttons[buttons.length - 2].trigger('click')
    await nextTick()

    expect(revert).toHaveBeenCalled()
    expect(calls.updateEvent).not.toHaveBeenCalled()
  })

  it('takes the tooltip down with the event it belongs to', async () => {
    // The listeners go away with the element; the tooltip is shared and does
    // not. Changing month with the pointer over an event leaves last month's
    // tooltip floating over this month's grid, with no way to get rid of it
    // short of hovering something else.
    mountView()
    await nextTick()
    const el = document.createElement('div')
    fc().eventDidMount({ el, event: { extendedProps: { event: anEvent() } } } as any)
    el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 10, clientY: 10 }))
    await nextTick()
    expect(tooltip()!.hidden).toBe(false)

    fc().eventWillUnmount({ el, event: { extendedProps: { event: anEvent() } } } as any)
    await nextTick()

    expect(tooltip()!.hidden).toBe(true)
  })

  it('opens the file picker from the import button', async () => {
    // The button is the only way in: the input itself is hidden, and a button
    // wired to nothing looks exactly like a button wired to something.
    const wrapper = mountView()
    await nextTick()
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement
    const clicked = vi.fn()
    input.addEventListener('click', clicked)

    await wrapper.find('.btn-cal-transfer').trigger('click')

    expect(clicked).toHaveBeenCalled()
  })

  it('offers no import while no calendar is the active one', async () => {
    // An import needs a destination. Offered without one, the file is read and
    // then dropped, which reads as an import that silently did nothing.
    activeCalendarHref.value = null
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('.btn-cal-transfer').attributes('disabled')).toBeDefined()
  })
})

// --- answering the scope question -------------------------------------------

/** Picks one of the three scopes in the dialog and presses the confirm button. */
async function answerScope(wrapper: any, index: number) {
  const radios = wrapper.findAll('[role="dialog"] input[type="radio"]')
  await radios[index].setValue()
  const buttons = wrapper.findAll('[role="dialog"] button')
  await buttons[buttons.length - 1].trigger('click')
  await nextTick()
  await nextTick()
}

describe('the scope of a move', () => {
  async function dragASeries() {
    const wrapper = mountView()
    await nextTick()
    const { arg, revert } = dropArg(
      anEvent({ seriesUid: 'series-1', start: new Date(2026, 2, 2, 9, 0) }),
      new Date(2026, 2, 3, 11, 0),
      new Date(2026, 2, 3, 11, 30)
    )
    await fc().eventDrop(arg)
    await nextTick()
    return { wrapper, revert }
  }

  it('offers exactly this event, this and following, and all of them', async () => {
    const { wrapper } = await dragASeries()
    const labels = wrapper
      .findAll('[role="dialog"] .scope-option strong')
      .map((el: any) => el.text())
    expect(labels).toEqual(['This event', 'This and following events', 'All events'])
  })

  it('"this event" touches the occurrence only', async () => {
    const { wrapper } = await dragASeries()
    await answerScope(wrapper, 0)
    expect(calls.updateInstance).toHaveBeenCalledTimes(1)
    expect(calls.updateSeriesFrom).not.toHaveBeenCalled()
    expect(calls.moveSeries).not.toHaveBeenCalled()
  })

  it('"this and following" splits the series', async () => {
    const { wrapper } = await dragASeries()
    await answerScope(wrapper, 1)
    expect(calls.updateSeriesFrom).toHaveBeenCalledTimes(1)
    expect(calls.updateInstance).not.toHaveBeenCalled()
  })

  it('"all events" moves the series by the offset, so it needs the original start', async () => {
    const { wrapper } = await dragASeries()
    await answerScope(wrapper, 2)
    expect(calls.moveSeries).toHaveBeenCalledTimes(1)
    const [moved, originalStart] = calls.moveSeries.mock.calls[0]
    expect((moved as CalendarEvent).start).toEqual(new Date(2026, 2, 3, 11, 0))
    expect(originalStart).toEqual(new Date(2026, 2, 2, 9, 0))
  })

  it('re-reads the month on screen afterwards instead of guessing', async () => {
    // An expansion of a series is not something to patch optimistically: what
    // is stored is what has to be shown. Which range it re-reads was the part
    // nothing asserted, and the range handed down was a snapshot taken before
    // the grid had said which dates it was showing, so every series edit on any
    // month but the current one emptied the grid (#229).
    const { wrapper } = await dragASeries()
    fc().datesSet({ start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) } as any)
    await nextTick()
    calls.loadEvents.mockClear()

    await answerScope(wrapper, 0)

    expect(calls.loadEvents.mock.calls).toEqual([[new Date(2026, 2, 1), new Date(2026, 3, 1)]])
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('reverts and keeps the question open when the write fails', async () => {
    calls.updateInstance.mockRejectedValueOnce(new Error('Conflict'))
    const { wrapper, revert } = await dragASeries()
    await answerScope(wrapper, 0)
    expect(revert).toHaveBeenCalled()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Conflict')
  })

  it('cancelling puts the event back where it was', async () => {
    const { wrapper, revert } = await dragASeries()
    const buttons = wrapper.findAll('[role="dialog"] button')
    await buttons[0].trigger('click')
    await nextTick()
    expect(revert).toHaveBeenCalled()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(calls.updateInstance).not.toHaveBeenCalled()
  })
})

// --- importing and exporting ------------------------------------------------

/** Hands the file input a file, the way a user picking one does. */
async function pickFile(wrapper: any, text: string) {
  const input = wrapper.find('input[type="file"]')
  const file = new File([text], 'cal.ics', { type: 'text/calendar' })
  Object.defineProperty(input.element, 'files', { value: [file], writable: true })
  await input.trigger('change')
  await nextTick()
  await nextTick()
  return input
}

const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'

describe('importing an .ics file', () => {
  it('reports what went in, and reloads so the grid shows it', async () => {
    calls.importIcs.mockResolvedValue({ imported: 3, failed: [], skipped: [] })
    const wrapper = mountView()
    await nextTick()
    await pickFile(wrapper, ICS)
    expect(calls.importIcs).toHaveBeenCalledWith(PERSONAL, ICS)
    expect(wrapper.find('.transfer-msg').text()).toContain('3')
    expect(calls.loadCalendars).toHaveBeenCalled()
  })

  it('says how many could not be written and how many were not importable', async () => {
    calls.importIcs.mockResolvedValue({ imported: 1, failed: ['a'], skipped: ['b', 'c'] })
    const wrapper = mountView()
    await nextTick()
    await pickFile(wrapper, ICS)
    const msg = wrapper.find('.transfer-msg').text()
    // Three separate facts, because "1 of 4 imported" tells the user nothing
    // about whether to retry.
    expect(msg).toContain('1')
    expect(msg).toMatch(/could not be written/i)
    expect(msg).toMatch(/not importable/i)
  })

  it('does not reload when nothing was imported', async () => {
    calls.importIcs.mockResolvedValue({ imported: 0, failed: [], skipped: ['x'] })
    const wrapper = mountView()
    await nextTick()
    calls.loadCalendars.mockClear()
    await pickFile(wrapper, ICS)
    expect(calls.loadCalendars).not.toHaveBeenCalled()
  })

  it('clears the input so picking the same file twice fires again', async () => {
    calls.importIcs.mockResolvedValue({ imported: 1, failed: [], skipped: [] })
    const wrapper = mountView()
    await nextTick()
    const input = wrapper.find('input[type="file"]')
    const file = new File([ICS], 'cal.ics', { type: 'text/calendar' })
    Object.defineProperty(input.element, 'files', { value: [file], writable: true })
    // A real browser reports the chosen path here, and leaving it in place is
    // what stops `change` from firing when the same file is picked again. An
    // untouched happy-dom input already reads '', so the starting value has to
    // be non-empty or the assertion would pass without the code doing anything.
    Object.defineProperty(input.element, 'value', {
      value: 'C:\\fakepath\\cal.ics',
      writable: true
    })
    await input.trigger('change')
    await nextTick()
    expect((input.element as HTMLInputElement).value).toBe('')
  })

  it('shows the failure rather than leaving the message on "Importing…"', async () => {
    calls.importIcs.mockRejectedValue(new Error('Calendar is read-only'))
    const wrapper = mountView()
    await nextTick()
    await pickFile(wrapper, ICS)
    expect(wrapper.find('.transfer-msg').text()).toContain('Calendar is read-only')
  })

  it('does nothing when there is no calendar to import into', async () => {
    activeCalendarHref.value = null
    const wrapper = mountView()
    await nextTick()
    await pickFile(wrapper, ICS)
    expect(calls.importIcs).not.toHaveBeenCalled()
  })
})

describe('exporting a calendar', () => {
  let created: string[] = []
  let revoked: string[] = []
  let clicked: { href: string; download: string }[] = []

  beforeEach(() => {
    created = []
    revoked = []
    clicked = []
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (b: Blob) => {
        created.push((b as Blob).type)
        return 'blob:fake'
      },
      revokeObjectURL: (u: string) => revoked.push(u)
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push({ href: this.href, download: this.download })
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const exportButton = (wrapper: any) =>
    wrapper.findAll('button').find((b: any) => (b.attributes('title') ?? '').match(/export/i))

  it("downloads the server's own data as a calendar file named after it", async () => {
    calls.exportIcs.mockResolvedValue(ICS)
    const wrapper = mountView()
    await nextTick()
    await exportButton(wrapper)!.trigger('click')
    await nextTick()
    await nextTick()
    expect(calls.exportIcs).toHaveBeenCalledWith(PERSONAL)
    expect(created).toEqual(['text/calendar;charset=utf-8'])
    expect(clicked[0].download).toMatch(/personal/i)
    expect(clicked[0].download.endsWith('.ics')).toBe(true)
  })

  it('counts what it exported and says so', async () => {
    calls.exportIcs.mockResolvedValue(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
    )
    const wrapper = mountView()
    await nextTick()
    await exportButton(wrapper)!.trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.find('.transfer-msg').text()).toContain('2')
  })

  it('reports a failure instead of silently downloading nothing', async () => {
    calls.exportIcs.mockRejectedValue(new Error('Forbidden'))
    const wrapper = mountView()
    await nextTick()
    await exportButton(wrapper)!.trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.find('.transfer-msg').text()).toContain('Forbidden')
    expect(clicked).toHaveLength(0)
  })
})

// --- renaming a calendar in the sidebar -------------------------------------

describe('renaming a calendar', () => {
  const nameOf = (wrapper: any, i = 0) => wrapper.findAll('.cal-name')[i]

  it('commits the trimmed name on Enter', async () => {
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    const input = wrapper.find('.cal-rename-input')
    await input.setValue('  Renamed  ')
    await input.trigger('keydown.enter')
    await nextTick()
    expect(calls.renameCalendar).toHaveBeenCalledWith(PERSONAL, 'Renamed')
  })

  it('stays in the rename field when it is clicked', async () => {
    // Issue #280: the last function in the app no test executed - the handler
    // `@click.stop` generates on the rename input. It cannot fail today and
    // that was measured in #223: no ancestor of the field has a click handler,
    // so stopping changes nothing observable. It is written down because the
    // obvious next request is selecting a calendar by clicking anywhere in its
    // row, and on that day putting the caret in the middle of a name would also
    // switch calendars and reload the grid.
    const wrapper = mountView()
    activeCalendarHref.value = WORK
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()

    await wrapper.find('.cal-rename-input').trigger('click')
    await nextTick()

    // Still renaming, and the click did not pick the calendar underneath.
    expect(wrapper.find('.cal-rename-input').exists()).toBe(true)
    expect(activeCalendarHref.value).toBe(WORK)
    expect(calls.renameCalendar).not.toHaveBeenCalled()
  })

  // Issue #82: the name was never selected, and every rename threw a
  // TypeError, because a template ref inside a v-for holds an array.
  it('comes up with the current name selected, so typing replaces it', async () => {
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    await new Promise((r) => setTimeout(r, 0))
    const input = wrapper.find('.cal-rename-input').element as HTMLInputElement
    expect(input.value).toBe('Personal')
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Personal'.length])
  })

  it('starts a rename from the keyboard with F2', async () => {
    // A double click is not something a keyboard can produce, so F2 is the only
    // way in without a mouse - and it was the only way in that nothing checked
    // (#223). The handler is on the button rather than the list, which is why
    // the shortcut has to be asserted where the focus actually is.
    const wrapper = mountView()
    await nextTick()

    await nameOf(wrapper).trigger('keydown', { key: 'F2' })
    await nextTick()

    const input = wrapper.find('.cal-rename-input')
    expect(input.exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('Personal')
  })

  it('abandons a rename on Escape without writing anything', async () => {
    // Escape is how every rename in every file manager is called off. Writing
    // on the way out - the blur the disappearing field causes is the obvious way
    // for that to happen - renames the calendar to whatever was half typed.
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    const input = wrapper.find('.cal-rename-input')
    await input.setValue('Half typ')

    await input.trigger('keydown.escape')
    await nextTick()

    expect(calls.renameCalendar).not.toHaveBeenCalled()
    expect(wrapper.find('.cal-rename-input').exists()).toBe(false)
    expect(wrapper.findAll('.cal-name').map((el: any) => el.text())).toContain('Personal')
  })

  it('refuses to rename a calendar to nothing', async () => {
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    const input = wrapper.find('.cal-rename-input')
    await input.setValue('   ')
    await input.trigger('keydown.enter')
    await nextTick()
    // Leaving the field empty is a slip, not an instruction, and a calendar
    // with no name cannot be picked again afterwards.
    expect(calls.renameCalendar).not.toHaveBeenCalled()
    expect(wrapper.find('.cal-rename-input').exists()).toBe(false)
  })

  it('renames only once when Enter is followed by the blur it causes', async () => {
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    const input = wrapper.find('.cal-rename-input')
    await input.setValue('Once')
    await input.trigger('keydown.enter')
    await input.trigger('blur')
    await nextTick()
    expect(calls.renameCalendar).toHaveBeenCalledTimes(1)
  })

  it('surfaces a rejected rename', async () => {
    calls.renameCalendar.mockRejectedValueOnce(new Error('Name already taken'))
    const wrapper = mountView()
    await nextTick()
    await nameOf(wrapper).trigger('dblclick')
    await nextTick()
    const input = wrapper.find('.cal-rename-input')
    await input.setValue('Clash')
    await input.trigger('keydown.enter')
    await nextTick()
    await nextTick()
    expect(wrapper.text()).toContain('Name already taken')
  })
})

// --- what the sidebar shows and says ----------------------------------------
// The view's tests all go through the FullCalendar seam, which is right for the
// grid and reaches nothing around it (#186).

// Everything the user presses outside the grid: measured as never executed by
// any test (#223), because the suite drives the view through the FullCalendar
// seam and that seam does not have a toolbar.

describe('the controls around the grid', () => {
  it('opens a blank dialog from the New button', async () => {
    // The only way to create an event without dragging a slot first, which is
    // the only way at all on a touch screen. Opened with the last event still
    // set, Save would edit that event instead of creating anything.
    const wrapper = mountView()
    await nextTick()
    fc().eventClick({
      event: { extendedProps: { readonly: false, event: anEvent({ title: 'Retro' }) } }
    } as any)
    await nextTick()
    wrapper.findComponent(EventDialog).vm.$emit('close')
    await nextTick()

    await wrapper.find('.btn-new-event').trigger('click')
    await nextTick()

    const dialog = wrapper.findComponent(EventDialog)
    expect(dialog.exists()).toBe(true)
    expect(dialog.props('event')).toBeNull()
  })

  it('hides the calendar whose box was unticked, and no other', async () => {
    // Two calendars, one list, one handler: the href comes from the row. Taken
    // from anywhere else - the active calendar, the first of the list - the box
    // the user ticked stays as it was and a different calendar disappears.
    const wrapper = mountView()
    await nextTick()

    await wrapper.findAll('.calendar-list input[type="checkbox"]')[1].trigger('click')
    await nextTick()

    expect(calls.toggleCalendar).toHaveBeenCalledWith(WORK)
    expect(calls.toggleCalendar).toHaveBeenCalledTimes(1)
  })

  it('makes the calendar that was clicked the one new events go to', async () => {
    // The active calendar is the destination of everything created afterwards,
    // and the sidebar is the only place to change it.
    const wrapper = mountView()
    await nextTick()

    await wrapper.findAll('.cal-name')[1].trigger('click')
    await nextTick()

    expect(wrapper.findAll('.cal-name')[1].attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('.cal-name')[0].attributes('aria-pressed')).toBe('false')
  })

  it('opens and closes the help', async () => {
    const wrapper = mountView()
    await nextTick()

    await wrapper.find('.help-link').trigger('click')
    await nextTick()
    expect(wrapper.find('.help-view').exists()).toBe(true)

    // Closed from the dialog's own button, which is what the handler is wired to.
    await wrapper.find('.help-view .close-btn').trigger('click')
    await nextTick()
    expect(wrapper.find('.help-view').exists()).toBe(false)
  })

  it('lets a failure be dismissed', async () => {
    // The notice sits above the grid and stays until it is dismissed, which is
    // right for something the user has to read and wrong if the only way to get
    // rid of it is a reload.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      calls.updateEvent.mockRejectedValueOnce(new Error('403'))
      const wrapper = mountView()
      await nextTick()
      fc().eventClick({
        event: { extendedProps: { readonly: false, event: anEvent() } }
      } as any)
      await nextTick()
      wrapper.findComponent(EventDialog).vm.$emit('update', anEvent())
      await nextTick()
      await nextTick()
      expect(wrapper.find('.failure-notice').exists()).toBe(true)

      await wrapper.find('.failure-dismiss').trigger('click')
      await nextTick()

      expect(wrapper.find('.failure-notice').exists()).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

// --- the subscriptions half of the sidebar ----------------------------------
// Never rendered by any test before this (#223): the mock handed back an empty
// list, so the row, its three buttons and the status beside them existed only in
// the template. A feed is somebody else's calendar, read-only and often slow,
// and it is the only part of the sidebar whose failures are routine.

describe('a subscription in the sidebar', () => {
  const HOLIDAYS = {
    id: 'sub-1',
    name: 'Holidays',
    url: 'https://example.org/holidays.ics',
    color: '#9b59b6',
    enabled: true
  }
  const TEAM = {
    id: 'sub-2',
    name: 'Team',
    url: 'https://example.org/team.ics',
    color: '#1abc9c',
    enabled: false
  }

  const rows = (wrapper: any) => wrapper.findAll('.sub-name')

  async function withBoth() {
    subscriptions.value = [HOLIDAYS, TEAM]
    const wrapper = mountView()
    await nextTick()
    return wrapper
  }

  it('offers one row per subscription, with its own name', async () => {
    const wrapper = await withBoth()

    expect(rows(wrapper).map((el: any) => el.text())).toEqual(['Holidays', 'Team'])
  })

  it('turns off the feed whose box was unticked, and no other', async () => {
    // Same shape as the calendars above and the same risk: the id comes from the
    // row. Taken from anywhere else, the feed the user asked to hide stays on
    // screen and a different one goes dark.
    const wrapper = await withBoth()

    const boxes = wrapper.findAll('.calendar-list input[type="checkbox"]')
    await boxes[boxes.length - 1].trigger('click')
    await nextTick()

    expect(subCalls.toggleSubscription).toHaveBeenCalledWith('sub-2')
    expect(subCalls.toggleSubscription).toHaveBeenCalledTimes(1)
  })

  it('shows the URL and QR of the subscription that was clicked', async () => {
    // The dialog is how a feed gets onto a phone. Opened on the wrong one it
    // hands over the wrong address, which is a feed shared by mistake.
    const wrapper = await withBoth()

    await rows(wrapper)[1].trigger('click')
    await nextTick()

    expect(wrapper.findComponent(SubscriptionShareDialog).props('subscription')).toMatchObject({
      id: 'sub-2',
      url: 'https://example.org/team.ics'
    })
  })

  it('closes the URL dialog again', async () => {
    const wrapper = await withBoth()
    await rows(wrapper)[0].trigger('click')
    await nextTick()

    wrapper.findComponent(SubscriptionShareDialog).vm.$emit('close')
    await nextTick()

    expect(wrapper.findComponent(SubscriptionShareDialog).exists()).toBe(false)
  })

  it('deletes the subscription whose cross was pressed', async () => {
    const wrapper = await withBoth()

    await wrapper.findAll('.btn-sub-remove')[1].trigger('click')
    await nextTick()

    expect(subCalls.removeSubscription).toHaveBeenCalledWith('sub-2')
    expect(subCalls.removeSubscription).toHaveBeenCalledTimes(1)
  })

  it('puts the error of a feed next to that feed', async () => {
    // The errors arrive as a Record keyed by id and the row reads it by index.
    // Handed the wrong key - or read as a Map - every row says nothing and a
    // feed that has been failing for a week looks like a feed with no events.
    subscriptionErrors.value = { 'sub-2': 'HTTP 404' }
    const wrapper = await withBoth()

    const statuses = wrapper.findAllComponents(FeedStatus)
    expect(statuses.map((c: any) => c.props('error'))).toEqual([undefined, 'HTTP 404'])
  })

  it('adds the subscription the dialog came back with, then closes it', async () => {
    const wrapper = await withBoth()
    await wrapper.findAll('.btn-new-cal')[1].trigger('click')
    await nextTick()
    const dialog = wrapper.findComponent(SubscriptionDialog)
    expect(dialog.exists()).toBe(true)

    dialog.vm.$emit('add', 'https://example.org/new.ics', 'New', '#e74c3c')
    await nextTick()

    expect(subCalls.addSubscription).toHaveBeenCalledWith(
      'https://example.org/new.ics',
      'New',
      '#e74c3c'
    )
    expect(wrapper.findComponent(SubscriptionDialog).exists()).toBe(false)
  })

  it('closes the add dialog without adding anything', async () => {
    const wrapper = await withBoth()
    await wrapper.findAll('.btn-new-cal')[1].trigger('click')
    await nextTick()

    wrapper.findComponent(SubscriptionDialog).vm.$emit('close')
    await nextTick()

    expect(subCalls.addSubscription).not.toHaveBeenCalled()
    expect(wrapper.findComponent(SubscriptionDialog).exists()).toBe(false)
  })

  it('fetches the feeds as the user who is signed in', async () => {
    // Both are read through a getter, not copied at mount: the proxy needs the
    // token to fetch a feed, and a stale one means every feed fails at once with
    // nothing in common but the moment it started.
    mountView()
    await nextTick()

    expect(subSeam.userId!()).toBe('p1')
    expect(subSeam.token!()).toBe('token')
  })

  it('names the feed that failed when it reports it', async () => {
    // One of the two callbacks the view hands to the composable, and the only
    // way a feed failure reaches the screen at all. With several feeds
    // subscribed, a message that does not say which one failed is a message
    // nobody can act on.
    mountView()
    await nextTick()

    subSeam.feedError!('Holidays', 'HTTP 404')

    expect(shownErrors).toHaveLength(1)
    expect(JSON.stringify(shownErrors[0])).toContain('Holidays')
    expect(JSON.stringify(shownErrors[0])).toContain('HTTP 404')
  })

  it('reports a failure to save the subscriptions themselves', async () => {
    // The other callback: the list lives in the user's own settings, and a
    // silent failure to write it means the feed is gone on the next reload
    // while it is still on screen now.
    mountView()
    await nextTick()

    subSeam.saveError!('quota exceeded')

    expect(shownErrors).toHaveLength(1)
    expect(JSON.stringify(shownErrors[0])).toContain('quota exceeded')
  })
})

describe('the progress bar', () => {
  const bar = (wrapper: any) => wrapper.find('[role="progressbar"]')

  it('is up while the calendars are still arriving', async () => {
    loading.value = true
    const wrapper = mountView()
    await nextTick()
    expect(bar(wrapper).exists()).toBe(true)
  })

  it('is up while a feed is still downloading', async () => {
    // A feed can take seconds longer than CalDAV does. Watching only the
    // calendars, the grid looks finished while half of it is still on its way,
    // which reads as a feed that silently returned nothing.
    fetchingSubscriptions.value = new Set(['https://example.org/holidays.ics'])
    const wrapper = mountView()
    await nextTick()
    expect(bar(wrapper).exists()).toBe(true)
  })

  it('is down once both are finished', async () => {
    const wrapper = mountView()
    await nextTick()
    expect(bar(wrapper).exists()).toBe(false)
  })
})

describe('which calendars the sidebar offers', () => {
  const names = (wrapper: any) => wrapper.findAll('.cal-name').map((el: any) => el.text())

  it('leaves out a collection that serves no events', async () => {
    // A VTODO-only task list has no events to show and cannot take one, so
    // offering it as a destination is an event the server refuses or hides.
    calendars.value = [
      { href: PERSONAL, displayName: 'Personal', color: '#3498db', supportsEvents: true },
      { href: WORK, displayName: 'Chores', color: '#e67e22', supportsEvents: false }
    ]
    const wrapper = mountView()
    await nextTick()
    expect(names(wrapper)).toEqual(['Personal'])
  })

  it('keeps a collection that does not say either way', async () => {
    // Not every server reports the component set. Demanding an explicit yes
    // empties the sidebar of a working account's calendars, which is the worse
    // failure of the two.
    calendars.value = [{ href: PERSONAL, displayName: 'Personal', color: '#3498db' }]
    const wrapper = mountView()
    await nextTick()
    expect(names(wrapper)).toEqual(['Personal'])
  })

  it('says which calendar each button belongs to', async () => {
    // A sidebar of buttons all announced as "Rename" tells a screen reader user
    // nothing about which one they are on.
    const wrapper = mountView()
    await nextTick()
    const labels = wrapper
      .findAll('[aria-label]')
      .map((el: any) => el.attributes('aria-label'))
      .filter((l: string) => l.includes('Personal'))
    expect(labels.length).toBeGreaterThan(0)
    expect(labels.every((l: string) => !l.includes('%{name}'))).toBe(true)
  })
})

describe('picking a search result', () => {
  /** Runs a search that returns one event and clicks its result. */
  async function pickResult(wrapper: any, ev: CalendarEvent) {
    calls.searchEvents.mockResolvedValue({ events: [ev], failed: [], truncated: false })
    await wrapper.find('input[type="search"], .search-input').setValue('retro')
    await new Promise((r) => setTimeout(r, 350))
    await nextTick()
    await wrapper.find('.result').trigger('click')
    await nextTick()
  }

  it('moves the grid to the date the result is on', async () => {
    // A result can be months away from the window on screen. Without the jump
    // the dialog opens over a grid showing some other week, and closing it
    // leaves the user nowhere near what they searched for.
    const wrapper = mountView()
    await nextTick()
    const ev = anEvent({ title: 'Retro', start: new Date(2026, 6, 9, 15, 0) })
    await pickResult(wrapper, ev)

    expect(seam.gotoDate).toEqual([ev.start])
  })

  it('opens the event that was picked', async () => {
    const wrapper = mountView()
    await nextTick()
    await pickResult(wrapper, anEvent({ title: 'Retro' }))

    const titles = [...document.querySelectorAll('input[type="text"]')].map(
      (el) => (el as HTMLInputElement).value
    )
    expect(titles).toContain('Retro')
  })
})

describe('reporting a failure', () => {
  it('logs the whole error, URL included, next to the message it shows', async () => {
    // What the user is shown is deliberately short and translated; a bug report
    // needs the CalDAV string behind it, and the console is not the user's
    // problem.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const boom = new Error('PUT https://cloud.example/dav/… 507 Insufficient Storage')
      calls.updateEvent.mockRejectedValueOnce(boom)
      const wrapper = mountView()
      await nextTick()
      const { arg } = dropArg(anEvent(), new Date(2026, 2, 3, 9, 0), new Date(2026, 2, 3, 9, 30))
      await fc().eventDrop(arg)
      await nextTick()
      await nextTick()

      expect(spy).toHaveBeenCalledWith(boom)
      expect(wrapper.text()).not.toContain('507 Insufficient Storage')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('one dialog after another', () => {
  const dialogProps = (wrapper: any) => wrapper.findComponent(EventDialog).props()

  it('opens a blank form after an event has been edited', async () => {
    // Both share one dialog. With the event left set, "new event" comes up as
    // the form of whatever was open last, and saving it edits that event
    // instead of creating anything.
    const wrapper = mountView()
    await nextTick()
    fc().eventClick({
      event: { extendedProps: { readonly: false, event: anEvent({ title: 'Retro' }) } }
    } as any)
    await nextTick()
    fc().select({ start: new Date(2026, 2, 9, 10, 0), end: new Date(2026, 2, 9, 11, 0) } as any)
    await nextTick()

    expect(dialogProps(wrapper).event).toBeNull()
  })

  it('does not hand an event the times of an earlier selection', async () => {
    // The other way round: the defaults of the slot the user dragged would win
    // over the event's own times and a plain edit silently moves it.
    const wrapper = mountView()
    await nextTick()
    fc().select({ start: new Date(2026, 2, 9, 10, 0), end: new Date(2026, 2, 9, 11, 0) } as any)
    await nextTick()
    fc().eventClick({
      event: { extendedProps: { readonly: false, event: anEvent({ title: 'Retro' }) } }
    } as any)
    await nextTick()

    expect([dialogProps(wrapper).defaultStart, dialogProps(wrapper).defaultEnd]).toEqual([
      undefined,
      undefined
    ])
  })
})

describe('creating an event from the dialog', () => {
  const dialog = (wrapper: any) => wrapper.findComponent(EventDialog)

  const partial = (over: Record<string, unknown> = {}) => ({
    title: 'Standup',
    start: new Date(2026, 2, 9, 9, 0),
    end: new Date(2026, 2, 9, 9, 30),
    allDay: false,
    calendarHref: PERSONAL,
    ...over
  })

  it('reloads the range after a series, because only one object was added', async () => {
    // The optimistic insert adds the master event; every other occurrence of a
    // weekly series exists only once the server has expanded it, so without the
    // reload the user sees the first instance and nothing after it.
    calls.createEvent.mockResolvedValue(anEvent())
    const wrapper = mountView()
    await nextTick()
    fc().datesSet({ start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) } as any)
    await nextTick()
    fc().select({ start: new Date(2026, 2, 9, 10, 0), end: new Date(2026, 2, 9, 11, 0) } as any)
    await nextTick()
    calls.loadEvents.mockClear()

    dialog(wrapper).vm.$emit('save', partial({ rrule: 'FREQ=WEEKLY' }))
    await nextTick()
    await nextTick()

    expect(calls.loadEvents).toHaveBeenCalledWith(new Date(2026, 2, 1), new Date(2026, 3, 1))
  })

  it('does not reload for a single event, which the optimistic insert covers', async () => {
    calls.createEvent.mockResolvedValue(anEvent())
    const wrapper = mountView()
    await nextTick()
    fc().datesSet({ start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) } as any)
    await nextTick()
    fc().select({ start: new Date(2026, 2, 9, 10, 0), end: new Date(2026, 2, 9, 11, 0) } as any)
    await nextTick()
    calls.loadEvents.mockClear()

    dialog(wrapper).vm.$emit('save', partial())
    await nextTick()
    await nextTick()

    expect(calls.loadEvents).not.toHaveBeenCalled()
  })

  it('stays open until the event has actually been written', async () => {
    // Closed first, a rejected creation reports itself into a dialog that is no
    // longer there and the typing is gone with it.
    let settle: (e: CalendarEvent) => void = () => {}
    calls.createEvent.mockReturnValueOnce(
      new Promise<CalendarEvent>((resolve) => {
        settle = resolve
      })
    )
    const wrapper = mountView()
    await nextTick()
    fc().select({ start: new Date(2026, 2, 9, 10, 0), end: new Date(2026, 2, 9, 11, 0) } as any)
    await nextTick()

    dialog(wrapper).vm.$emit('save', partial())
    await nextTick()
    expect(dialog(wrapper).exists()).toBe(true)

    settle(anEvent())
    await nextTick()
    await nextTick()
    expect(wrapper.findComponent(EventDialog).exists()).toBe(false)
  })
})

// --- the write path of the dialog -------------------------------------------
// Measured with coverage, not guessed (#223): all six of these handlers were
// never executed by any of the 1,313 tests. The services under them are covered
// - series.ts at 100% of functions after #218 - but nothing checked that the
// view calls the right one of them, or what it leaves on screen when the call
// fails.

describe('saving and deleting from the event dialog', () => {
  const dialog = (wrapper: any) => wrapper.findComponent(EventDialog)

  /** The dialog as the user gets it: opened on an event that already exists. */
  async function openOn(wrapper: any, event = anEvent()) {
    fc().eventClick({ event: { extendedProps: { readonly: false, event } } } as any)
    await nextTick()
    return event
  }

  const writers = [
    ['update', 'updateEvent'],
    ['update-instance', 'updateInstance'],
    ['update-following', 'updateSeriesFrom'],
    ['delete', 'deleteEvent'],
    ['delete-occurrence', 'deleteOccurrence'],
    ['delete-following', 'deleteSeriesFrom']
  ] as const

  it.each(writers)('sends %s to its own writer and to no other', async (emitted, writer) => {
    // The six choices differ only in which function they call, and the three
    // that touch a series each touch a different number of occurrences. "This
    // and following" wired to updateInstance rewrites one occurrence and leaves
    // the rest of the series as it was; wired to updateEvent it rewrites the
    // whole series including the past. Both are invisible from below, where
    // every writer has its own tests and passes them.
    const wrapper = mountView()
    await nextTick()
    const event = await openOn(wrapper)

    dialog(wrapper).vm.$emit(emitted, event)
    await nextTick()
    await nextTick()

    expect(calls[writer]).toHaveBeenCalledWith(event)
    expect(writers.filter(([, w]) => w !== writer && calls[w].mock.calls.length > 0)).toEqual([])
  })

  it.each(writers)('closes the dialog once %s has been written', async (emitted, writer) => {
    calls[writer].mockResolvedValueOnce(undefined)
    const wrapper = mountView()
    await nextTick()
    const event = await openOn(wrapper)

    dialog(wrapper).vm.$emit(emitted, event)
    await nextTick()
    await nextTick()

    expect(wrapper.findComponent(EventDialog).exists()).toBe(false)
  })

  it.each(writers)('keeps the dialog open and says why when %s fails', async (emitted, writer) => {
    // Closed on failure, the dialog takes the user's typing with it and the
    // only sign anything went wrong is that the event did not change. Each
    // handler has its own try/catch, so only trying all six says that none of
    // them closes first and reports afterwards.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      calls[writer].mockRejectedValueOnce(new Error('PUT https://cloud.example/dav/… 403'))
      const wrapper = mountView()
      await nextTick()
      const event = await openOn(wrapper)

      dialog(wrapper).vm.$emit(emitted, event)
      await nextTick()
      await nextTick()

      expect(wrapper.findComponent(EventDialog).exists()).toBe(true)
      expect(wrapper.find('.failure-notice').exists()).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it.each(writers)('lets the user try again after %s failed', async (emitted, writer) => {
    // `saving` is what disables the buttons while a write is in flight. Left on
    // after a rejection - a missing `finally` in any one of the six - the dialog
    // stays open with everything in it greyed out and no way out but a reload.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      calls[writer].mockRejectedValueOnce(new Error('boom'))
      const wrapper = mountView()
      await nextTick()
      const event = await openOn(wrapper)

      dialog(wrapper).vm.$emit(emitted, event)
      await nextTick()
      await nextTick()

      expect(dialog(wrapper).props('saving')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('calendars that arrive after the first render', () => {
  it('asks for their events as soon as they are there', async () => {
    // The ordinary cold load: the grid renders before CalDAV has answered, so
    // the only thing that can fill it is the arrival of the calendars.
    calendars.value = []
    const wrapper = mountView()
    await nextTick()
    fc().datesSet({ start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) } as any)
    await nextTick()
    calls.loadEvents.mockClear()

    calendars.value = [{ href: PERSONAL, displayName: 'Personal', color: '#3498db' }]
    await nextTick()

    expect(calls.loadEvents).toHaveBeenCalledWith(new Date(2026, 2, 1), new Date(2026, 3, 1))
    expect(wrapper.exists()).toBe(true)
  })
})

// --- the calendar dialog ----------------------------------------------------
// Creating, renaming, recolouring and deleting a calendar all run through
// handlers nothing was calling (#186).

describe('the calendar dialog', () => {
  /** The dialog, opened on the first calendar in the sidebar. */
  async function openEdit(wrapper: any) {
    await wrapper.find('.btn-cal-edit').trigger('click')
    await nextTick()
    return wrapper.find('.cal-dialog')
  }

  const nameField = (wrapper: any) => wrapper.find('.cal-dialog input[type="text"]')
  const colourField = (wrapper: any) => wrapper.find('.cal-dialog input[type="color"]')
  const submit = (wrapper: any) => wrapper.find('.cal-dialog .actions .primary')

  it('shows a rejection that is not an Error as text', async () => {
    // Everything this app throws is an Error, but the dialog shows whatever
    // comes back from a library or a bare `throw 'string'` underneath it, and
    // the alternative is a dialog that reports [object Object] or nothing at
    // all while staying open.
    calls.createCalendar.mockRejectedValueOnce('Quota exceeded')
    const wrapper = mountView()
    await nextTick()
    await wrapper.find('.btn-new-cal').trigger('click')
    await nextTick()
    await nameField(wrapper).setValue('Another')
    await submit(wrapper).trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').text()).toContain('Quota exceeded')
  })

  it('shows what went wrong when a rename is refused, as text if it is not an Error', async () => {
    // Issue #253: the non-Error arm was covered for creating a calendar and not
    // for editing one, which is a different handler with its own catch. A
    // library that rejects with a bare value leaves the dialog open reporting
    // nothing, so the user retries a write the server already refused.
    calls.renameCalendar.mockRejectedValueOnce('Quota exceeded')
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await nameField(wrapper).setValue('Renamed')
    await submit(wrapper).trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').exists()).toBe(true)
    expect(wrapper.find('.cal-dialog').text()).toContain('Quota exceeded')
  })

  it('keeps the dialog open and says why when the delete is refused', async () => {
    // Issue #253: this catch had never run. A delete can be refused for a
    // reason the user can act on - a shared collection they do not own answers
    // 403 - and the dialog closing on a delete that did not happen tells them
    // the calendar is gone when it is still there.
    calls.deleteCalendar.mockRejectedValueOnce(new Error('Forbidden'))
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await wrapper.find('.cal-dialog .actions .danger').trigger('click')
    await nextTick()
    await wrapper.find('.cal-dialog .actions .danger.primary').trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').exists()).toBe(true)
    expect(wrapper.find('.cal-dialog').text()).toContain('Forbidden')
  })

  it('shows a delete rejection that is not an Error as text', async () => {
    calls.deleteCalendar.mockRejectedValueOnce('Collection in use')
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await wrapper.find('.cal-dialog .actions .danger').trigger('click')
    await nextTick()
    await wrapper.find('.cal-dialog .actions .danger.primary').trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').text()).toContain('Collection in use')
  })

  it('writes a new name and leaves the colour alone', async () => {
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await nameField(wrapper).setValue('Renamed')
    await submit(wrapper).trigger('click')
    await nextTick()

    expect(calls.renameCalendar).toHaveBeenCalledWith(PERSONAL, 'Renamed')
    expect(calls.setCalendarColor).not.toHaveBeenCalled()
  })

  it('writes a new colour and leaves the name alone', async () => {
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await colourField(wrapper).setValue('#8e44ad')
    await submit(wrapper).trigger('click')
    await nextTick()

    expect(calls.setCalendarColor).toHaveBeenCalledWith(PERSONAL, '#8e44ad')
    expect(calls.renameCalendar).not.toHaveBeenCalled()
  })

  it('writes nothing at all when the dialog is saved untouched', async () => {
    // Every save would otherwise cost a PROPPATCH per field, and a rename to
    // the name it already has is a write other clients see as a change.
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await submit(wrapper).trigger('click')
    await nextTick()

    expect(calls.renameCalendar).not.toHaveBeenCalled()
    expect(calls.setCalendarColor).not.toHaveBeenCalled()
    expect(wrapper.find('.cal-dialog').exists()).toBe(false)
  })

  it('keeps the dialog open and says why when a save is rejected', async () => {
    calls.renameCalendar.mockRejectedValueOnce(new Error('Name already taken'))
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await nameField(wrapper).setValue('Clash')
    await submit(wrapper).trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').exists()).toBe(true)
    expect(wrapper.find('.cal-dialog').text()).toContain('Name already taken')
  })

  it('forgets a failure once the dialog is closed', async () => {
    // The error belongs to the attempt, not to the calendar: left behind, the
    // next calendar the user opens comes up already complaining.
    calls.renameCalendar.mockRejectedValueOnce(new Error('Name already taken'))
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await nameField(wrapper).setValue('Clash')
    await submit(wrapper).trigger('click')
    await nextTick()
    await nextTick()
    await wrapper.findAll('.cal-dialog .actions button')[1].trigger('click')
    await nextTick()
    await openEdit(wrapper)

    expect(wrapper.find('.cal-dialog').text()).not.toContain('Name already taken')
  })

  it('closes for good when the user cancels', async () => {
    // The dialog is rendered while either the create flag or the calendar being
    // edited is set, so forgetting the calendar is what closes it.
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await wrapper.findAll('.cal-dialog .actions button')[1].trigger('click')
    await nextTick()

    expect(wrapper.find('.cal-dialog').exists()).toBe(false)
  })

  it('deletes the calendar the dialog was opened on', async () => {
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await wrapper.find('.cal-dialog .actions .danger').trigger('click')
    await nextTick()
    await wrapper.find('.cal-dialog .actions .danger.primary').trigger('click')
    await nextTick()

    expect(calls.deleteCalendar).toHaveBeenCalledWith(PERSONAL)
  })

  it('counts only the events of the calendar being deleted', async () => {
    // The confirmation is the last thing the user reads before an irreversible
    // delete; a count taken from the whole grid overstates what is at stake and
    // makes them doubt a delete that is fine.
    events.value = [
      anEvent({ uid: 'a' }),
      anEvent({ uid: 'b' }),
      anEvent({ uid: 'c', calendarHref: `${WORK}c.ics` })
    ]
    const wrapper = mountView()
    await nextTick()
    await openEdit(wrapper)
    await wrapper.find('.cal-dialog .actions .danger').trigger('click')
    await nextTick()

    expect(wrapper.find('.confirm-text').text()).toContain('2 events')
  })

  it('stays open until the creation has actually gone through', async () => {
    // Closed first, a rejected creation has nowhere left to report itself: the
    // dialog is gone, the calendar was never made, and the user is looking at
    // an unchanged sidebar with no explanation.
    let settle: () => void = () => {}
    calls.createCalendar.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        settle = resolve
      })
    )
    const wrapper = mountView()
    await nextTick()
    await wrapper.find('.btn-new-cal').trigger('click')
    await nextTick()
    await nameField(wrapper).setValue('Holidays')
    await submit(wrapper).trigger('click')
    await nextTick()

    expect(wrapper.find('.cal-dialog').exists()).toBe(true)
    settle()
    await nextTick()
    await nextTick()
    expect(calls.createCalendar).toHaveBeenCalledWith('Holidays', expect.any(String))
    expect(wrapper.find('.cal-dialog').exists()).toBe(false)
  })

  it('keeps a rejected creation on screen with its reason', async () => {
    calls.createCalendar.mockRejectedValueOnce(new Error('Quota exceeded'))
    const wrapper = mountView()
    await nextTick()
    await wrapper.find('.btn-new-cal').trigger('click')
    await nextTick()
    await nameField(wrapper).setValue('Holidays')
    await submit(wrapper).trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('.cal-dialog').text()).toContain('Quota exceeded')
  })
})

// --- which view the grid opens on -------------------------------------------

describe('the view the app opens on', () => {
  afterEach(() => window.history.replaceState({}, '', '/'))

  it.each([
    ['/apps/agenda/week', 'timeGridWeek'],
    ['/apps/agenda/day', 'timeGridDay'],
    ['/apps/agenda/list', 'listWeek'],
    ['/apps/agenda/', 'dayGridMonth'],
    ['/apps/agenda/unknown', 'dayGridMonth']
  ])('opens %s on %s', async (path, view) => {
    // The app menu links to these paths, so each one has to land on its view
    // and an unknown path has to fall back rather than show an empty grid.
    window.history.replaceState({}, '', path)
    mountView()
    await nextTick()
    expect(fc().initialView).toBe(view)
  })
})

// --- native controls following the theme ------------------------------------

describe('the colour scheme of native controls', () => {
  afterEach(() => document.documentElement.style.removeProperty('--oc-role-surface'))

  it('follows the theme surface rather than the operating system', async () => {
    // Left at the CSS default, a date picker follows the OS, which is how a
    // dark picker ended up inside a light dialog.
    document.documentElement.style.setProperty('--oc-role-surface', '#111111')
    const wrapper = mountView()
    await nextTick()
    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('dark')
  })

  it('reacts to the theme changing under it', async () => {
    document.documentElement.style.setProperty('--oc-role-surface', '#ffffff')
    const wrapper = mountView()
    await nextTick()
    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('light')

    // OpenCloud rewrites the custom properties in place: that is an attribute
    // change on <html>, not an event anything can listen for.
    document.documentElement.style.setProperty('--oc-role-surface', '#111111')
    await new Promise((r) => setTimeout(r, 0))
    expect((wrapper.element as HTMLElement).style.colorScheme).toBe('dark')
  })
})
