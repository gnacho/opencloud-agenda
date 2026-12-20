// Driving helpers shared by the dialog tests.
//
// Every dialog in this app has the same shape - props in, one of a handful of
// events out - so the way a test drives one is the way it drives all of them.
// Written once here rather than copied into each file, which is how copies
// drift apart.
//
// The deliberate choice: controls are found through the text of their <label>,
// the way a user finds them, never by index. Reordering a form should not fail
// a test about something else in it.
import { expect } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'

/** The control inside the <label> whose text starts with `name`. */
export function field(w: VueWrapper, name: string) {
  const label = w.findAll('label').find((l) => l.text().trim().startsWith(name))
  if (!label) {
    const have = w
      .findAll('label')
      .map((l) => l.text().trim().slice(0, 20))
      .join(' / ')
    throw new Error(`no field labelled ${name}; have: ${have}`)
  }
  const control = label.find('input, select, textarea')
  if (!control.exists()) throw new Error(`the field labelled ${name} holds no control`)
  return control
}

export async function fill(w: VueWrapper, name: string, value: string) {
  await field(w, name).setValue(value)
}

/** The button whose label is exactly `text`. */
export function button(w: VueWrapper, text: string) {
  const b = w.findAll('button').find((x) => x.text().trim() === text)
  if (!b) {
    const have = w
      .findAll('button')
      .map((x) => x.text().trim())
      .join(' / ')
    throw new Error(`no button "${text}"; have: ${have}`)
  }
  return b
}

export async function save(w: VueWrapper) {
  await button(w, 'Save').trigger('click')
}

/** Payload of the single `name` event, asserting exactly one was emitted. */
export function payload(w: VueWrapper, name: string): any {
  const calls = w.emitted(name)
  expect(calls, `expected one ${name}`).toBeTruthy()
  expect(calls!.length).toBe(1)
  return calls![0][0]
}

/**
 * Which of `declared` the component emitted, so a test can assert on what it
 * did NOT do. Native DOM events land in emitted() too, and a test about what a
 * dialog decided should not be reading those.
 */
export function firedOf(w: VueWrapper, declared: readonly string[]): string[] {
  return declared.filter((name) => (w.emitted(name)?.length ?? 0) > 0).sort()
}
