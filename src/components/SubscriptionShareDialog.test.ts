// @vitest-environment happy-dom
//
// Issue #97: SubscriptionShareDialog.vue had no test - measured, not assumed.
//
// The two URL schemes in here are not a preference. The source says, from
// practice, that Android subscription apps (ICSx⁵, DAVx⁵) only accept webcal://
// while Thunderbird only accepts https://, and warns that the switch must not
// be removed. A comment stops nobody; these tests do.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'

// qr-creator draws into a real 2D context, which happy-dom does not provide.
// The stub captures what it was asked to encode, which is the only part of it
// this component decides.
const qr = vi.hoisted(() => ({ renders: [] as { text: string; opts: any; target: unknown }[] }))
vi.mock('qr-creator', () => ({
  default: {
    render: (opts: any, target: unknown) => qr.renders.push({ text: opts.text, opts, target })
  }
}))

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }))
vi.mock('@/utils/clipboard', () => ({
  copyText: (text: string) => clipboard.writeText(text)
}))

import { mountWithGettext } from '../test-utils/mount'
import SubscriptionShareDialog from '@/components/SubscriptionShareDialog.vue'
import { button } from '../test-utils/forms'
import type { IcsSubscription } from '@/composables/useSubscriptions'

const FEED = 'https://example.org/calendars/team.ics'

function aSubscription(over: Partial<IcsSubscription> = {}): IcsSubscription {
  return { id: 's-1', url: FEED, name: 'Team', color: '#e67e22', enabled: true, ...over }
}

function dialog(subscription: IcsSubscription = aSubscription()) {
  return mountWithGettext(SubscriptionShareDialog, { subscription })
}

const url = (w: ReturnType<typeof dialog>) =>
  (w.find('.url-label input').element as HTMLInputElement).value

beforeEach(() => {
  qr.renders.length = 0
  clipboard.writeText.mockReset().mockResolvedValue(true)
})

describe('the two schemes, both of which are needed', () => {
  it('offers webcal first, because scanning is what the code is for', () => {
    const w = dialog()
    // Android subscription apps only accept webcal: handed an https QR they
    // treat it as a web link and the browser shows raw iCalendar text.
    expect(url(w)).toBe('webcal://example.org/calendars/team.ics')
    expect(w.find('.scheme-switch button.active').text()).toBe('webcal://')
  })

  it('still offers https, which is the only one Thunderbird takes', async () => {
    const w = dialog()
    await button(w, 'https://').trigger('click')

    expect(url(w)).toBe(FEED)
    expect(w.findAll('.scheme-switch button')[1].classes()).toContain('active')
  })

  it('keeps both switchable, rather than deciding for the user', async () => {
    const w = dialog()
    await button(w, 'https://').trigger('click')
    await button(w, 'webcal://').trigger('click')
    expect(url(w)).toBe('webcal://example.org/calendars/team.ics')
  })
})

describe('what the QR actually encodes', () => {
  it('encodes the address on screen, not the stored one', () => {
    const w = dialog()
    expect(qr.renders.at(-1)!.text).toBe(url(w))
  })

  it('re-encodes when the scheme is switched', async () => {
    const w = dialog()
    await button(w, 'https://').trigger('click')
    await nextTick()

    expect(qr.renders.map((r) => r.text)).toEqual(['webcal://example.org/calendars/team.ics', FEED])
  })

  it('draws into the canvas itself, so switching does not stack codes', async () => {
    const w = dialog()
    await button(w, 'https://').trigger('click')
    await nextTick()

    // Handed a plain wrapper, qr-creator appends a fresh canvas each time and
    // the old code stays underneath.
    const canvas = w.find('canvas').element
    expect(qr.renders.every((r) => r.target === canvas)).toBe(true)
  })

  it('leaves the quiet zone the spec asks for', () => {
    dialog()
    // qr-creator defaults `quiet` to 0; the spec wants 4 modules, and without
    // them scanning is unreliable. The white tile around the canvas is worth
    // about two.
    expect(qr.renders[0].opts.quiet).toBe(4)
    expect(qr.renders[0].opts.ecLevel).toBe('M')
  })

  it('comes out big enough for a phone camera to resolve', () => {
    // The one parameter that decides whether the code is readable at all, and
    // the only one of the three that was not asserted (#180). A ~110-character
    // feed URL is a version-7 code: 45 modules, 53 across with the quiet zone,
    // so 240 px is 4.5 px per module against the ~3 px a camera needs. Halved,
    // it is 2.2 px and the code stops scanning - with every test still passing.
    dialog()
    expect(qr.renders[0].opts.size).toBe(240)
  })
})

