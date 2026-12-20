import { computed } from 'vue'
import { defineWebApplication } from '@opencloud-eu/web-pkg'
import type { AppMenuItemExtension, Extension } from '@opencloud-eu/web-pkg'
import { urlJoin } from '@opencloud-eu/web-client'
import { useGettext } from 'vue3-gettext'
import { APP_ID } from '@/constants'
import { registerTokenRevocationOnLogout } from '@/composables/useAuth'
import translations from '../l10n/translations.json'
import { lazyView, clearReloadFlag } from '@/utils/lazy-view'
import { startUpdateChecks } from '@/composables/useUpdateAvailable'

export default defineWebApplication({
  setup() {
    registerTokenRevocationOnLogout()

    // The app is running, so whatever went wrong before the last reload is
    // over: give the next deploy its own reload rather than leaving the flag
    // spent for the life of the tab.
    clearReloadFlag()

    // Asking the server now and then what it is serving, so that a deploy is a
    // banner the user can act on instead of a view that fails to mount.
    startUpdateChecks()

    const { $gettext } = useGettext()

    const appInfo = {
      id: APP_ID,
      name: $gettext('Calendar'),
      icon: 'calendar'
    }

    const routes = [
      {
        path: '/',
        redirect: `/${appInfo.id}/month`
      },
      {
        name: `${APP_ID}-month`,
        path: '/month',
        component: lazyView(() => import('./views/CalendarView.vue')),
        meta: { authContext: 'user', title: appInfo.name }
      },
      {
        name: `${APP_ID}-week`,
        path: '/week',
        component: lazyView(() => import('./views/CalendarView.vue')),
        meta: { authContext: 'user', title: appInfo.name }
      },
      {
        name: `${APP_ID}-day`,
        path: '/day',
        component: lazyView(() => import('./views/CalendarView.vue')),
        meta: { authContext: 'user', title: appInfo.name }
      },
      {
        // The list has the same standing as the other three views: it is one of
        // the four buttons in the grid's toolbar, and until #134 it was the only
        // one that could not be bookmarked, linked to or reopened on.
        name: `${APP_ID}-list`,
        path: '/list',
        component: lazyView(() => import('./views/CalendarView.vue')),
        meta: { authContext: 'user', title: appInfo.name }
      },
      {
        name: `${APP_ID}-tasks`,
        path: '/tasks',
        component: lazyView(() => import('./views/TasksView.vue')),
        meta: { authContext: 'user', title: appInfo.name }
      }
    ]

    const extensions = computed<Extension[]>(() => {
      const menuItems: AppMenuItemExtension[] = [
        {
          id: `app.${appInfo.id}.menuItem`,
          type: 'appMenuItem',
          label: () => $gettext('Calendar'),
          icon: appInfo.icon,
          path: urlJoin(appInfo.id)
        }
      ]
      return [...menuItems]
    })

    return {
      appInfo,
      routes,
      translations,
      extensions
    }
  }
})
