// Central place for app identity constants.
// Change APP_ID here and all derived values update automatically.

export const APP_ID = 'agenda'

export const TOKEN_LABEL = APP_ID
export const TOKEN_STORAGE_PREFIX = `oc-${APP_ID}-token:`
export const SUBSCRIPTIONS_STORAGE_PREFIX = `${APP_ID}_subscriptions_`
export const SUBSCRIPTIONS_WEBDAV_DIR = `.${APP_ID}`
export const PRODID = `-//opencloud-${APP_ID}//EN`

// Fallback colour for a calendar the server reports without one. It was
// hardcoded in three places (the sidebar dot, the event colour lookup and the
// create dialog), which meant changing it never changed all of them.
export const DEFAULT_CALENDAR_COLOR = '#0082c9'
