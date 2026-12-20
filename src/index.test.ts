// @vitest-environment happy-dom
//
// #132: this file is the whole contract with the host application - the app id,
// the route names, the auth context, the translations and the menu item - and
// nothing watched any of it. Renaming the month route left the app menu and the
// switcher of #129 pointing at a route that does not exist, with all 969 tests
// passing.
//
// The seam is the object `setup()` returns, which is exactly what the host
// reads. Nothing here reaches into the module.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountWithGettext } from './test-utils/mount'
import { APP_ID, LEGACY_APP_ID } from '@/constants'
import { RELOAD_FLAG } from '@/utils/lazy-view'
import { getInitialView } from '@/utils/fcView'

// `defineWebApplication` hands the object straight back; the real one is in a
// bundle that pulls the entire host runtime in with it.
vi.mock('@opencloud-eu/web-pkg', () => ({
  defineWebApplication: (args: unknown) => args
}))

// Both of these start timers and network calls of their own and guard against
// being called twice, so they are watched rather than run. They are the two
// calls whose absence the comments in index.ts explain at length.
const registerTokenRevocation = vi.fn()
vi.mock('@/composables/useAuth', () => ({
  registerTokenRevocationOnLogout: () => registerTokenRevocation()
}))
const startUpdates = vi.fn()
vi.mock('@/composables/useUpdateAvailable', () => ({
  startUpdateChecks: () => startUpdates()
}))

import app from './index'

type Route = {
  name?: string
  path: string
  redirect?: string
  component?: unknown
  meta?: { authContext?: string; title?: string }
}
type Registration = {
  appInfo: { id: string; name: string; icon: string }
  routes: Route[]
  translations: Record<string, Record<string, string>>
  extensions: { value: { id: string; type: string; label: () => string; path: string }[] }
}

/**
 * What the host gets back from `setup()`.
 *
 * Mounted rather than called: `useGettext` needs an instance, which is the same
 * reason the host runs this inside its own application.
 */
function registered(language = 'en'): Registration {
  let out: Registration | undefined
  mountWithGettext(
    defineComponent({
      setup() {
        out = (app as unknown as { setup: (o: unknown) => Registration }).setup({
          applicationConfig: {}
        })
        return () => h('div')
      }
    }),
    undefined,
    { language }
  )
  return out as Registration
}

const views = () => registered().routes.filter((r) => !r.redirect)

beforeEach(() => {
  registerTokenRevocation.mockClear()
  startUpdates.mockClear()
  window.sessionStorage.clear()
})

describe('how the app names itself', () => {
  it('registers under the current id, not the one it was renamed from', () => {
    // The app was called agenda until #87, and a hard-coded id left over from
    // then is what makes the host mount nothing at all.
    expect(registered().appInfo.id).toBe(APP_ID)
    expect(APP_ID).not.toBe(LEGACY_APP_ID)
  })

  it('is named in the language the host is running in', () => {
    expect(registered('en').appInfo.name).toBe('Calendar')
    expect(registered('de').appInfo.name).toBe('Kalender')
  })

  it('ships the catalogues the host installs as its translations', () => {
    // The host registers these through the returned object; a missing language
    // here is an app that stays in English whatever the user picked.
    expect(Object.keys(registered().translations).sort()).toEqual(['de', 'es'])
  })
})

