import { describe, it, expect } from 'vitest'
import { patchSeriesIcs, mergeIcs, safeRrule } from './caldav'
import { resolveRrule } from '@/utils/rrule'
import { parseRrule, buildRrule } from '@/utils/rrule'

// Rules written by other CalDAV clients that the event dialog cannot express.
// Renaming an event used to rewrite them from the form, which changed when the
// series repeats. See issue #38.
const FOREIGN_RULES = [
  'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1',
  'FREQ=MONTHLY;BYMONTHDAY=15',
  'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=21',
  'FREQ=WEEKLY;BYDAY=MO,WE;WKST=SU'
]

function seriesIcs(rrule: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VEVENT',
    'UID:series-1',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260306T090000Z',
    'DTEND:20260306T100000Z',
    'SUMMARY:Original title',
    `RRULE:${rrule}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')
}

/** What the dialog decides to save when only the title was edited. */
function rruleAfterTitleEdit(original: string): string | undefined {
  const parsed = parseRrule(original)
  const rebuilt = buildRrule({
    freq: parsed.freq,
    interval: parsed.interval,
    days: parsed.days,
    monthlyType: parsed.monthlyType,
    monthlyByday: parsed.monthlyByday,
    endType: parsed.endType,
    count: parsed.count,
    until: parsed.until,
    startDate: new Date('2026-03-06T09:00:00Z'),
    allDay: false
  })
  return resolveRrule({ original, rebuilt, recurrenceEdited: false })
}

describe('safeRrule keeps rule parts the dialog cannot model', () => {
  for (const rule of FOREIGN_RULES) {
    it(rule, () => {
      const written = safeRrule(rule)
      for (const part of rule.split(';')) {
        expect(written).toContain(part.split('=')[0])
      }
    })
  }
})

describe('renaming a series keeps its recurrence rule (#38)', () => {
  for (const rule of FOREIGN_RULES) {
    it(`patchSeriesIcs preserves ${rule}`, () => {
      const out = patchSeriesIcs(seriesIcs(rule), 'series-1', {
        title: 'Renamed',
        start: new Date(Date.UTC(2026, 2, 6, 9, 0, 0)),
        end: new Date(Date.UTC(2026, 2, 6, 10, 0, 0)),
        allDay: false,
        rrule: rruleAfterTitleEdit(rule)
      })
      expect(out).toContain('SUMMARY:Renamed')
      for (const part of rule.split(';')) {
        const [name, value] = part.split('=')
        expect(out, `${name} lost from ${rule}`).toMatch(
          new RegExp(`${name}=${value.replace(/[-]/g, '\\-')}`)
        )
      }
    })

    it(`mergeIcs preserves ${rule}`, () => {
      const out = mergeIcs(seriesIcs(rule), {
        uid: 'series-1',
        title: 'Renamed',
        start: new Date(Date.UTC(2026, 2, 6, 9, 0, 0)),
        end: new Date(Date.UTC(2026, 2, 6, 10, 0, 0)),
        allDay: false,
        rrule: rruleAfterTitleEdit(rule)
      })
      for (const part of rule.split(';')) {
        const [name] = part.split('=')
        expect(out, `${name} lost from ${rule}`).toContain(`${name}=`)
      }
    })
  }
})
