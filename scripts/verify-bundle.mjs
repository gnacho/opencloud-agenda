#!/usr/bin/env node
// Checks on the built output, run in CI after `pnpm build`.
//
// This exists because of a bug the unit tests could not have caught. The update
// check reads `manifest.json` to find out what the server is serving, and the
// default URL was written as `new URL('../manifest.json', import.meta.url)`.
// That is a pattern Vite resolves at build time as an asset import, so the
// shipped bundle contained `new URL('data:application/json;base64,...')` with a
// frozen copy of src/manifest.json inside it - the source file, not the one the
// build emits. Every check read identical bytes, the signature never changed,
// and the banner could never appear. It was deployed in that state and measured
// in production: the chunk reported version 2.12.0 while the server served
// 2.15.0.
//
// No test in src/ could see it, because the bug is created by the bundler and
// the tests do not run the bundler. Hence a check that reads dist/.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const DIST = 'dist'
const failures = []

if (!existsSync(DIST)) {
  console.error(`${DIST}/ does not exist - run \`pnpm build\` first.`)
  process.exit(1)
}

const chunks = readdirSync(join(DIST, 'js'))
  .filter((f) => f.endsWith('.mjs'))
  .map((f) => ({ name: f, code: readFileSync(join(DIST, 'js', f), 'utf8') }))

if (chunks.length === 0) failures.push('no chunks in dist/js, which cannot be right')

// 1. Nothing may carry an inlined JSON asset. This is the shape the bug took,
//    and it is never what is wanted here: JSON that matters to this app is
//    either imported as a module (translations) or fetched at runtime (the
//    manifest), and neither produces a data URI.
for (const { name, code } of chunks) {
  if (code.includes('data:application/json')) {
    failures.push(
      `${name} contains an inlined JSON data URI. If that is the manifest, the ` +
        `update check is reading a build-time copy instead of the server.`
    )
  }
}

// 2. The update check must still ask for the manifest by path. Catches the
//    inverse mistake of the fix being refactored away, where the data URI is
//    gone because the request is gone.
const updateChunks = chunks.filter((c) => c.code.includes('no-store'))
if (updateChunks.length === 0) {
  failures.push('no chunk requests anything with `no-store`: the update check has gone missing')
} else if (!updateChunks.some((c) => c.code.includes('manifest.json'))) {
  failures.push(
    'the chunk doing the no-store request never mentions manifest.json, so it is ' +
      'no longer asking the server what it is serving'
  )
}

// 3. The manifest the build emits must carry the two fields the signature is
//    built from. Without the entrypoint, a rebuild of the same version is
//    indistinguishable from no deploy at all.
const manifest = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8'))
for (const field of ['version', 'entrypoint']) {
  if (!manifest[field]) failures.push(`dist/manifest.json has no \`${field}\``)
}

// 4. The version has to come from package.json, which is what the release
//    workflow checks the tag against. The SDK overwrites whatever
//    src/manifest.json says, so a number written there is not merely unused:
//    it is a number that looks authoritative and is not. The app shipped a
//    dead `2.12.0` in that field for seven releases (#90), the same number
//    the data URI above once froze into the bundle.
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
if (manifest.version !== pkg.version) {
  failures.push(
    `dist/manifest.json says version ${manifest.version}, package.json says ${pkg.version}`
  )
}

const srcManifest = JSON.parse(readFileSync(join('src', 'manifest.json'), 'utf8'))
for (const field of ['version', 'name']) {
  if (field in srcManifest) {
    failures.push(
      `src/manifest.json declares \`${field}\`, which the build overwrites from package.json`
    )
  }
}

if (failures.length > 0) {
  console.error('Bundle checks failed:')
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}

console.log(`Bundle checks passed (${chunks.length} chunks, manifest ${manifest.version}).`)