describe('the address it hands out', () => {
  it('fixes a Google feed stored before the app knew to canonicalise it', () => {
    // www.google.com answers 302 with no body. The app never noticed because
    // its proxy follows redirects, but a phone app may not, and then the
    // calendar is added and stays empty.
    const w = dialog(aSubscription({ url: 'https://www.google.com/calendar/ical/abc/basic.ics' }))
    expect(url(w)).toBe('webcal://calendar.google.com/calendar/ical/abc/basic.ics')
  })

  it('is readonly, because editing it here would fix nothing', () => {
    const w = dialog()
    expect(w.find('.url-label input').attributes('readonly')).toBeDefined()
  })
})

describe('copying', () => {
  it('copies the address currently shown, in either scheme', async () => {
    const w = dialog()
    // The default. Copying `subscription.url` instead would hand out https
    // here, which is the one Android will not take - and the two strings are
    // identical in the https view, so only this direction catches it.
    await button(w, 'Copy URL').trigger('click')
    expect(clipboard.writeText).toHaveBeenLastCalledWith('webcal://example.org/calendars/team.ics')

    await button(w, 'https://').trigger('click')
    await button(w, 'Copy URL').trigger('click')
    expect(clipboard.writeText).toHaveBeenLastCalledWith(FEED)
  })

  it('copies the canonical address, not the one that was stored', async () => {
    const w = dialog(aSubscription({ url: 'https://www.google.com/calendar/ical/abc/basic.ics' }))
    await button(w, 'https://').trigger('click')
    await button(w, 'Copy URL').trigger('click')

    expect(clipboard.writeText).toHaveBeenLastCalledWith(
      'https://calendar.google.com/calendar/ical/abc/basic.ics'
    )
  })

  it('confirms it, so the user knows the empty-looking click worked', async () => {
    const w = dialog()
    await button(w, 'Copy URL').trigger('click')
    await nextTick()
    expect(button(w, 'Copied').exists()).toBe(true)
  })

  it('stops claiming "Copied" once the other scheme is shown', async () => {
    const w = dialog()
    await button(w, 'Copy URL').trigger('click')
    await nextTick()
    await button(w, 'https://').trigger('click')
    await nextTick()

    // Otherwise the button vouches for an address that is no longer on screen.
    expect(button(w, 'Copy URL').exists()).toBe(true)
  })

  it('falls back to selecting the text when the clipboard refuses', async () => {
    clipboard.writeText.mockResolvedValue(false)
    const w = dialog()
    const input = w.find('.url-label input').element as HTMLInputElement
    const select = vi.spyOn(input, 'select')

    await button(w, 'Copy URL').trigger('click')
    await nextTick()

    // Insecure context, denied permission, or a document that lost focus: the
    // user still has to be able to get the address out of here.
    expect(w.find('.hint.warn').text()).toContain('select the address')
    expect(select).toHaveBeenCalled()
  })

  it('leaves the text alone when copying worked', async () => {
    // The other direction of the fallback above, which nothing watched (#180).
    // A successful copy that also highlights the whole field leaves the user
    // looking at a selection, which is exactly what "copying is unavailable"
    // looks like, with no way to tell the two apart.
    const w = dialog()
    const input = w.find('.url-label input').element as HTMLInputElement
    const select = vi.spyOn(input, 'select')

    await button(w, 'Copy URL').trigger('click')
    await nextTick()

    expect(w.find('.hint.warn').exists()).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })

  it('selects the whole address when the field is focused', async () => {
    const w = dialog()
    const input = w.find('.url-label input')
    const select = vi.spyOn(input.element as HTMLInputElement, 'select')
    await input.trigger('focus')
    expect(select).toHaveBeenCalled()
  })
})

describe('closing', () => {
  it('closes on the button and on the backdrop, but not on the dialog itself', async () => {
    const w = dialog()
    await w.find('.dialog').trigger('click')
    expect(w.emitted('close')).toBeFalsy()

    await w.find('.dialog-overlay').trigger('click')
    expect(w.emitted('close')!.length).toBe(1)

    await button(w, 'Close').trigger('click')
    expect(w.emitted('close')!.length).toBe(2)
  })

  it('closes on Escape, which is the one thing markup cannot express', async () => {
    // `useDialogA11y` has its own tests; this is the wiring, and the wiring is
    // what was unwatched (#180): handing the composable a callback that does
    // nothing left every test in this file passing, with the dialog unclosable
    // by keyboard.
    const w = dialog()
    await nextTick()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()

    expect(w.emitted('close')!.length).toBe(1)
  })
})
