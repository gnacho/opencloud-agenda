// @vitest-environment happy-dom
//
// #129: this is where "a feed event is never editable" lives, and that rule was
// held up by one test each for the two places it is written - measured. It is
// the rule that keeps the app from trying to write to a calendar it only
// subscribed to.
//
// The seam is the one the composable already has: refs go in, the array
// FullCalendar draws comes out. Nothing here reaches into it.
import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { useFcEvents } from './useFcEvents'
import { DEFAULT_CALENDAR_COLOR } from '@/constants'
import type { Calendar, CalendarEvent } from '@/services/caldav'

const PERSONAL = 'https://cloud.example/dav/calendars/alice/personal/'
const WORK = 'https://cloud.example/dav/calendars/alice/work/'

const calendar = (href: string, color: string): Calendar => ({
  href,
  displayName: href,
  color,
  supportsEvents: true,
  supportsTasks: false
})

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

function drawn(deps: {
  events?: CalendarEvent[]
  calendars?: Calendar[]
  hidden?: string[]
  subscriptionEvents?: (CalendarEvent & { color?: string })[]
}) {
  const { fcEvents } = useFcEvents({
    events: ref(deps.events ?? []),
    calendars: ref(deps.calendars ?? [calendar(PERSONAL, '#3498db')]),
    hiddenCalendars: ref(new Set(deps.hidden ?? [])),
    subscriptionEvents: ref(deps.subscriptionEvents ?? [])
  })
  return fcEvents.value as (Record<string, unknown> & {
    extendedProps: { event: CalendarEvent; readonly: boolean }
  })[]
}

describe('what a subscribed calendar is allowed to do', () => {
  it('is never editable, in both of the places that decide it', () => {
    // Two properties, written separately: `editable` is what FullCalendar
    // obeys when the user drags, `readonly` is what the view reads before
    // opening a dialog. Either one alone leaves a way in.
    const [feed] = drawn({ subscriptionEvents: [{ ...anEvent(), color: '#888' }] })

    expect(feed.editable).toBe(false)
    expect(feed.extendedProps.readonly).toBe(true)
  })

  it('leaves a calendar belonging to the user editable', () => {
    const [own] = drawn({ events: [anEvent()] })

    // No `editable: false` at all - FullCalendar's own default applies - and
    // the view is told it may open it.
    expect(own.editable).toBeUndefined()
    expect(own.extendedProps.readonly).toBe(false)
  })

  it('carries the event itself through, not a copy of some of it', () => {
    // The view writes back from extendedProps.event, so anything dropped here
    // is a property the server loses on the next save. Structural equality
    // rather than identity: a ref hands out a reactive proxy of the object,
    // which is not the same reference and is the same event.
    const ev = anEvent({ description: 'notes', location: 'Room 2', etag: 'e1' })

    expect(drawn({ events: [ev] })[0].extendedProps.event).toEqual(ev)
  })
})

describe('which calendar an event takes its colour from', () => {
  it('uses the calendar, never a COLOR left in the .ics', () => {
    // Stale per-event colours written by earlier versions would otherwise
    // override the calendar the event now lives in.
    const [drawnEvent] = drawn({
      events: [anEvent({ color: '#ff0000' })],
      calendars: [calendar(PERSONAL, '#3498db')]
    })

    expect(drawnEvent.backgroundColor).toBe('#3498db')
  })

  it('falls back to the app default for a calendar it cannot find', () => {
    const [drawnEvent] = drawn({
      events: [anEvent({ calendarHref: `${WORK}gone.ics` })],
      calendars: [calendar(PERSONAL, '#3498db')]
    })

    expect(drawnEvent.backgroundColor).toBe(DEFAULT_CALENDAR_COLOR)
  })

  it('outlines a near-white event so it does not dissolve into the day cell', () => {
    const [pale] = drawn({ events: [anEvent()], calendars: [calendar(PERSONAL, '#ffffff')] })
    const [dark] = drawn({ events: [anEvent()], calendars: [calendar(PERSONAL, '#1a1a1a')] })

    expect(pale.borderColor).toBe('var(--oc-role-outline, #b0b0b0)')
    expect(pale.textColor).toBe('#000000')
    // Anything else is drawn as its own colour, border included, because the
    // list view's dot and the time-grid block come from borderColor too.
    expect(dark.borderColor).toBe('#1a1a1a')
    expect(dark.textColor).toBe('#ffffff')
  })

  it('gives a feed without a colour of its own a neutral grey', () => {
    const [feed] = drawn({ subscriptionEvents: [anEvent()] })

    expect(feed.backgroundColor).toBe('#888')
  })

  it('uses the feed colour when the subscription has one', () => {
    const [feed] = drawn({ subscriptionEvents: [{ ...anEvent(), color: '#2ecc71' }] })

    expect(feed.backgroundColor).toBe('#2ecc71')
  })
})

describe('which events reach the grid at all', () => {
  it('leaves out an event of a calendar the user has unticked', () => {
    const events = [
      anEvent({ uid: 'mine', calendarHref: `${PERSONAL}a.ics` }),
      anEvent({ uid: 'hidden', calendarHref: `${WORK}b.ics` })
    ]

    const out = drawn({
      events,
      calendars: [calendar(PERSONAL, '#3498db'), calendar(WORK, '#e67e22')],
      hidden: [WORK]
    })

    expect(out.map((e) => e.id)).toEqual(['mine'])
  })

  it('keeps an event whose calendar is not in the list', () => {
    // Unticking hides; not being listed yet is a calendar still loading, and
    // dropping those would blank the grid on every refresh.
    const out = drawn({
      events: [anEvent({ calendarHref: `${WORK}b.ics` })],
      calendars: [calendar(PERSONAL, '#3498db')],
      hidden: [WORK]
    })

    expect(out).toHaveLength(1)
  })

  it('draws the feeds after the calendars, all in one array', () => {
    const out = drawn({
      events: [anEvent({ uid: 'mine' })],
      subscriptionEvents: [anEvent({ uid: 'feed' })]
    })

    expect(out.map((e) => e.id)).toEqual(['mine', 'feed'])
  })

  it('reacts to a calendar being unticked without being rebuilt', () => {
    // It is a computed, and the view relies on that: a ref read once would
    // leave the grid showing a calendar the user has just hidden.
    const hiddenCalendars = ref(new Set<string>())
    const { fcEvents } = useFcEvents({
      events: ref([anEvent()]),
      calendars: ref([calendar(PERSONAL, '#3498db')]),
      hiddenCalendars,
      subscriptionEvents: ref([])
    })
    expect(fcEvents.value).toHaveLength(1)

    hiddenCalendars.value = new Set([PERSONAL])

    expect(fcEvents.value).toHaveLength(0)
  })
})
