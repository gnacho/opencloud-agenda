import deLocale from '@fullcalendar/core/locales/de'
import esLocale from '@fullcalendar/core/locales/es'
import { isGerman, currentLanguage } from '@/composables/useI18n'

/**
 * Which view the grid opens on, taken from the path the app was entered by.
 *
 * The app menu links to /week, /day and /list, so each has to land on its own
 * view, and anything else has to fall back rather than show an empty grid.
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
