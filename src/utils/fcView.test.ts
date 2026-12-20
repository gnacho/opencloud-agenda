// @vitest-environment happy-dom
//
// #129: the app menu links to /week, /day and /list, and which view each of
// those lands on had one test between them - breaking /week left 907 of 908
// passing. The locale half had none: FullCalendar needs its own locale object,
// and getting it wrong leaves the grid in English inside a translated app.
import { describe, it, expect, afterEach } from 'vitest'
import deLocale from '@fullcalendar/core/locales/de'
import esLocale from '@fullcalendar/core/locales/es'
import { getInitialView, getFcLocale } from './fcView'

/** The path the app was entered by, which is all getInitialView reads. */
function enterAt(path: string) {
  window.history.replaceState({}, '', path)
}

afterEach(() => {
  enterAt('/')
  document.documentElement.lang = ''
})

describe('which view the grid opens on', () => {
  it('opens each view a URL can ask for', () => {
    // Not a menu: the host gets one entry for the app (#132), so these are
    // bookmarks and typed URLs. /list is mapped without a route registering it,
    // which is why it is asserted here and not in index.test.ts.
    const opened: Record<string, string> = {}
    for (const path of ['/week', '/day', '/list']) {
      enterAt(`/apps/calendar${path}`)
      opened[path] = getInitialView()
    }
    // One assertion over all three: a copy-pasted branch that returns the day
    // view for /week is invisible when each is checked on its own.
    expect(opened).toEqual({
      '/week': 'timeGridWeek',
      '/day': 'timeGridDay',
      '/list': 'listWeek'
    })
  })

  it('opens the month on the app root', () => {
    enterAt('/apps/calendar')
    expect(getInitialView()).toBe('dayGridMonth')
  })

  it('falls back to the month rather than showing an empty grid', () => {
    // Anything the menu does not link to, including a path that merely
    // contains one of the names rather than ending in it.
    for (const path of ['/apps/calendar/unknown', '/apps/calendar/week/2026', '/']) {
      enterAt(path)
      expect(getInitialView()).toBe('dayGridMonth')
    }
  })
})

describe('the locale FullCalendar is given', () => {
  it('uses the German one for any German tag', () => {
    // Austrian and Swiss German included: the host sets the regional tag and
    // the grid should not fall back to English for them.
    for (const lang of ['de', 'de-AT', 'de-CH']) {
      document.documentElement.lang = lang
      expect(getFcLocale()).toBe(deLocale)
    }
  })

  it('uses the Spanish one for any Spanish tag', () => {
    for (const lang of ['es', 'es-ES', 'es-419']) {
      document.documentElement.lang = lang
      expect(getFcLocale()).toBe(esLocale)
    }
  })

  it('leaves an untranslated language in English', () => {
    // Only de and es are translated here, so anything else gets the grid's own
    // default rather than a locale object the app does not ship. The empty tag
    // is in the list because the host sets `lang` only after mounting, and it
    // falls through to navigator.language, which the test environment pins to
    // en-US.
    for (const lang of ['en', 'fr', 'nl', '']) {
      document.documentElement.lang = lang
      expect(getFcLocale()).toBe('en')
    }
  })
})
