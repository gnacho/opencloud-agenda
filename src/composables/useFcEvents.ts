import { computed, type Ref } from 'vue'
import { findCalendarByHref } from '@/utils/calendarMatch'
import { contrastText, isNearWhite } from '@/utils/theme'
import { DEFAULT_CALENDAR_COLOR } from '@/constants'
import type { Calendar, CalendarEvent } from '@/services/caldav'

/**
 * Turns what the server and the feeds report into what FullCalendar draws.
 *
 * Lifted out of CalendarView unchanged (#77). Two rules live here and are worth
 * finding in one place: an event takes its calendar's colour rather than any
 * COLOR left in the .ics, and a feed event is never editable.
 */
export function useFcEvents(deps: {
  events: Ref<CalendarEvent[]>
  calendars: Ref<Calendar[]>
  hiddenCalendars: Ref<Set<string>>
  subscriptionEvents: Ref<(CalendarEvent & { color?: string })[]>
}) {
  const { events, calendars, hiddenCalendars, subscriptionEvents } = deps

  const fcEvents = computed(() => {
    const caldavEvents = events.value
      .filter((e) => {
        const cal = findCalendarByHref(calendars.value, e.calendarHref)
        return cal ? !hiddenCalendars.value.has(cal.href) : true
      })
      .map((e) => ({
        id: e.uid,
        title: e.title,
        start: e.start,
        end: e.end,
        allDay: e.allDay,
        // Always the calendar's colour: a per-event COLOR is not a feature this
        // app offers, and stale ones left in .ics files by earlier versions would
        // otherwise override the calendar the event now lives in.
        ...eventColors(activeCalColor(e.calendarHref)),
        extendedProps: { event: e, readonly: false }
      }))

    const subEvents = subscriptionEvents.value.map((e) => ({
      id: e.uid,
      title: e.title,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      ...eventColors(e.color ?? '#888'),
      editable: false,
      extendedProps: { event: e, readonly: true }
    }))

    return [...caldavEvents, ...subEvents]
  })

  function activeCalColor(href: string): string {
    return findCalendarByHref(calendars.value, href)?.color ?? DEFAULT_CALENDAR_COLOR
  }

  // The colour is the user's choice and can be anything, including white. The
  // text follows it (black on light, white on dark), and a near-white chip gets
  // the outline token as border so it does not dissolve into the day cell - the
  // list view's dot and the time-grid block are drawn from borderColor too.
  function eventColors(color: string) {
    return {
      backgroundColor: color,
      borderColor: isNearWhite(color) ? 'var(--oc-role-outline, #b0b0b0)' : color,
      textColor: contrastText(color)
    }
  }

  return { fcEvents }
}
