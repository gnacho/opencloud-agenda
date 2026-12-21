// Runs with `node --test deploy/ics-proxy/` - no network, no real DNS. The
// upstream "feed" is a local server; the proxy under test is pointed at it
// through an injected lookup so the real address guard can still be exercised
// against hostnames (which is where the rebinding fix lives).
import { test, describe, before, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createProxyServer, isPrivateAddress, makeGuardedLookup, makeAuthenticator } from './server.js'

const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

// Resolves every name to the local feed server - the "public internet" of this
// test suite. Pass-through for the check: the proxy still runs the real guard.
const fakeLookup = (ip) => (hostname, options, cb) => {
  if (hostname === 'nxdomain.test') return cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }))
  cb(null, [{ address: ip, family: 4 }])
}

describe('isPrivateAddress', () => {
  for (const ip of [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', '::', '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::FFFF:7f00:1', '::ffff:c0a8:1', '::ffff:10.0.0.1',
    '64:ff9b::7f00:1', '2001:0:1::1', '2002:7f00:1::1', 'fc00::1', 'fd12::1', 'fe80::1', 'fec0::1', 'ff02::1',
    'not-an-ip',
  ]) test(`blocks ${ip}`, () => assert.equal(isPrivateAddress(ip), true))

  for (const ip of [
    '8.8.8.8', '142.251.20.102', '100.128.0.1', '172.32.0.1', '192.169.0.1',
    '2a00:1450:4001:c25::8a', '2001:4860::8888', '::ffff:8.8.8.8', '::ffff:0808:0808',
  ]) test(`allows ${ip}`, () => assert.equal(isPrivateAddress(ip), false))
})

