// Central place for app identity constants.
// Change APP_ID here and all derived values update automatically.

export const APP_ID = 'calendar'

// The app was called "agenda" until 2.16.0, and the id is not merely a name:
// three of the values derived from it are WHERE USER DATA LIVES, in the browser
// and on the server. Flipping APP_ID on its own would hide every ICS
// subscription stored under `.agenda/` and leave expired tokens labelled
// `agenda` on the server forever, so the old id stays here and the reads that
// depend on it fall back to it (#84).
export const LEGACY_APP_ID = 'agenda'

export const TOKEN_LABEL = APP_ID
export const LEGACY_TOKEN_LABEL = LEGACY_APP_ID

// Session storage, so this one needs no migration: the token is gone when the
// tab closes, and the next one is requested under the new key anyway. The
// server-side label above is the part that outlives the rename.
export const TOKEN_STORAGE_PREFIX = `oc-${APP_ID}-token:`

export const SUBSCRIPTIONS_STORAGE_PREFIX = `${APP_ID}_subscriptions_`
export const LEGACY_SUBSCRIPTIONS_STORAGE_PREFIX = `${LEGACY_APP_ID}_subscriptions_`

export const SUBSCRIPTIONS_WEBDAV_DIR = `.${APP_ID}`
export const LEGACY_SUBSCRIPTIONS_WEBDAV_DIR = `.${LEGACY_APP_ID}`

export const PRODID = `-//opencloud-${APP_ID}//EN`

// Fallback colour for a calendar the server reports without one. It was
// hardcoded in three places (the sidebar dot, the event colour lookup and the
// create dialog), which meant changing it never changed all of them.
export const DEFAULT_CALENDAR_COLOR = '#0082c9'
