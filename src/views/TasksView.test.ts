// @vitest-environment happy-dom
//
// Issue #95: TasksView.vue is 521 lines and had no test - measured, not
// assumed: a deliberately broken branch in it left all 652 tests passing.
//
// The ICS layer below is already covered (taskIcs.test.ts) and the dialog
// above it now too (#95, TaskDialog.test.ts). What is left here is what the
// view itself owns: which calendars it offers, the order of the list, and what
// it does when a write fails. Driven through the composable it calls and the
// child it renders, not through its private functions.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, nextTick } from 'vue'
import type { CalendarTask } from '@/services/caldav'

// --- the host application ---------------------------------------------------

vi.mock('@opencloud-eu/web-pkg', () => ({
  useMessages: () => ({ showErrorMessage: vi.fn() }),
  useAuthStore: () => ({ accessToken: 'token' }),
  useUserStore: () => ({ user: { id: 'p1', onPremisesSamAccountName: 'alice' } }),
  useConfigStore: () => ({ serverUrl: 'https://cloud.example' })
}))

vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({
    userId: computed(() => 'p1'),
    accessToken: computed(() => 'token'),
    authUsername: computed(() => 'alice'),
    serverUrl: computed(() => 'https://cloud.example')
  })
}))

// --- what the composable hands the view -------------------------------------

const TODOS = 'https://cloud.example/dav/calendars/alice/todos/'
const OTHER = 'https://cloud.example/dav/calendars/alice/other/'
const EVENTS_ONLY = 'https://cloud.example/dav/calendars/alice/events/'

const calendars = ref<any[]>([])
const tasks = ref<CalendarTask[]>([])
const hiddenCalendars = ref<Set<string>>(new Set())
const activeTaskCalendarHref = ref<string | null>(TODOS)
const loading = ref(false)
const tasksLoading = ref(false)
const error = ref<string | null>(null)

const calls = {
  toggleCalendar: vi.fn(),
  loadCalendars: vi.fn(),
  loadTasks: vi.fn(),
  createTask: vi.fn(),
  updateTask: vi.fn(),
  toggleTaskCompletion: vi.fn(),
  deleteTask: vi.fn()
}

vi.mock('@/composables/useCalendar', () => ({
  useCalendar: () => ({
    loading,
    tasksLoading,
    error,
    calendars,
    tasks,
    activeTaskCalendarHref,
    hiddenCalendars,
    ...calls
  })
}))

import { mountWithGettext, textsOf } from '../test-utils/mount'
import TasksView from './TasksView.vue'
import { field, fill, button, save } from '../test-utils/forms'

function aTask(over: Partial<CalendarTask> = {}): CalendarTask {
  return {
    uid: 'task-1',
    title: 'Pay rent',
    status: 'NEEDS-ACTION',
    percentComplete: 0,
    calendarHref: `${TODOS}task-1.ics`,
    ...over
  }
}

beforeEach(() => {
  Object.values(calls).forEach((fn) => fn.mockReset())
  calendars.value = [
    { href: TODOS, displayName: 'Todos', color: '#3498db', supportsTasks: true },
    { href: OTHER, displayName: 'Other', supportsTasks: true },
    { href: EVENTS_ONLY, displayName: 'Events only', supportsEvents: true }
  ]
  tasks.value = []
  hiddenCalendars.value = new Set()
  activeTaskCalendarHref.value = TODOS
  loading.value = false
  tasksLoading.value = false
  error.value = null
})