describe('the routes the host registers', () => {
  it('registers exactly the names everything else points at', () => {
    // The same contract is written in two files: ViewSwitcher links to
    // `${APP_ID}-month` and `${APP_ID}-tasks` (#129) and the host's menu item
    // resolves the app path. Asserted as a whole, because a renamed route is
    // invisible from either side on its own.
    expect(views().map((r) => r.name)).toEqual([
      `${APP_ID}-month`,
      `${APP_ID}-week`,
      `${APP_ID}-day`,
      `${APP_ID}-list`,
      `${APP_ID}-tasks`
    ])
  })

  it('opens the month when the app is entered by its own root', () => {
    const [root] = registered().routes

    expect(root.path).toBe('/')
    expect(root.redirect).toBe(`/${APP_ID}/month`)
  })

  it('requires a signed-in user for every view', () => {
    // Dropping this is a view the host will mount for anyone, and every one of
    // them reads a calendar over CalDAV with the user's own token.
    expect(views().map((r) => r.meta?.authContext)).toEqual([
      'user',
      'user',
      'user',
      'user',
      'user'
    ])
  })

  it('titles every view, so the browser tab is not left blank', () => {
    expect(views().every((r) => r.meta?.title === registered().appInfo.name)).toBe(true)
  })

  it('gives every view a loader rather than a component', () => {
    // Lazily loaded on purpose: the host mounts one view at a time and the
    // calendar grid is the heaviest thing this app ships.
    //
    // That the loader is the deploy-aware one and not a bare `() => import()`
    // cannot be asked of a route record - both shapes are
    // `() => Promise<Component>` and both type-check - so it is asserted as
    // source text in lazy-view.test.ts instead.
    expect(views().every((r) => typeof r.component === 'function')).toBe(true)
  })

  it('points every route at the view it is named after', async () => {
    // Measured in #134: pointing /list at the task list passed the whole suite,
    // because every assertion around here stopped at the shape of the loader
    // and never at what it loads. Resolved rather than read as text, so a route
    // that imports the wrong file is caught by the same test as a route that
    // imports nothing.
    const loaded = Object.fromEntries(
      await Promise.all(
        views().map(async (r) => {
          const mod = await (r.component as () => Promise<{ default: { __name?: string } }>)()
          return [r.path, mod.default.__name]
        })
      )
    )

    expect(loaded).toEqual({
      '/month': 'CalendarView',
      '/week': 'CalendarView',
      '/day': 'CalendarView',
      '/list': 'CalendarView',
      '/tasks': 'TasksView'
    })
  })

  it('gives the calendar views the paths the grid reads back', () => {
    // getInitialView() decides which view to open from the path it was entered
    // by, so these two files have to agree on the spelling. Asserted here as
    // the registered side; fcView.test.ts asserts the reading side against the
    // same four spellings.
    expect(views().map((r) => r.path)).toEqual(['/month', '/week', '/day', '/list', '/tasks'])
  })

  it('opens the view its own path is named after', () => {
    // The contract #134 closed, asserted across both files at once: the paths
    // come from the routes registered here and the views from the function that
    // reads them back. A route renamed on this side falls out of the table, and
    // so does a view the grid stops opening for it - /list was mapped to the
    // list and resolved by no route at all.
    const opened = Object.fromEntries(
      views()
        .filter((r) => r.name !== `${APP_ID}-tasks`)
        .map((r) => {
          window.history.replaceState({}, '', `/apps/${APP_ID}${r.path}`)
          return [r.path, getInitialView()]
        })
    )
    window.history.replaceState({}, '', '/')

    expect(opened).toEqual({
      '/month': 'dayGridMonth',
      '/week': 'timeGridWeek',
      '/day': 'timeGridDay',
      '/list': 'listWeek'
    })
  })
})

describe('the entry in the host application menu', () => {
  it('offers exactly one way in, pointing at this app', () => {
    const [item, ...rest] = registered().extensions.value

    expect(rest).toEqual([])
    expect(item.type).toBe('appMenuItem')
    expect(item.id).toBe(`app.${APP_ID}.menuItem`)
    expect(item.path).toContain(APP_ID)
  })

  it('labels the entry in the language the host is running in', () => {
    // A function rather than a string: the host calls it again when the user
    // changes language, and a captured string would stay in the old one.
    expect(registered('es').extensions.value[0].label()).toBe('Calendario')
    expect(registered('de').extensions.value[0].label()).toBe('Kalender')
  })
})

describe('what booting the app does before anything is shown', () => {
  it('watches for a logout, so the app token is not left behind on the server', () => {
    registered()

    expect(registerTokenRevocation).toHaveBeenCalledTimes(1)
  })

  it('starts asking whether a new version has been deployed', () => {
    // Without this a deploy is a view that fails to mount instead of a banner
    // the user can act on.
    registered()

    expect(startUpdates).toHaveBeenCalledTimes(1)
  })

  it('gives the next deploy its own reload', () => {
    // The app is running, so whatever failed before the last reload is over.
    // Left spent, one failed view in the morning costs the reload for every
    // deploy until the tab is closed.
    window.sessionStorage.setItem(RELOAD_FLAG, 'yes')

    registered()

    expect(window.sessionStorage.getItem(RELOAD_FLAG)).toBe('no')
  })
})
