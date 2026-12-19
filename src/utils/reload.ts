/**
 * Reloading the page, in one place so that a test can watch it happen.
 *
 * `window.location.reload` cannot be spied on directly under jsdom: the
 * property is not configurable, and replacing `window.location` wholesale works
 * but leaks into every other test in the same file. A module is mockable
 * without touching the environment, which is the only reason this exists as
 * one.
 */
export function reloadPage(): void {
  window.location.reload()
}