describe('which calendars it offers', () => {
  it('lists only the collections that announce VTODO', () => {
    const w = mountWithGettext(TasksView, undefined)
    // A plain event calendar here would offer a task list the server refuses:
    // CalDAV advertises the component types a collection accepts, and this is
    // the view that has to respect the answer.
    expect(textsOf(w, '.calendar-list .cal-name')).toEqual(['Todos', 'Other'])
  })

  it('hands the dialog the same filtered list, so a task cannot be filed where it cannot go', async () => {
    const w = mountWithGettext(TasksView, undefined)
    await button(w, '+ New').trigger('click')

    const dialog = w.findComponent({ name: 'TaskDialog' })
    expect(dialog.props('calendars').map((c: any) => c.displayName)).toEqual(['Todos', 'Other'])
  })

  it('has nothing to create into when no collection takes tasks', async () => {
    calendars.value = [{ href: EVENTS_ONLY, displayName: 'Events only', supportsEvents: true }]
    activeTaskCalendarHref.value = null
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()

    expect((button(w, '+ New').element as HTMLButtonElement).disabled).toBe(true)
    expect(w.find('.empty-state').text()).toBe('No task calendars')
  })

  it('gives a calendar the server left uncoloured the app default', async () => {
    // The server only sends a colour if someone set one, and a dot with no
    // background is no dot at all: the row loses the only thing that tells the
    // calendars apart at a glance (#176).
    const w = mountWithGettext(TasksView, undefined)
    expect(w.findAll('.cal-dot').map((dot) => dot.attributes('style'))).toEqual([
      'background-color: #3498db;',
      'background-color: #0082c9;'
    ])
  })

  it('tells the two kinds of empty apart', async () => {
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    // There are task calendars, they are just empty. Saying "no task
    // calendars" here would send the user to create a collection they have.
    expect(w.find('.empty-state').text()).toBe('No tasks')
  })
})

describe('the task lists in the sidebar', () => {
  const rows = (w: ReturnType<typeof mountWithGettext>) => w.findAll('.calendar-list li')

  it('selects the list a click landed on, which is where a new task goes', async () => {
    // Issue #253: neither thing a row does was executed by any test. This one
    // decides which collection `+ New` files into, so wired wrong every task
    // lands in whichever list the app defaulted to, whatever the user picked.
    const w = mountWithGettext(TasksView, undefined)
    expect(rows(w)[0].classes()).toContain('active')

    await rows(w)[1].trigger('click')
    await nextTick()

    expect(activeTaskCalendarHref.value).toBe(OTHER)
    expect(rows(w)[1].classes()).toContain('active')
    expect(rows(w)[0].classes()).not.toContain('active')
  })

  it('hides a list from the checkbox without selecting it', async () => {
    // Two things at once, and the second is what `@click.stop` is for: the
    // checkbox sits inside the row, so without it hiding a list also makes it
    // the list new tasks are filed into.
    const w = mountWithGettext(TasksView, undefined)

    await rows(w)[1].find('input[type=checkbox]').trigger('click')
    await nextTick()

    expect(calls.toggleCalendar).toHaveBeenCalledWith(OTHER)
    expect(activeTaskCalendarHref.value).toBe(TODOS)
  })

  it('shows a list as ticked while it is visible and unticked once hidden', async () => {
    hiddenCalendars.value = new Set([OTHER])
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()

    expect(
      rows(w).map((r) => (r.find('input[type=checkbox]').element as HTMLInputElement).checked)
    ).toEqual([true, false])
  })
})

