import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach } from 'vitest'
import { type Component } from 'vue'
import { createGettext } from 'vue3-gettext'

import translations from '../../l10n/translations.json'

/**
 * Mounting a component of this app needs the one thing the host application
 * normally provides: the gettext instance behind every `$gettext`.
 *
 * The dialogs are plain HTML (`<input>`, `<button>`, `<select>`), so there is
 * no `oc-*` design system to stub — unlike the contacts app, which registers a
 * handful of `oc-*` stubs here.
 */

// Every wrapper is attached to the document and removed again after the test.
//
// Attaching is not optional here: happy-dom only computes styles for elements
// that are in the document, so `isVisible()` on a detached tree reports true
// for an element `v-show` has set to `display: none`.
enableAutoUnmount(afterEach)

/**
 * Mounts a component with the host's globals in place.
 *
 * The language defaults to English, where `$gettext` returns the msgid, so an
 * assertion reads as the string in the source.
 */
export function mountWithGettext<P extends Record<string, unknown>>(
  component: Component,
  props?: P,
  // `stubs` is for the components the host router provides rather than this
  // app: a RouterLink has no router to resolve against in a unit test, and
  // stubbing it is what lets the link's target be asserted at all.
  options: { language?: string; stubs?: Record<string, Component> } = {}
): VueWrapper {
  const gettext = createGettext({
    availableLanguages: { en: 'English', de: 'Deutsch', es: 'Español' },
    defaultLanguage: options.language ?? 'en',
    translations,
    // A missing translation is reported by the parity test, not by noise in
    // every unrelated component run.
    silent: true
  })

  const host = document.createElement('div')
  document.body.appendChild(host)

  return mount(component, {
    props,
    attachTo: host,
    global: {
      plugins: [gettext],
      stubs: options.stubs ?? {}
    }
  }) as VueWrapper
}

/** The text of every match, trimmed and with runs of whitespace collapsed, as
 *  a template spreads one sentence over several lines. */
export function textsOf(wrapper: VueWrapper, selector: string): string[] {
  return wrapper.findAll(selector).map((el) => el.text().replace(/\s+/g, ' ').trim())
}
