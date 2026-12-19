export type RepeatFreq = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
export type RepeatEnd = 'NEVER' | 'COUNT' | 'UNTIL'
export type MonthlyType = 'DAYOFMONTH' | 'NTHWEEKDAY'

export const DAY_NAMES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

export interface ParsedRrule {
  freq: RepeatFreq
  interval: number // 1 = every occurrence, 2 = every 2nd, …
  days: string[]
  monthlyType: MonthlyType
  monthlyByday: string
  endType: RepeatEnd
  count: number
  until: string // YYYY-MM-DD or ''
}

export function getNthWeekday(date: Date): string {
  const day = DAY_NAMES[date.getDay()]
  // A 5th occurrence (days 29-31) is always the last one of its weekday in
  // the month — a 6th cannot exist — so the conventional -1 ("last Saturday")
  // is exact here and matches what other CalDAV clients write, while "5SA"
  // would almost never match a real occurrence.
  const n = Math.ceil(date.getDate() / 7)
  return `${n === 5 ? -1 : n}${day}`
}

export function parseRrule(rrule: string): ParsedRrule {
  const freq = (rrule.match(/FREQ=(\w+)/)?.[1] ?? 'NONE') as RepeatFreq
  const interval = rrule.match(/INTERVAL=(\d+)/)?.[1]
  const bydayRaw = rrule.match(/BYDAY=([^;]+)/)?.[1] ?? ''
  const isNthWeekday = freq === 'MONTHLY' && /^-?\d+[A-Z]{2}$/.test(bydayRaw)
  const days = !isNthWeekday && bydayRaw ? bydayRaw.split(',') : []
  const count = rrule.match(/COUNT=(\d+)/)?.[1]
  const until = rrule.match(/UNTIL=(\d{8})/)?.[1]
  return {
    freq,
    interval: interval ? Math.max(1, parseInt(interval, 10)) : 1,
    days,
    monthlyType: isNthWeekday ? 'NTHWEEKDAY' : 'DAYOFMONTH',
    monthlyByday: isNthWeekday ? bydayRaw : '',
    endType: count ? 'COUNT' : until ? 'UNTIL' : 'NEVER',
    count: count ? parseInt(count, 10) : 10,
    until: until ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : ''
  }
}

// Rule parts the dialog has no control for. A rule carrying any of them cannot
// be rebuilt from the form without changing what it means, so it is kept as it
// came from the server unless the user edits the recurrence on purpose.
const UNMODELLED_PARTS = [
  'BYSETPOS',
  'BYMONTHDAY',
  'BYMONTH',
  'BYWEEKNO',
  'BYYEARDAY',
  'BYHOUR',
  'BYMINUTE',
  'BYSECOND',
  'WKST'
]

/**
 * Parts of `rrule` the form cannot represent, in the order they appear.
 *
 * BYDAY counts as unmodelled outside the two shapes the dialog knows: a day
 * list for WEEKLY, and a single Nth weekday for MONTHLY. A YEARLY rule with
 * BYDAY, or a MONTHLY one with several days, would come back as a bare FREQ.
 */
export function unmodelledRruleParts(rrule: string): string[] {
  const found = UNMODELLED_PARTS.filter((part) => new RegExp(`(^|;)${part}=`, 'i').test(rrule))
  const freq = rrule.match(/FREQ=(\w+)/)?.[1]?.toUpperCase()
  const byday = rrule.match(/BYDAY=([^;]+)/)?.[1]
  if (byday) {
    const isDayList = freq === 'WEEKLY'
    const isNthWeekday = freq === 'MONTHLY' && /^-?\d+[A-Z]{2}$/.test(byday)
    if (!isDayList && !isNthWeekday) found.push('BYDAY')
  }
  return found
}

/**
 * The RRULE to store after an edit.
 *
 * Rebuilding the rule from the form is right when the user touched the
 * recurrence controls, and also when the rule is fully representable (moving a
 * monthly "2nd Tuesday" event to another weekday has to move the rule with it).
 * It is wrong for everything else: renaming an event used to turn
 * "FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1" into a bare "FREQ=MONTHLY", silently
 * repeating the series on a different day.
 */
export function resolveRrule(opts: {
  original?: string
  rebuilt?: string
  recurrenceEdited: boolean
}): string | undefined {
  const { original, rebuilt, recurrenceEdited } = opts
  if (!original) return rebuilt
  if (recurrenceEdited) return rebuilt
  return unmodelledRruleParts(original).length > 0 ? original : rebuilt
}

export interface BuildRruleParams {
  freq: RepeatFreq
  interval?: number // omitted or 1 = every occurrence
  days: string[]
  monthlyType: MonthlyType
  monthlyByday: string // preserved BYDAY for NTHWEEKDAY (e.g. '-1MO', '2TU'); '' means derive from startDate
  endType: RepeatEnd
  count: number
  until: string // YYYY-MM-DD or ''
  startDate: Date
  allDay?: boolean
}

export function buildRrule(params: BuildRruleParams): string | undefined {
  if (params.freq === 'NONE') return undefined
  let rule = `FREQ=${params.freq}`
  if ((params.interval ?? 1) > 1) {
    rule += `;INTERVAL=${Math.floor(params.interval!)}`
  }
  if (params.freq === 'WEEKLY') {
    const days = params.days.length ? params.days : [DAY_NAMES[params.startDate.getDay()]]
    rule += `;BYDAY=${days.join(',')}`
  }
  if (params.freq === 'MONTHLY' && params.monthlyType === 'NTHWEEKDAY') {
    rule += `;BYDAY=${params.monthlyByday || getNthWeekday(params.startDate)}`
  }
  if (params.endType === 'COUNT' && params.count > 0) {
    rule += `;COUNT=${params.count}`
  } else if (params.endType === 'UNTIL' && params.until) {
    rule += `;UNTIL=${buildUntil(params.until, params.allDay ?? false)}`
  }
  return rule
}

/**
 * RFC 5545 requires UNTIL to have the same value type as DTSTART: a DATE for
 * all-day events, a UTC timestamp for timed ones.
 *
 * Timed: end the series at local midnight of the day after the selected date,
 * minus one second, converted to UTC. Writing T235959Z instead used to end the
 * series after local midnight for positive offsets, so a daily 01:00 series
 * "until 20 October" also showed 21 October. The Date constructor is used with
 * wall-time components on purpose: adding milliseconds would drift one hour
 * across a DST transition.
 */
function buildUntil(until: string, allDay: boolean): string {
  const day = until.replace(/-/g, '')
  if (allDay) return day
  const [y, m, d] = until.split('-').map(Number)
  const end = new Date(y, m - 1, d + 1, 0, 0, 0)
  end.setTime(end.getTime() - 1000)
  return end
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
}