describe('guardedLookup', () => {
  const resolveTo = (addrs) => (h, o, cb) => cb(null, addrs)
  const run = (lookup, options = {}) => new Promise((resolve) =>
    makeGuardedLookup({ lookup })('host.test', options, (err, ...rest) => resolve({ err, rest })))

  test('passes a public answer through', async () => {
    const { err, rest } = await run(resolveTo([{ address: '8.8.8.8', family: 4 }]))
    assert.equal(err, null)
    assert.deepEqual(rest, ['8.8.8.8', 4])
  })
  test('returns the full list when the socket asks for all addresses', async () => {
    const addrs = [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860::8888', family: 6 }]
    const { err, rest } = await run(resolveTo(addrs), { all: true })
    assert.equal(err, null)
    assert.deepEqual(rest, [addrs])
  })
  test('rejects when any answer is private, not just the first', async () => {
    const { err } = await run(resolveTo([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]))
    assert.match(err.message, /private address/)
  })
  test('rejects an empty answer', async () => {
    const { err } = await run(resolveTo([]))
    assert.match(err.message, /does not resolve/)
  })
  test('turns resolver errors into the generic "does not resolve"', async () => {
    const { err } = await run((h, o, cb) => cb(new Error('getaddrinfo ENOTFOUND host.test')))
    assert.match(err.message, /does not resolve/)
    assert.doesNotMatch(err.message, /ENOTFOUND/)
  })
})

describe('proxy end to end', () => {
  let feed, auth, feedPort, authPort
  let strict, strictPort      // real address guard, names resolve to the local feed
  let lenient, lenientPort    // guard disabled, to exercise the fetch path itself
  let authCalls = []          // Authorization headers OpenCloud was asked about
  let feedHeaders = []        // what the feed server was asked with

  before(async () => {
    feed = http.createServer((req, res) => {
      feedHeaders.push(req.headers)
      switch (req.url) {
        case '/feed.ics':
          res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(ICS); break
        case '/redirect':
          res.writeHead(302, { Location: '/feed.ics' }); res.end(); break
        // A chain, which is the ordinary shape of a real feed URL:
        // http -> https -> cdn. Two hops, so a cap of 1 does not pass.
        case '/chain':
          res.writeHead(302, { Location: '/chain-2' }); res.end(); break
        case '/chain-2':
          res.writeHead(302, { Location: '/feed.ics' }); res.end(); break
        case '/loop':
          res.writeHead(302, { Location: '/loop' }); res.end(); break
        case '/bad-redirect':
          res.writeHead(302, { Location: 'http://' }); res.end(); break
        case '/to-private':
          res.writeHead(302, { Location: `http://127.0.0.1:${feedPort}/feed.ics` }); res.end(); break
        case '/big-declared':
          res.writeHead(200, { 'Content-Length': String(11 * 1024 * 1024) }); res.write('x'); res.end(); break
        case '/big-streamed': {
          res.writeHead(200)
          const chunk = Buffer.alloc(1024 * 1024, 'x')
          for (let i = 0; i < 11; i++) res.write(chunk)
          res.end(); break
        }
        case '/missing':
          res.writeHead(404); res.end('nope'); break
        default:
          res.writeHead(500); res.end()
      }
    })
    feedPort = await listen(feed)

    auth = http.createServer((req, res) => {
      authCalls.push(req.headers.authorization)
      const ok = /^Bearer good/.test(req.headers.authorization) && req.headers['ocs-apirequest'] === 'true'
      res.writeHead(ok ? 200 : 401); res.end()
    })
    authPort = await listen(auth)

    const ocUserUrl = `http://127.0.0.1:${authPort}/user`
    strict = createProxyServer({ ocUserUrl, lookup: fakeLookup('127.0.0.1') })
    strictPort = await listen(strict)
    lenient = createProxyServer({ ocUserUrl, lookup: fakeLookup('127.0.0.1'), isPrivate: () => false })
    lenientPort = await listen(lenient)
  })

  after(() => { for (const s of [feed, auth, strict, lenient]) s.close() })

  const via = (port, target, init = {}) => fetch(
    `http://127.0.0.1:${port}/ics-proxy/${encodeURIComponent(target)}`,
    { headers: { Authorization: 'Bearer good' }, ...init },
  )
  const feedUrl = (path) => `http://feed.test:${feedPort}${path}`

  describe('auth and request shape', () => {
    test('no token → 401 with a Bearer challenge', async () => {
      const r = await fetch(`http://127.0.0.1:${strictPort}/ics-proxy/${encodeURIComponent(feedUrl('/feed.ics'))}`)
      assert.equal(r.status, 401)
      assert.equal(r.headers.get('www-authenticate'), 'Bearer')
    })
    test('token OpenCloud rejects → 401', async () => {
      const r = await via(strictPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer bad' } })
      assert.equal(r.status, 401)
    })
    test('POST → 405', async () => {
      const r = await via(strictPort, feedUrl('/feed.ics'), { method: 'POST' })
      assert.equal(r.status, 405)
    })
    test('path outside the prefix → 404', async () => {
      const r = await fetch(`http://127.0.0.1:${strictPort}/other`, { headers: { Authorization: 'Bearer good' } })
      assert.equal(r.status, 404)
    })
    test('malformed percent-encoding → 400, process survives', async () => {
      const r = await fetch(`http://127.0.0.1:${strictPort}/ics-proxy/%ZZ`, { headers: { Authorization: 'Bearer good' } })
      assert.equal(r.status, 400)
      assert.equal((await via(strictPort, 'not a url')).status, 400)
    })
    // The one string this project sends to strangers: every feed server it
    // fetches from - Google, Outlook, whichever club publishes the calendar -
    // is told who is asking. Nothing held it before #288, so it carried the
    // project's former name through every release.
    test('introduces itself to the feed server under this project name', async () => {
      feedHeaders = []
      const r = await via(lenientPort, feedUrl('/feed.ics'))
      assert.equal(r.status, 200)
      assert.equal(feedHeaders.at(-1)['user-agent'], 'opencloud-calendar-ics-proxy/2.1')
      // Sent alongside it, and just as unheld until now: what the proxy is
      // willing to receive. A server that honours it does not answer HTML.
      assert.equal(feedHeaders.at(-1)['accept'], 'text/calendar, text/plain;q=0.5')
    })
  })

  describe('auth cache', () => {
    // A fresh server so earlier tests' tokens do not sit in its cache
    let own, ownPort
    before(async () => {
      own = createProxyServer({ ocUserUrl: `http://127.0.0.1:${authPort}/user`, lookup: fakeLookup('127.0.0.1'), isPrivate: () => false })
      ownPort = await listen(own)
    })
    after(() => own.close())

    test('asks OpenCloud once per token, not once per feed', async () => {
      authCalls = []
      for (let i = 0; i < 5; i++) {
        const r = await via(ownPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer good-cached' } })
        assert.equal(r.status, 200)
      }
      assert.deepEqual(authCalls, ['Bearer good-cached'])
    })
    test('a different token is verified on its own', async () => {
      authCalls = []
      await via(ownPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer good-other' } })
      await via(ownPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer good-cached' } })
      assert.deepEqual(authCalls, ['Bearer good-other'])
    })
    test('rejections are not cached', async () => {
      authCalls = []
      assert.equal((await via(ownPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer bad' } })).status, 401)
      assert.equal((await via(ownPort, feedUrl('/feed.ics'), { headers: { Authorization: 'Bearer bad' } })).status, 401)
      assert.deepEqual(authCalls, ['Bearer bad', 'Bearer bad'])
    })
  })

  describe('SSRF guard', () => {
    for (const target of [
      'http://127.0.0.1:1/', 'http://[::1]:1/', 'http://[::ffff:7f00:1]:1/', 'http://[64:ff9b::7f00:1]:1/',
      'http://169.254.169.254/latest/meta-data/', 'http://2130706433/', 'http://10.0.0.1/',
    ]) test(`literal ${target} is refused before connecting`, async () => {
      const r = await via(strictPort, target)
      assert.equal(r.status, 502)
      assert.match(await r.text(), /private address/)
    })

    test('a hostname is checked inside the socket lookup', async () => {
      // feed.test resolves (via the injected lookup) to 127.0.0.1 - the guard
      // must catch it there, i.e. at connect time, not through a pre-check.
      //
      // Runs after the auth-cache tests have fetched feed.test successfully
      // through another instance on purpose: with a shared global agent the
      // strict instance would get that pooled keep-alive socket back without
      // any lookup and answer 200. Each instance owns its agents for that.
      const r = await via(strictPort, feedUrl('/feed.ics'))
      assert.equal(r.status, 502)
      assert.match(await r.text(), /private address/)
    })
    test('an unresolvable hostname → 502', async () => {
      const r = await via(strictPort, `http://nxdomain.test/x.ics`)
      assert.equal(r.status, 502)
    })
    test('non-http schemes are refused', async () => {
      for (const t of ['ftp://feed.test/x.ics', 'file:///etc/passwd', 'gopher://feed.test/']) {
        const r = await via(strictPort, t)
        assert.equal(r.status, 502)
        assert.match(await r.text(), /only http\/https/)
      }
    })
    test('a redirect to a private literal is refused on the hop', async () => {
      // First hop allowed (guard off for the lenient instance's lookup path is
      // not involved: the redirect target is a literal, which requestOnce checks
      // with the real isPrivateAddress on the strict instance).
      const r = await via(strictPort, feedUrl('/to-private'))
      assert.equal(r.status, 502)
    })
  })

  describe('fetch path (guard disabled)', () => {
    test('serves the feed with hardened headers, upstream Content-Type discarded', async () => {
      const r = await via(lenientPort, feedUrl('/feed.ics'))
      assert.equal(r.status, 200)
      assert.equal(await r.text(), ICS)
      assert.equal(r.headers.get('content-type'), 'text/calendar; charset=utf-8')
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; sandbox")
      assert.match(r.headers.get('content-disposition'), /attachment/)
    })
    test('follows a redirect', async () => {
      const r = await via(lenientPort, feedUrl('/redirect'))
      assert.equal(r.status, 200)
      assert.equal(await r.text(), ICS)
    })
    test('follows a chain of several redirects', async () => {
      // Measured in #153: the cap is watched at both ends - 0 fails the single
      // hop above, and removing it would hang on /loop - but every finite value
      // in between passed, including 1. A chain is what tells 1 from 5, and a
      // cap of 1 would refuse an everyday http -> https -> cdn feed.
      const r = await via(lenientPort, feedUrl('/chain'))
      assert.equal(r.status, 200)
      assert.equal(await r.text(), ICS)
    })

    test('gives up on a redirect loop', async () => {
      const r = await via(lenientPort, feedUrl('/loop'))
      assert.equal(r.status, 502)
      assert.match(await r.text(), /too many redirects/)
    })
    test('a malformed redirect Location answers 502, not 500 (issue #7)', async () => {
      const r = await via(lenientPort, feedUrl('/bad-redirect'))
      assert.equal(r.status, 502)
      assert.match(await r.text(), /invalid redirect location/)
    })
    test('HEAD answers without a body', async () => {
      const r = await via(lenientPort, feedUrl('/feed.ics'), { method: 'HEAD' })
      assert.equal(r.status, 200)
      assert.equal(await r.text(), '')
    })
    test('passes an upstream error status through', async () => {
      const r = await via(lenientPort, feedUrl('/missing'))
      assert.equal(r.status, 404)
    })
    test('refuses a feed that declares itself too large', async () => {
      const r = await via(lenientPort, feedUrl('/big-declared'))
      assert.equal(r.status, 502)
      assert.match(await r.text(), /too large/)
    })
    test('aborts a feed that streams past the cap', async () => {
      const r = await via(lenientPort, feedUrl('/big-streamed'))
      assert.equal(r.status, 502)
      assert.match(await r.text(), /too large/)
    })
    test('a connection failure is reported without the address it failed on', async () => {
      // Port 1 is closed; Node's own message would be "connect ECONNREFUSED 127.0.0.1:1"
      const r = await via(lenientPort, 'http://127.0.0.1:1/x.ics')
      assert.equal(r.status, 502)
      const body = await r.text()
      assert.equal(body, 'Upstream error: feed not reachable')
      assert.doesNotMatch(body, /127\.0\.0\.1|ECONNREFUSED/)
    })
    test('the log line names the host, never the path of the feed', async () => {
      // Google/Outlook private feeds carry their secret in the path
      const log = mock.method(console, 'error', () => {})
      try {
        await via(lenientPort, 'http://127.0.0.1:1/calendar/ical/x/private-SECRETTOKEN/basic.ics')
        const lines = log.mock.calls.map(c => c.arguments.join(' '))
        assert.equal(lines.length, 1)
        assert.match(lines[0], /^upstream 127\.0\.0\.1:1 #[0-9a-f]{8}: .*ECONNREFUSED/)
        assert.doesNotMatch(lines[0], /SECRETTOKEN|private-|basic\.ics/)
      } finally {
        log.mock.restore()
      }
    })
  })
})

// ── issue #7: the auth cache must evict per entry, not flush wholesale ───────
describe('auth cache eviction (issue #7)', () => {
  test('evicts the least recently used entry instead of clearing the cache', async () => {
    const ocsCalls = []
    const ocs = http.createServer((req, res) => {
      ocsCalls.push(req.headers.authorization)
      res.writeHead(200); res.end()
    })
    const ocsPort = await listen(ocs)
    const authenticate = makeAuthenticator(`http://127.0.0.1:${ocsPort}/user`)

    try {
      // Fill the cache to its cap: inserting token 1000 evicts token 0.
      const tokens = Array.from({ length: 1001 }, (_, i) => `Bearer t${i}`)
      for (const t of tokens) assert.equal(await authenticate(t), true)
      assert.equal(ocsCalls.length, 1001)

      // Touch t1: it moves to the back of the LRU order without a new call.
      assert.equal(await authenticate('Bearer t1'), true)
      assert.equal(ocsCalls.length, 1001)

      // The next insert evicts the oldest entry - t2, not the touched t1.
      assert.equal(await authenticate('Bearer t1001'), true)
      assert.equal(ocsCalls.length, 1002)

      assert.equal(await authenticate('Bearer t2'), true)   // evicted: re-validates
      assert.equal(ocsCalls.length, 1003)
      assert.equal(await authenticate('Bearer t1'), true)   // touched: still cached
      assert.equal(ocsCalls.length, 1003)
    } finally {
      ocs.close()
    }
  })
})
