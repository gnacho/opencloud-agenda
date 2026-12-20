import deLocale from '@fullcalendar/core/locales/de'
import esLocale from '@fullcalendar/core/locales/es'
import { isGerman, currentLanguage } from '@/composables/useI18n'

/**
 * Which view the grid opens on, taken from the path the app was entered by.
 *
 * A bookmark or a typed URL, not a menu: the host application is given one
 * entry for the whole app, so /month, /week and /day are reached by hand and
 * have to land on their own view rather than on an empty grid.
 *
 * /list is mapped and no route registers it (measured in #132): the list is
 * reachable from the grid's own toolbar, so the mapping is waiting for a route
 * that may never come. Left here rather than removed, because it costs one
 * comparison and removing it is the half of the decision that cannot be undone
 * by a bookmark someone already has.
 */
export function getInitialView(): string {
  const path = window.location.pathname
  if (path.endsWith('/week')) return 'timeGridWeek'
  if (path.endsWith('/day')) return 'timeGridDay'
  if (path.endsWith('/list')) return 'listWeek'
  return 'dayGridMonth'
}

/** FullCalendar needs its own locale object; only de and es are translated here. */
export function getFcLocale() {
  if (isGerman()) return deLocale
  if (currentLanguage().startsWith('es')) return esLocale
  return 'en'
}