describe('the order of the list', () => {
  it('puts what is still to do before what is done', async () => {
    tasks.value = [
      aTask({ uid: 'a', title: 'Done thing', status: 'COMPLETED', percentComplete: 100 }),
      aTask({ uid: 'b', title: 'Open thing' })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-title')).toEqual(['Open thing', 'Done thing'])
  })

  it('puts them in that order whichever way round the server sent them', async () => {
    // Issue #253: the test above sends the finished task first, and a two-item
    // sort only calls the comparator one way round - so the arm that pushes a
    // finished task *down* was taken and the one that keeps an open task *up*
    // was not. Inverted, ticking a task off would float it to the top.
    tasks.value = [
      aTask({ uid: 'b', title: 'Open thing' }),
      aTask({ uid: 'a', title: 'Done thing', status: 'COMPLETED', percentComplete: 100 })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-title')).toEqual(['Open thing', 'Done thing'])
  })

  it('orders by due date, and puts the undated last rather than first', async () => {
    tasks.value = [
      aTask({ uid: 'a', title: 'No date' }),
      aTask({ uid: 'b', title: 'Later', due: new Date(2026, 5, 1) }),
      aTask({ uid: 'c', title: 'Sooner', due: new Date(2026, 2, 1) })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    // A missing due date sorts as +Infinity. Treating it as 0 - which is what
    // a `?? 0` would do - would push every undated task to the very top.
    //
    // Measured in #145, and the reason this note is here: changing only ONE
    // side of the comparison (`ad` but not `bd`) does NOT fail this test. That
    // mutant makes the comparator inconsistent rather than wrong, and which
    // order comes out of an inconsistent comparator is up to the sort
    // algorithm - here it happens to match. A comparator has to be mutated on
    // both sides at once to be measured at all.
    expect(textsOf(w, '.task-title')).toEqual(['Sooner', 'Later', 'No date'])
  })

  it('falls back to the title when two tasks are equally urgent', async () => {
    tasks.value = [
      aTask({ uid: 'a', title: 'Banana', due: new Date(2026, 2, 1) }),
      aTask({ uid: 'b', title: 'Apple', due: new Date(2026, 2, 1) })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    // Otherwise the order is whatever the server returned, which changes
    // between reloads and makes the list jump under the pointer.
    expect(textsOf(w, '.task-title')).toEqual(['Apple', 'Banana'])
  })

  it('breaks the tie in the language of the list, not in code-point order', async () => {
    // The fixture above uses plain ASCII names, where localeCompare and a raw
    // < agree, so the comparison could be swapped for a raw one with nothing
    // failing (#176). These are names a Spanish or German user has: raw, every
    // lower-case title sorts after every upper-case one and anything accented
    // lands at the end of the list.
    const sameDay = new Date(2026, 2, 1)
    tasks.value = [
      aTask({ uid: 'a', title: 'banana', due: sameDay }),
      aTask({ uid: 'b', title: 'Apple', due: sameDay }),
      aTask({ uid: 'c', title: 'Ärger', due: sameDay }),
      aTask({ uid: 'd', title: 'zebra', due: sameDay })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-title')).toEqual(['Apple', 'Ärger', 'banana', 'zebra'])
  })

  it('hides the tasks of a calendar the user unchecked', async () => {
    tasks.value = [
      aTask({ uid: 'a', title: 'In todos' }),
      aTask({ uid: 'b', title: 'In other', calendarHref: `${OTHER}b.ics` })
    ]
    hiddenCalendars.value = new Set([OTHER])
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-title')).toEqual(['In todos'])
  })

  it('keeps a task whose calendar is not in the list rather than hiding it silently', async () => {
    // A task from a collection that is gone, or not yet loaded. Dropping it
    // would be losing data on screen with no way for the user to notice.
    tasks.value = [aTask({ uid: 'a', title: 'Orphan', calendarHref: 'https://elsewhere/x.ics' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-title')).toEqual(['Orphan'])
  })
})

describe('what a row shows', () => {
  it('names the priority bucket instead of printing the RFC number', async () => {
    tasks.value = [
      aTask({ uid: 'a', title: 'High one', priority: 1, due: new Date(2026, 2, 1) }),
      aTask({ uid: 'b', title: 'Medium one', priority: 5, due: new Date(2026, 2, 2) }),
      aTask({ uid: 'c', title: 'Low one', priority: 9, due: new Date(2026, 2, 3) })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-priority')).toEqual(['High', 'Medium', 'Low'])
  })

  it('puts every RFC priority in the right bucket, edges included', async () => {
    // The test above uses 1, 5 and 9 - the middle of each bucket, where nothing
    // is decided. The edges are 4 and 6, and each of the two comparisons can be
    // moved by one with every test still passing (#176).
    tasks.value = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((priority, i) =>
      aTask({ uid: `p${priority}`, title: `t${priority}`, priority, due: new Date(2026, 2, i + 1) })
    )
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-priority')).toEqual([
      'High',
      'High',
      'High',
      'High',
      'Medium',
      'Low',
      'Low',
      'Low',
      'Low'
    ])
  })

  it('prints the due date with its month and year spelled out', async () => {
    // A date with no year is a date the user cannot act on once it is more than
    // a few months away, and a numeric month is ambiguous between the two sides
    // of the Atlantic (#176).
    tasks.value = [
      aTask({ uid: 'a', due: new Date(2026, 2, 9) }),
      aTask({ uid: 'b', due: new Date(2027, 11, 31) })
    ]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(textsOf(w, '.task-due')).toEqual(['Mar 9, 2026', 'Dec 31, 2027'])
  })

  it('says nothing at all when there is no priority', async () => {
    tasks.value = [aTask({ priority: 0 })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    // `0` means "no priority" in RFC 5545, and a row labelled "High" because
    // of a falsy check would be the file saying something it does not say.
    expect(w.find('.task-priority').exists()).toBe(false)
  })

  it('marks a completed task as completed', async () => {
    tasks.value = [aTask({ status: 'COMPLETED', percentComplete: 100 })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(w.find('.task-list li').classes()).toContain('done')
    expect((w.find('.task-list input[type=checkbox]').element as HTMLInputElement).checked).toBe(
      true
    )
  })
})

describe('writing a task', () => {
  it('creates it in the calendar the dialog chose, not in the active one', async () => {
    calls.createTask.mockResolvedValue(undefined)
    const w = mountWithGettext(TasksView, undefined)
    await button(w, '+ New').trigger('click')

    const dialog = w.findComponent({ name: 'TaskDialog' })
    await fill(dialog as any, 'Title', 'Pay rent')
    await field(dialog as any, 'Calendar').setValue(OTHER)
    await save(dialog as any)
    await nextTick()

    expect(calls.createTask).toHaveBeenCalledTimes(1)
    expect(calls.createTask.mock.calls[0][1]).toBe(OTHER)
    expect(w.findComponent({ name: 'TaskDialog' }).exists()).toBe(false)
  })

  it('opens the dialog on the row the user clicked', async () => {
    tasks.value = [aTask({ uid: 'a', title: 'First' }), aTask({ uid: 'b', title: 'Second' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.findAll('.task-list li')[1].findAll('.task-btn')[0].trigger('click')

    expect(w.findComponent({ name: 'TaskDialog' }).props('task').uid).toBe('b')
  })

  it('leaves the dialog empty for a new task after an edit', async () => {
    tasks.value = [aTask({ uid: 'a', title: 'First' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-btn').trigger('click')
    await w.findComponent({ name: 'TaskDialog' }).vm.$emit('close')
    await button(w, '+ New').trigger('click')

    // The editing task is a ref that outlives the dialog, so a stale one here
    // means "New" silently edits the last task the user opened.
    expect(w.findComponent({ name: 'TaskDialog' }).props('task')).toBe(null)
  })

  it('saves an edit and gets out of the way', async () => {
    calls.updateTask.mockResolvedValue(undefined)
    tasks.value = [aTask({ uid: 'a', title: 'First' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.findAll('.task-btn')[0].trigger('click')

    const dialog = w.findComponent({ name: 'TaskDialog' })
    await fill(dialog as any, 'Title', 'Renamed')
    await save(dialog as any)
    await nextTick()

    expect(calls.updateTask).toHaveBeenCalledTimes(1)
    expect(calls.updateTask.mock.calls[0][0].title).toBe('Renamed')
    // Each handler closes the dialog itself, so each one needs saying.
    expect(w.findComponent({ name: 'TaskDialog' }).exists()).toBe(false)
  })

  it('closes the dialog after deleting from inside it', async () => {
    calls.deleteTask.mockResolvedValue(undefined)
    tasks.value = [aTask({ uid: 'a', title: 'First' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.findAll('.task-btn')[0].trigger('click')
    await button(w.findComponent({ name: 'TaskDialog' }) as any, 'Delete').trigger('click')
    await nextTick()

    expect(calls.deleteTask).toHaveBeenCalledTimes(1)
    expect(w.findComponent({ name: 'TaskDialog' }).exists()).toBe(false)
  })

  it('deletes straight from the row, without asking the dialog', async () => {
    calls.deleteTask.mockResolvedValue(undefined)
    tasks.value = [aTask({ uid: 'a', title: 'First' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.findAll('.task-btn')[1].trigger('click')

    expect(calls.deleteTask).toHaveBeenCalledTimes(1)
    expect(calls.deleteTask.mock.calls[0][0].uid).toBe('a')
  })

  it('toggles completion from the checkbox', async () => {
    calls.toggleTaskCompletion.mockResolvedValue(undefined)
    tasks.value = [aTask({ uid: 'a' })]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-list input[type=checkbox]').trigger('change')

    expect(calls.toggleTaskCompletion).toHaveBeenCalledTimes(1)
    expect(calls.toggleTaskCompletion.mock.calls[0][0].uid).toBe('a')
  })
})

describe('when a write fails', () => {
  it('keeps the dialog open with what the user typed, and says why', async () => {
    calls.createTask.mockRejectedValue(new Error('412 Precondition Failed'))
    const w = mountWithGettext(TasksView, undefined)
    await button(w, '+ New').trigger('click')

    const dialog = w.findComponent({ name: 'TaskDialog' })
    await fill(dialog as any, 'Title', 'Pay rent')
    await save(dialog as any)
    await nextTick()
    await nextTick()

    // Closing here would throw away the form: the user would have to retype it
    // to find out whether the second attempt worked either.
    expect(w.findComponent({ name: 'TaskDialog' }).exists()).toBe(true)
    expect(w.find('.failure').text()).toContain('412 Precondition Failed')
  })

  it('reports it in the page rather than at a native alert', async () => {
    calls.toggleTaskCompletion.mockRejectedValue(new Error('Network down'))
    tasks.value = [aTask()]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-list input[type=checkbox]').trigger('change')
    await nextTick()

    // role=alert, so a screen reader is told without the focus being stolen.
    expect(w.find('.failure').attributes('role')).toBe('alert')
    expect(w.find('.failure').text()).toContain('Network down')
  })

  it('shows the message itself, not the stringified error', async () => {
    // The two assertions above use toContain, and String(new Error('x')) is
    // "Error: x", which contains "x" - so the branch choosing between
    // e.message and String(e) was invisible (#176). Anchored at the start, it
    // is not: what the user reads has to begin with what the server said.
    calls.toggleTaskCompletion.mockRejectedValue(new Error('412 Precondition Failed'))
    tasks.value = [aTask()]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-list input[type=checkbox]').trigger('change')
    await nextTick()

    expect(w.find('.failure').text()).toMatch(/^412 Precondition Failed/)
  })

  it('reports a rejection that is not an Error at all', async () => {
    // Which is what a thrown string from a library, or a fetch failure in some
    // browsers, looks like. Collapsed to a fixed word, the user is told
    // something went wrong and nothing about what (#176).
    calls.toggleTaskCompletion.mockRejectedValue('Load failed')
    tasks.value = [aTask()]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-list input[type=checkbox]').trigger('change')
    await nextTick()

    expect(w.find('.failure').text()).toMatch(/^Load failed/)
  })

  it('lets the user dismiss the message', async () => {
    calls.toggleTaskCompletion.mockRejectedValue(new Error('Network down'))
    tasks.value = [aTask()]
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    await w.find('.task-list input[type=checkbox]').trigger('change')
    await nextTick()
    await w.find('.failure-dismiss').trigger('click')

    expect(w.find('.failure').exists()).toBe(false)
  })

  // Each handler clears the previous failure itself, and there are four of
  // them with the same line in each. A test that drives one says nothing about
  // the other three - which is how the mutation sweep for #95 found the create
  // path uncovered while the delete path passed.
  const paths: [string, keyof typeof calls, (w: any) => Promise<void>][] = [
    [
      'creating',
      'createTask',
      async (w) => {
        if (!w.findComponent({ name: 'TaskDialog' }).exists()) {
          await button(w, '+ New').trigger('click')
          await fill(w.findComponent({ name: 'TaskDialog' }), 'Title', 'Pay rent')
        }
        await save(w.findComponent({ name: 'TaskDialog' }))
      }
    ],
    [
      'updating',
      'updateTask',
      async (w) => {
        if (!w.findComponent({ name: 'TaskDialog' }).exists()) {
          await w.findAll('.task-btn')[0].trigger('click')
        }
        await save(w.findComponent({ name: 'TaskDialog' }))
      }
    ],
    [
      'deleting',
      'deleteTask',
      async (w) => {
        await w.findAll('.task-btn')[1].trigger('click')
      }
    ],
    [
      'ticking it off',
      'toggleTaskCompletion',
      async (w) => {
        await w.find('.task-list input[type=checkbox]').trigger('change')
      }
    ]
  ]

  for (const [name, call, act] of paths) {
    it(`clears a stale failure when ${name} is retried`, async () => {
      calls[call].mockRejectedValueOnce(new Error('Network down')).mockResolvedValue(undefined)
      tasks.value = [aTask({ uid: 'a' })]
      const w = mountWithGettext(TasksView, undefined)
      await nextTick()

      await act(w)
      await nextTick()
      await nextTick()
      expect(w.find('.failure').text(), `${name}: the first failure was not shown`).toContain(
        'Network down'
      )

      await act(w)
      await nextTick()
      await nextTick()
      // Leaving the old message up after a write that worked tells the user
      // their task failed when it did not.
      expect(w.find('.failure').exists(), `${name}: the stale failure stayed up`).toBe(false)
    })
  }

  it('shows a load error from the composable, which is not the same thing', async () => {
    error.value = 'Could not reach the server'
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    // Failing to read and failing to write are separate states, in separate
    // places: one is about the list, the other about the last action.
    expect(w.find('.sidebar .error-msg').text()).toBe('Could not reach the server')
    expect(w.find('.failure').exists()).toBe(false)
  })
})

describe('loading', () => {
  it('reloads both the collections and the tasks', async () => {
    const w = mountWithGettext(TasksView, undefined)
    await w.find('.btn-reload').trigger('click')
    // Only reloading the tasks would miss a collection created elsewhere;
    // only reloading the collections would show a stale list.
    expect(calls.loadCalendars).toHaveBeenCalledTimes(1)
    expect(calls.loadTasks).toHaveBeenCalled()
  })

  it('loads the tasks again when the set of collections changes', async () => {
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    calls.loadTasks.mockClear()

    calendars.value = [...calendars.value, { href: 'x/', displayName: 'New', supportsTasks: true }]
    await nextTick()

    expect(calls.loadTasks).toHaveBeenCalledTimes(1)
    expect(w.findAll('.calendar-list li').length).toBe(3)
  })

  it('spins the reload button while either half of the work is running', async () => {
    // Two independent loads behind one button. Watching only one of them leaves
    // the other free to stop reporting itself (#176): the collections load on
    // mount and when the view is opened, the tasks load on every calendar
    // switch, and both are a reason the list is not what it will be.
    const w = mountWithGettext(TasksView, undefined)
    expect(w.find('.btn-reload').classes()).not.toContain('spinning')

    loading.value = true
    await nextTick()
    expect(w.find('.btn-reload').classes()).toContain('spinning')

    loading.value = false
    tasksLoading.value = true
    await nextTick()
    expect(w.find('.btn-reload').classes()).toContain('spinning')
  })

  it('shows a spinner only while there is nothing to look at yet', async () => {
    tasksLoading.value = true
    const w = mountWithGettext(TasksView, undefined)
    await nextTick()
    expect(w.find('[role=progressbar]').exists()).toBe(true)

    // Once there is a list, reloading must not replace it with a spinner: the
    // user loses their place for no reason.
    tasks.value = [aTask()]
    await nextTick()
    expect(w.find('[role=progressbar]').exists()).toBe(false)
    expect(textsOf(w, '.task-title')).toEqual(['Pay rent'])
  })
})
