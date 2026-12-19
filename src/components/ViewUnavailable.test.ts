// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountWithGettext } from '../test-utils/mount'
import ViewUnavailable from './ViewUnavailable.vue'

vi.mock('@/utils/reload', () => ({ reloadPage: vi.fn() }))
import { reloadPage } from '@/utils/reload'

/**
 * What a route resolves to when its component cannot be fetched at all.
 *
 * Reached only after `lazyView` has spent its one reload, so by the time anyone
 * sees this, a reload has already been tried and the page is still broken. That
 * is why it is a button rather than another automatic reload, and why it has to
 * say what happened: the user's own explanation for a view that will not open
 * is otherwise "this app is broken".
 */

afterEach(() => vi.mocked(reloadPage).mockClear())

describe('ViewUnavailable', () => {
  it('says the view could not be loaded', () => {
    expect(mountWithGettext(ViewUnavailable).text()).toContain('This view could not be loaded')
  })

  it('explains that an update is the reason, in Spanish', () => {
    const text = mountWithGettext(ViewUnavailable, undefined, { language: 'es' }).text()
    expect(text).toContain('No se ha podido cargar esta vista')
    expect(text).toContain('La aplicación se actualizó con esta pestaña abierta')
    expect(text).toContain('Recargar')
  })

  it('explains itself in German too, which this app ships', () => {
    const text = mountWithGettext(ViewUnavailable, undefined, { language: 'de' }).text()
    expect(text).toContain('Diese Ansicht konnte nicht geladen werden')
    expect(text).toContain('Neu laden')
  })

  it('is announced as an alert, being the view the user asked for', () => {
    expect(mountWithGettext(ViewUnavailable).find('[role="alert"]').exists()).toBe(true)
  })

  it('does not reload by itself', () => {
    mountWithGettext(ViewUnavailable)
    // The reload has already been spent by the time this mounts; doing it again
    // on sight is the loop the flag in `lazyView` exists to prevent.
    expect(reloadPage).not.toHaveBeenCalled()
  })

  it('reloads when the button is pressed', async () => {
    const wrapper = mountWithGettext(ViewUnavailable)
    await wrapper.find('.vu-button').trigger('click')
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })
})
