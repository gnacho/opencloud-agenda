// @vitest-environment happy-dom
//
// #132: 292 lines with no test, and the reason turned out to be the harness -
// the build defines __APP_VERSION__ and vitest did not, so mounting the help
// threw a ReferenceError and nobody had tried. Measured, then fixed in
// vitest.config.ts, which is what made everything below possible.
//
// The seam is as small as a view gets: no props, one emitted event. What is
// worth holding is that the dialog is still a dialog - keyboard included -
// because `useDialogA11y` has its own tests and nothing said the help uses it.
// Removing that one call left the help unclosable by keyboard with 969 tests
// passing.
import { describe, it, expect } from 'vitest'
import { mountWithGettext } from '../test-utils/mount'
import HelpView from '@/views/HelpView.vue'
import { version } from '../../package.json'

const openHelp = () => mountWithGettext(HelpView)

/** Escape as the browser delivers it: on the document, during capture. */
function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

describe('asking to close the help', () => {
  it('closes on Escape', () => {
    // The only exit for a keyboard: the close button is reachable, but a modal
    // that cannot be dismissed with Escape traps whoever opened it by mistake.
    const help = openHelp()

    pressEscape()

    expect(help.emitted('close')).toHaveLength(1)
  })

  it('closes when the backdrop around it is clicked', () => {
    const help = openHelp()

    help.find('.help-overlay').trigger('click')

    expect(help.emitted('close')).toHaveLength(1)
  })

  it('stays open when the help itself is clicked', () => {
    // `@click.self`: the overlay is the parent of the panel, so without it
    // every click on the text dismisses what the user came to read.
    const help = openHelp()

    help.find('.help-view').trigger('click')

    expect(help.emitted('close')).toBeUndefined()
  })

  it('closes from the button, which says what it does', () => {
    const help = openHelp()
    const close = help.find('.close-btn')

    // The glyph is a multiplication sign, which is nothing to a screen reader.
    expect(close.attributes('aria-label')).toBe('Close')
    close.trigger('click')

    expect(help.emitted('close')).toHaveLength(1)
  })
})

describe('being a modal dialog rather than a panel that looks like one', () => {
  it('is announced as a dialog, by name', () => {
    const dialog = openHelp().find('.help-view')

    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBe('Help - Calendar')
  })

  it('takes the focus when it opens', () => {
    // Opened from a button in the toolbar, focus would otherwise stay out there
    // and Tab would walk the page behind the overlay.
    const help = openHelp()

    expect(help.element.contains(document.activeElement)).toBe(true)
  })

  it('gives the focus back to whatever opened it', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()

    openHelp().unmount()

    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('keeps Tab inside itself', () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    const help = openHelp()
    outside.focus()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))

    // Focus had wandered out of the dialog and is pulled back in rather than
    // left behind the overlay.
    expect(help.element.contains(document.activeElement)).toBe(true)
    outside.remove()
  })

  it('stops listening once it is closed', () => {
    const help = openHelp()
    help.unmount()

    pressEscape()

    expect(help.emitted('close')).toBeUndefined()
  })
})

describe('what the help actually says', () => {
  it('covers every part of the app it documents', () => {
    const headings = openHelp()
      .findAll('h2')
      .map((h) => h.text())

    // Asserted as a whole: a section quietly dropped by an edit is exactly the
    // kind of thing a per-heading check does not notice.
    expect(headings).toEqual([
      'Creating events',
      'Editing events',
      'Recurring events',
      'Managing calendars',
      'Views',
      'Subscriptions (external calendars)',
      'Notes'
    ])
  })

  it('shows the version that was built, not one written by hand', () => {
    // The release workflow refuses a tag that disagrees with package.json, so
    // this is the version a user can quote in a bug report.
    expect(openHelp().text()).toContain(`v${version}`)
  })

  it('is translated rather than left in English', () => {
    expect(openHelp().find('h1').text()).toBe('Help - Calendar')
    expect(mountWithGettext(HelpView, undefined, { language: 'de' }).find('h1').text()).toBe(
      'Hilfe - Kalender'
    )
  })

  it('sends the reader nowhere, and would not hand over the page if it did', () => {
    // Issue #282: the one external link used to be a credit for the site this
    // fork started from, which an installation has no business advertising to
    // its own users. The panel now links nowhere at all.
    //
    // The rel check outlives the link it was written for on purpose: a help
    // panel is where a link gets added next, and target=_blank without
    // rel=noopener lets the opened page navigate this one.
    const wrapper = openHelp()

    expect(wrapper.findAll('a')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('linux-nerds')
    expect(wrapper.text()).not.toContain('©')
    expect(
      wrapper
        .findAll('a[target="_blank"]')
        .every((a) => (a.attributes('rel') ?? '').includes('noopener'))
    ).toBe(true)
  })

  it('still says which version is running', () => {
    // What the footer is for, and the reason the line was trimmed rather than
    // deleted: the first thing anyone needs when reporting a problem.
    expect(openHelp().find('.help-footer').text()).toBe(`Calendar v${version}`)
  })
})
