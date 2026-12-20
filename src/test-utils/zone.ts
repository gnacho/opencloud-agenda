import { vi } from 'vitest'

/**
 * Run `run` with the browser reporting `timeZone` as the user's zone.
 *
 * `userTimeZone()` asks `Intl.DateTimeFormat().resolvedOptions()`, so the zone
 * cannot be set from the outside the way `TZ` sets the one Node formats with.
 * Only the no-argument call is faked: everything else, including the formatters
 * the ICS writers build with an explicit zone, goes to the real implementation.
 */
export function withReportedZone<T>(timeZone: unknown, run: () => T): T {
  const real = Intl.DateTimeFormat as unknown as new (...args: unknown[]) => unknown
  const fake = function (this: unknown, ...args: unknown[]) {
    if (args.length === 0) return { resolvedOptions: () => ({ timeZone }) }
    return new real(...args)
  }
  vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: fake })
  try {
    return run()
  } finally {
    vi.unstubAllGlobals()
  }
}
