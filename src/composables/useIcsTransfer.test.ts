// @vitest-environment happy-dom
//
// Issue #103: measured, not assumed - breaking the first branch in this file
// left all 791 tests passing.
//
// Importing writes someone else's file into the user's calendar, and the report
// it produces is the only account of what happened: three independent counts,
// each mentioned only when it is not zero. A count that silently stops being
// mentioned is a failed import that reads like a clean one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { useIcsTransfer } from '@/composables/useIcsTransfer'
import type { Calendar } from '@/services/calendarTypes'

const HREF = 'https://cloud.example/dav/calendars/alice/work/'

function aCalendar(over: Partial<Calendar> = {}): Calendar {
  return {
    href: HREF,
    displayName: 'Work trips',
    color: '#e67e22',
    supportsEvents: true,
    supportsTasks: false,
    ...over
  }
}

type Report = { imported: number; failed: unknown[]; skipped: unknown[] }

function transfer(
  opts: {
    report?: Report
    importThrows?: unknown
    exportThrows?: unknown
    ics?: string
    activeHref?: string | null
    calendars?: Calendar[]
  } = {}
) {
  const calls: string[] = []
  const args: Record<string, unknown[]> = {}
  const record =
    <T>(name: string, result: () => T) =>
    async (...a: unknown[]) => {
      calls.push(name)
      args[name] = a
      return result()
    }

  const deps = {
    calendars: ref(opts.calendars ?? [aCalendar()]),
    activeCalendarHref: ref(opts.activeHref === undefined ? HREF : opts.activeHref),
    reload: record('reload', () => undefined),
    importIcs: record('importIcs', () => {
      if (opts.importThrows !== undefined) throw opts.importThrows
      return opts.report ?? { imported: 3, failed: [], skipped: [] }
    }),
    exportIcs: record('exportIcs', () => {
      if (opts.exportThrows !== undefined) throw opts.exportThrows
      return opts.ics ?? ONE_EVENT
    })
  }
  return { ...useIcsTransfer(deps), calls, args }
}

const ONE_EVENT = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:a@example.org',
  'DTSTART:20260302T090000Z',
  'DTEND:20260302T093000Z',
  'SUMMARY:Standup',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n')

/** A change event from a file input holding one file, as the browser sends it. */
function filePicked(text: string) {
  const input = document.createElement('input')
  input.type = 'file'
  const file = new File([text], 'trips.ics', { type: 'text/calendar' })
  Object.defineProperty(input, 'files', { value: [file], writable: true })
  return { target: input } as unknown as Event
}

function nothingPicked() {
  const input = document.createElement('input')
  input.type = 'file'
  Object.defineProperty(input, 'files', { value: [], writable: true })
  return { target: input } as unknown as Event
}

beforeEach(() => {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:fake'),
    revokeObjectURL: vi.fn()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('what the import reports', () => {
  it('counts what went in', async () => {
    const t = transfer({ report: { imported: 7, failed: [], skipped: [] } })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferMessage.value).toBe('Imported 7 events')
  })

  it.each([
    {
      what: 'writes that failed',
      report: { imported: 2, failed: ['a', 'b'], skipped: [] },
      expected: 'Imported 2 events. 2 could not be written'
    },
    {
      what: 'entries it could not read',
      report: { imported: 2, failed: [], skipped: ['x'] },
      expected: 'Imported 2 events. 1 were not importable'
    },
    {
      what: 'both at once',
      report: { imported: 1, failed: ['a'], skipped: ['x', 'y'] },
      expected: 'Imported 1 events. 1 could not be written. 2 were not importable'
    }
  ])('mentions $what', async ({ report, expected }) => {
    // Three independent parts, each appended only when non-zero. This is the
    // table because they are three separate `if`s: one of them quietly going
    // missing turns a partial import into a clean-looking one.
    const t = transfer({ report })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferMessage.value).toBe(expected)
  })

  it('says so when a file turned out to hold nothing usable', async () => {
    const t = transfer({ report: { imported: 0, failed: [], skipped: ['x', 'y'] } })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferMessage.value).toBe('Imported 0 events. 2 were not importable')
  })
})

describe('what the import does to the grid', () => {
  it('re-reads it when something was written', async () => {
    const t = transfer({ report: { imported: 1, failed: [], skipped: [] } })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.calls).toContain('reload')
  })

  it('leaves it alone when nothing was', async () => {
    // A refetch of the whole visible range to display the same thing, on the
    // one path where the user is already being told it did not work.
    const t = transfer({ report: { imported: 0, failed: ['a'], skipped: [] } })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.calls).not.toContain('reload')
  })

  it('sends the file to the calendar that is open', async () => {
    const t = transfer()
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.args.importIcs[0]).toBe(HREF)
    expect(t.args.importIcs[1]).toBe(ONE_EVENT)
  })
})

