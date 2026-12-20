// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountWithGettext } from '../test-utils/mount'
import UpdateBanner from './UpdateBanner.vue'
import { startUpdateChecks, resetUpdateChecks } from '@/composables/useUpdateAvailable'

vi.mock('@/utils/reload', () => ({ reloadPage: vi.fn() }))
import { reloadPage } from '@/utils/reload'

/**
 * The banner a deploy puts on screen.
 *
 * Driven through `startUpdateChecks` and a fake manifest rather than by poking
 * the module's ref, because the wiring between the two is the part that broke
 * silently before: a banner that renders perfectly off a flag nothing ever sets
 * is a green test for a feature that never appears.
 */

const MANIFEST = 'https://host.test/assets/apps/calendar/manifest.json'

/** Answers with one signature, then with another, so the second check differs. */
function deployingManifest() {
  let body = { version: '2.14.3', entrypoint: 'js/remoteEntry-AAAAAAAA.mjs' }
  const fetchImpl = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as unknown as Response)
  )
  return {
    fetchImpl,
    deploy: () => {
      body = { version: '2.15.0', entrypoint: 'js/remoteEntry-BBBBBBBB.mjs' }
    }
  }
}

afterEach(() => {
  resetUpdateChecks()
  vi.useRealTimers()
  vi.mocked(reloadPage).mockClear()
})

describe('UpdateBanner', () => {
  it('shows nothing while the tab is running what the server serves', () => {
    expect(mountWithGettext(UpdateBanner).find('.ub-banner').exists()).toBe(false)
  })

  it('appears once a deploy has been noticed', async () => {
    vi.useFakeTimers()
    const { fetchImpl, deploy } = deployingManifest()
    const wrapper = mountWithGettext(UpdateBanner)

    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl, intervalMs: 50 })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('.ub-banner').exists()).toBe(false)

    deploy()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()
    expect(wrapper.find('.ub-banner').exists()).toBe(true)
  })

  it('tells the user in Spanish what happened and what to do', async () => {
    vi.useFakeTimers()
    const { fetchImpl, deploy } = deployingManifest()
    const wrapper = mountWithGettext(UpdateBanner, undefined, { language: 'es' })

    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl, intervalMs: 50 })
    await vi.advanceTimersByTimeAsync(0)
    deploy()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('Se ha desplegado una versión nueva de Calendario.')
    expect(text).toContain('Actualizar')
  })

  it('says it in German too, which this app ships', async () => {
    vi.useFakeTimers()
    const { fetchImpl, deploy } = deployingManifest()
    const wrapper = mountWithGettext(UpdateBanner, undefined, { language: 'de' })

    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl, intervalMs: 50 })
    await vi.advanceTimersByTimeAsync(0)
    deploy()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('Eine neue Version von Kalender wurde bereitgestellt.')
    expect(text).toContain('Aktualisieren')
  })

  it('is announced rather than only drawn', async () => {
    vi.useFakeTimers()
    const { fetchImpl, deploy } = deployingManifest()
    const wrapper = mountWithGettext(UpdateBanner)

    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl, intervalMs: 50 })
    await vi.advanceTimersByTimeAsync(0)
    deploy()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    // `role="status"` and not `alert`: it is worth hearing, but it is not an
    // emergency and should not cut across whatever is being read out.
    expect(wrapper.find('.ub-banner').attributes('role')).toBe('status')
  })

  it('reloads only when the user presses the button', async () => {
    vi.useFakeTimers()
    const { fetchImpl, deploy } = deployingManifest()
    const wrapper = mountWithGettext(UpdateBanner)

    startUpdateChecks({ manifestUrl: MANIFEST, fetchImpl, intervalMs: 50 })
    await vi.advanceTimersByTimeAsync(0)
    deploy()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    // Noticing a deploy must not reload on its own: reloading this extension
    // reloads the whole of OpenCloud, and an event somebody was in the
    // middle of editing would go with it.
    expect(reloadPage).not.toHaveBeenCalled()

    await wrapper.find('.ub-banner .ub-button').trigger('click')
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })
})
