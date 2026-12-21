// @vitest-environment happy-dom
//
// Issue #103: measured, not assumed - breaking the first branch in this file
// left all 791 tests passing.
//
// This composable decides how much of a series a drag rewrites. Crossing two of
// its three answers means dragging one occurrence rewrites the whole series,
// which is the defect the scope question was added to prevent. So the tests are
// mostly one table: an answer in, exactly one write out, and no other.
import { describe, it, expect, vi } from 'vitest'
import { useMoveScope } from '@/composables/useMoveScope'
import type { CalendarEvent } from '@/services/caldav'

const RANGE = { start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) }

function anEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    uid: 'series-1',
    title: 'Standup',
    start: new Date(2026, 2, 2, 9, 0),
    end: new Date(2026, 2, 2, 9, 30),
    allDay: false,
    calendarHref: 'https://cloud.example/dav/calendars/alice/work/series-1.ics',
    ...over
  }
}

/**
 * The composable with every dependency recorded. `resolve` is held so a test
 * can look at the state while the write is still in flight.
 */
function scope(opts: { fail?: unknown; range?: { start: Date; end: Date } } = {}) {
  const calls: string[] = []
  const args: Record<string, unknown[]> = {}
  let release: (() => void) | undefined
  const gate = new Promise<void>((r) => {
    release = r
  })

  const op =
    (name: string) =>
    async (...a: unknown[]) => {
      calls.push(name)
      args[name] = a
      await gate
      if (opts.fail !== undefined) throw opts.fail
    }

  const deps = {
    updateInstance: op('updateInstance'),
    updateSeriesFrom: op('updateSeriesFrom'),
    moveSeries: op('moveSeries'),
    loadEvents: op('loadEvents'),
    // A getter, as the real caller hands it: the range it reads has to be the
    // one on screen when the reload happens (#229).
    currentRange: () => opts.range ?? RANGE
  }
  // Nothing is deferred unless a test asks: `release` is called immediately and
  // the gate is already resolved for everyone who does not care.
  release!()
  return { ...useMoveScope(deps), calls, args }
}

const revertSpy = () => vi.fn()

describe('which write each answer maps to', () => {
  it.each([
    { scope: 'this', writes: 'updateInstance' },
    { scope: 'following', writes: 'updateSeriesFrom' },
    { scope: 'all', writes: 'moveSeries' }
  ])('answering "$scope" calls $writes and nothing else', async ({ scope: answer, writes }) => {
    const s = scope()
    s.promptMoveScope(anEvent(), anEvent({ start: new Date(2026, 2, 3, 9, 0) }), revertSpy())
    await s.applyMoveScope(answer)

    // The three writes differ in blast radius, from one occurrence to the whole
    // series, so "called the right one" is not enough: no other may run.
    expect(
      s.calls.filter((c) => c !== 'loadEvents'),
      `"${answer}" should write once`
    ).toEqual([writes])
  })

  it('writes the event as it was dropped, not as it was', async () => {
    const s = scope()
    const original = anEvent()
    const moved = anEvent({ start: new Date(2026, 2, 5, 11, 0) })
    s.promptMoveScope(original, moved, revertSpy())
    await s.applyMoveScope('this')

    // By content, not by identity: the prompt is held in a `ref`, which deep
    // wraps the event, so what the write receives is a reactive proxy of it and
    // never the same object. The two differ by three days and two hours, which
    // is what makes this assertion say something.
    expect(s.args.updateInstance[0]).toEqual(moved)
    expect((s.args.updateInstance[0] as CalendarEvent).start).not.toEqual(original.start)
  })

  it('tells moveSeries where the event started, which is how it computes the shift', async () => {
    const s = scope()
    const original = anEvent({ start: new Date(2026, 2, 2, 9, 0) })
    const moved = anEvent({ start: new Date(2026, 2, 2, 11, 0) })
    s.promptMoveScope(original, moved, revertSpy())
    await s.applyMoveScope('all')

    // Moving a whole series is a delta, and the delta needs both ends. Handed
    // the moved start it would be zero and the series would not move at all.
    expect(s.args.moveSeries).toEqual([moved, original.start])
  })
})

describe('after the write goes through', () => {
  it('re-reads the range on screen instead of trusting the drag', async () => {
    const s = scope()
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('following')

    // A recurring write can produce something other than what was dropped - an
    // exception splitting off, a series clamped to its last occurrence - so the
    // server gets the last word.
    expect(s.args.loadEvents).toEqual([RANGE.start, RANGE.end])
    expect(s.calls.at(-1)).toBe('loadEvents')
  })

  it('re-reads the month the user is on now, not the one it started on', async () => {
    // The caller keeps the range in a variable it rebinds on every view change,
    // so a snapshot taken at setup stays on the range of the first render
    // forever - which is how editing a series on any other month came to reload
    // the two months around today and empty the month on screen (#229).
    const first = { start: new Date(2026, 2, 1), end: new Date(2026, 3, 1) }
    const second = { start: new Date(2026, 8, 1), end: new Date(2026, 9, 1) }
    let shown = first
    const calls: string[][] = []
    const s = useMoveScope({
      updateInstance: async () => {},
      updateSeriesFrom: async () => {},
      moveSeries: async () => {},
      loadEvents: async (start: Date, end: Date) => {
        calls.push([start.toISOString(), end.toISOString()])
      },
      currentRange: () => shown
    })

    shown = second
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('this')

    expect(calls).toEqual([[second.start.toISOString(), second.end.toISOString()]])
  })

  it('closes the question and leaves the event where it was dropped', async () => {
    const s = scope()
    const revert = revertSpy()
    s.promptMoveScope(anEvent(), anEvent(), revert)
    await s.applyMoveScope('this')

    expect(s.movePrompt.value).toBeNull()
    expect(revert).not.toHaveBeenCalled()
    expect(s.moveBusy.value).toBe(false)
    expect(s.moveError.value).toBeNull()
  })
})

