// @vitest-environment happy-dom
//
// #129: the switcher between the calendar and the tasks had no test, and
// marking both tabs active at once left all 908 of them passing - measured.
// It is two links and a prop, so the seam is exactly that: the prop goes in,
// the link targets and the active one come out.
import { describe, it, expect } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountWithGettext, textsOf } from '../test-utils/mount'
import ViewSwitcher from '@/components/ViewSwitcher.vue'
import { APP_ID } from '@/constants'

// The host application owns the router, so the link is stubbed down to an
// anchor carrying the route name it was given.
const RouterLink = defineComponent({
  props: { to: { type: Object, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h('a', { 'data-to': String((props.to as { name?: string }).name ?? '') }, slots.default?.())
})

const mountSwitcher = (active: 'calendar' | 'tasks') =>
  mountWithGettext(ViewSwitcher, { active }, { stubs: { RouterLink } })

const targets = (w: ReturnType<typeof mountSwitcher>) =>
  w.findAll('a').map((a) => a.attributes('data-to'))

const activeLabels = (w: ReturnType<typeof mountSwitcher>) => textsOf(w, 'a.active')

describe('switching between the calendar and the tasks', () => {
  it('links to the routes this app registers', () => {
    // The names are built from APP_ID, which changed once already when the app
    // was renamed from agenda: a hard-coded prefix here would route nowhere.
    expect(targets(mountSwitcher('calendar'))).toEqual([`${APP_ID}-month`, `${APP_ID}-tasks`])
  })

  it('marks the calendar as the one being looked at', () => {
    expect(activeLabels(mountSwitcher('calendar'))).toEqual(['Calendar'])
  })

  it('marks the tasks as the one being looked at', () => {
    expect(activeLabels(mountSwitcher('tasks'))).toEqual(['Tasks'])
  })

  it('never marks both at once', () => {
    // The defect the probe found: each class is written from its own
    // comparison, so one of them being wrong shows up only here.
    for (const active of ['calendar', 'tasks'] as const) {
      expect(mountSwitcher(active).findAll('a.active')).toHaveLength(1)
    }
  })

  it('names the group for a screen reader', () => {
    expect(mountSwitcher('calendar').find('nav').attributes('aria-label')).toBe('Views')
  })
})