describe('the file input', () => {
  it('is emptied before anything else, so the same file can be picked twice', async () => {
    const t = transfer({ report: { imported: 0, failed: ['a'], skipped: [] } })
    const e = filePicked(ONE_EVENT)
    const input = e.target as HTMLInputElement

    // Watched through the setter, not read back afterwards: a file input reads
    // as '' whether or not anything assigned to it, so asserting on its value
    // passes with the line deleted - measured, that is exactly what happened.
    const order: string[] = []
    Object.defineProperty(input, 'value', {
      get: () => '',
      set: (v: string) => order.push(`value=${JSON.stringify(v)}`),
      configurable: true
    })
    await t.handleImportFile(e)
    order.push(...t.calls)

    // A file input does not fire `change` for the same value, so a failed
    // import could not be retried from the same file without this - and it has
    // to happen before the await, or an import that throws never reaches it.
    expect(order[0]).toBe('value=""')
    expect(order).toContain('importIcs')
  })

  it('is emptied even when the import then throws', async () => {
    const t = transfer({ importThrows: new Error('HTTP 507') })
    const e = filePicked(ONE_EVENT)
    const input = e.target as HTMLInputElement
    const assigned: string[] = []
    Object.defineProperty(input, 'value', {
      get: () => '',
      set: (v: string) => assigned.push(v),
      configurable: true
    })
    await t.handleImportFile(e)

    // The retry case that matters most: the import failed, and the user's
    // instinct is to pick the same file again.
    expect(assigned).toEqual([''])
  })

  it('does nothing when the file dialog was dismissed', async () => {
    const t = transfer()
    await t.handleImportFile(nothingPicked())

    expect(t.calls).toEqual([])
    expect(t.transferMessage.value).toBeNull()
    expect(t.transferBusy.value).toBe(false)
  })

  it('does nothing when no calendar is open to import into', async () => {
    const t = transfer({ activeHref: null })
    const e = filePicked(ONE_EVENT)
    const input = e.target as HTMLInputElement
    const assigned: string[] = []
    Object.defineProperty(input, 'value', {
      get: () => '',
      set: (v: string) => assigned.push(v),
      configurable: true
    })
    await t.handleImportFile(e)

    expect(t.calls).toEqual([])
    // Cleared anyway, which is why the reset sits above the guard and not
    // below it: the file was picked with no calendar selected, and after
    // selecting one the user picks the same file again. A dirty input fires no
    // `change` for it, and the second attempt does nothing at all.
    expect(assigned).toEqual([''])
  })

  it('opens the picker and clears whatever the last transfer said', async () => {
    const t = transfer()
    await t.handleImportFile(filePicked(ONE_EVENT))
    expect(t.transferMessage.value).not.toBeNull()

    const input = document.createElement('input')
    const click = vi.spyOn(input, 'click')
    t.importInputRef.value = input
    t.pickImportFile()

    expect(click).toHaveBeenCalled()
    expect(t.transferMessage.value).toBeNull()
  })
})

describe('when the import throws', () => {
  it('reports the reason rather than a count', async () => {
    const t = transfer({ importThrows: new Error('HTTP 507 Insufficient Storage') })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferMessage.value).toBe('HTTP 507 Insufficient Storage')
    expect(t.calls).not.toContain('reload')
  })

  it('says something even when what was thrown is not an Error', async () => {
    const t = transfer({ importThrows: 'the proxy refused it' })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferMessage.value).toBe('the proxy refused it')
  })

  it('stops claiming to be busy, so the buttons come back', async () => {
    const t = transfer({ importThrows: new Error('Nope') })
    await t.handleImportFile(filePicked(ONE_EVENT))

    expect(t.transferBusy.value).toBe(false)
  })
})

describe('exporting', () => {
  it('hands over a file named after the calendar', async () => {
    const t = transfer()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await t.handleExport()

    expect(URL.createObjectURL).toHaveBeenCalled()
    expect(click).toHaveBeenCalled()
    const a = click.mock.instances[0] as HTMLAnchorElement
    expect(a.download).toBe('work-trips.ics')
    click.mockRestore()
  })

  it('says something when the export throws a value that is not an Error', async () => {
    // Issue #280: the import side had this covered and the export side did not,
    // so `String(err)` here had never run. The message slot is the only report
    // there is - it stays on screen until the next action - so a bare string
    // thrown by an interceptor or a proxy shim has to reach it rather than
    // leaving the panel claiming "Exporting…" for ever.
    const t = transfer({ exportThrows: 'the proxy refused it' })
    await t.handleExport()

    expect(t.transferMessage.value).toBe('the proxy refused it')
    expect(t.transferBusy.value).toBe(false)
  })

  it('counts what it actually exported, not what was on screen', async () => {
    const t = transfer()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await t.handleExport()

    expect(t.transferMessage.value).toBe('Exported 1 events')
    vi.restoreAllMocks()
  })

  it('revokes the object URL later, not on the same tick', async () => {
    const t = transfer()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.useFakeTimers()
    await t.handleExport()

    // Revoking synchronously after click() cancels the download in some
    // browsers, so the timeout is the fix and not an accident.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake')
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does nothing when there is no calendar to export', async () => {
    const t = transfer({ activeHref: null })
    await t.handleExport()
    expect(t.calls).toEqual([])
  })

  it('does nothing when the open href matches no known calendar', async () => {
    // The sidebar and the grid can disagree for a moment after a delete; asking
    // the server for a collection that is gone would report a 404 as a failed
    // export.
    const t = transfer({ calendars: [aCalendar({ href: 'https://cloud.example/other/' })] })
    await t.handleExport()
    expect(t.calls).toEqual([])
  })

  it('reports a failure instead of downloading an empty file', async () => {
    const t = transfer({ exportThrows: new Error('HTTP 403 Forbidden') })
    await t.handleExport()

    expect(t.transferMessage.value).toBe('HTTP 403 Forbidden')
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(t.transferBusy.value).toBe(false)
  })
})