describe('when the write fails', () => {
  it('puts the event back, because the screen already moved it', async () => {
    const s = scope({ fail: new Error('Moving recurring events is not supported') })
    const revert = revertSpy()
    s.promptMoveScope(anEvent(), anEvent(), revert)
    await s.applyMoveScope('all')

    // FullCalendar moved it optimistically on drop. Without the revert the grid
    // shows a time the server never stored, until something else reloads.
    expect(revert).toHaveBeenCalledTimes(1)
    expect(s.moveError.value).toBe('Moving recurring events is not supported')
  })

  it('keeps the question open so a narrower scope can be tried', async () => {
    const s = scope({ fail: new Error('Nope') })
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('all')

    expect(s.movePrompt.value).not.toBeNull()
    expect(s.moveBusy.value).toBe(false)
  })

  it('does not reload a range nothing was written to', async () => {
    const s = scope({ fail: new Error('Nope') })
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('this')

    expect(s.calls).not.toContain('loadEvents')
  })

  it('says something even when what was thrown is not an Error', async () => {
    const s = scope({ fail: 'HTTP 412 Precondition Failed' })
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('this')

    expect(s.moveError.value).toBe('HTTP 412 Precondition Failed')
  })
})

describe('dismissing the question', () => {
  it('puts the event back and asks nothing', () => {
    const s = scope()
    const revert = revertSpy()
    s.promptMoveScope(anEvent(), anEvent(), revert)
    s.cancelMoveScope()

    expect(revert).toHaveBeenCalledTimes(1)
    expect(s.movePrompt.value).toBeNull()
    expect(s.calls).toEqual([])
  })

  it('survives being dismissed when nothing was asked', () => {
    const s = scope()
    expect(() => s.cancelMoveScope()).not.toThrow()
  })

  it('clears a failure, so the next drag does not inherit it', async () => {
    const s = scope({ fail: new Error('Nope') })
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('this')
    expect(s.moveError.value).toBe('Nope')

    s.cancelMoveScope()
    expect(s.moveError.value).toBeNull()
  })

  it('clears a failure when the next drag asks, too', async () => {
    const s = scope({ fail: new Error('Nope') })
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    await s.applyMoveScope('this')

    // The prompt stays open after a failure, so the next drag replaces it
    // rather than following a cancel: that path has to clear the message too,
    // or the new question arrives wearing the old answer's error.
    s.promptMoveScope(anEvent(), anEvent(), revertSpy())
    expect(s.moveError.value).toBeNull()
  })
})

describe('answering a question that is not there', () => {
  it('writes nothing, rather than guessing which event was meant', async () => {
    const s = scope()
    await s.applyMoveScope('all')

    expect(s.calls).toEqual([])
    expect(s.moveBusy.value).toBe(false)
  })
})

describe('an answer that was never offered', () => {
  it('writes nothing, rather than falling through to the widest operation', async () => {
    // Unreachable today - the dialog emits the ids this composable gave it -
    // and a test because the `else` used to be `moveSeries`, so any new option
    // rewrote the whole series by default (#106).
    const s = scope()
    const revert = revertSpy()
    s.promptMoveScope(anEvent(), anEvent(), revert)
    await s.applyMoveScope('everything-everywhere')

    expect(s.calls).toEqual([])
    // And the question stays open with no error, since nothing was attempted.
    expect(s.movePrompt.value).not.toBeNull()
    expect(revert).not.toHaveBeenCalled()
    expect(s.moveBusy.value).toBe(false)
  })
})

describe('the choices it offers', () => {
  it('lists them narrowest first, each saying what it leaves alone', () => {
    const s = scope()
    expect(s.moveOptions.value.map((o) => o.id)).toEqual(['this', 'following', 'all'])

    // The order is the safety: the dialog starts on the first one, so the
    // narrowest answer is the default and the widest needs a deliberate click.
    expect(s.moveOptions.value[0].hint).toContain('The rest of the series stays')
    expect(s.moveOptions.value[1].hint).toContain('The earlier ones stay')
    expect(s.moveOptions.value[2].hint).toContain('earlier events included')
  })

  it('matches the ids the writes are chosen by', async () => {
    // A renamed label is cosmetic; a renamed id silently reroutes the write to
    // the `else`, which is the widest operation there is.
    const s = scope()
    for (const option of s.moveOptions.value) {
      const one = scope()
      one.promptMoveScope(anEvent(), anEvent(), revertSpy())
      await one.applyMoveScope(option.id)
      expect(one.calls.filter((c) => c !== 'loadEvents').length, option.id).toBe(1)
    }
  })
})
