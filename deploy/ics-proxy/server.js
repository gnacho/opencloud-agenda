// ICS proxy for opencloud-calendar - fetches iCal feeds server-side so the
// browser is not blocked by CORS. Runs as its own container next to OpenCloud;
// see README.md ("Optional: iCal Subscriptions") for the Traefik wiring and
// its "Keeping it up to date" section for how a release reaches it.
//
// Zero dependencies on purpose: the container mounts this directory read-only
// and runs `node server.js`, nothing is installed.
import http from 'http'
import https from 'https'
import dns from 'dns'
import net from 'net'
import { createHash } from 'crypto'
import { pathToFileURL } from 'url'

const PORT = Number(process.env.PORT) || 3000
const PATH_PREFIX = '/ics-proxy/'
const OC_USER_URL = process.env.OC_USER_URL || 'http://opencloud:9200/ocs/v2.php/cloud/user'
const MAX_BYTES = 10 * 1024 * 1024   // refuse feeds larger than 10 MB
const MAX_REDIRECTS = 5
const TIMEOUT_MS = 10000
// How long a token verified against OpenCloud stays verified. A revoked token
// is honoured for at most this long; set AUTH_CACHE_MS=0 to ask every time.
const AUTH_CACHE_MS = process.env.AUTH_CACHE_MS !== undefined ? Number(process.env.AUTH_CACHE_MS) : 60 * 1000
const AUTH_CACHE_MAX = 1000          // entries, before the cache is simply dropped

// Errors with a message that is safe to show the client. Everything else -
// ECONNREFUSED with the resolved address, DNS details, TLS failures - is logged
// here and reported outside as "feed not reachable", so the proxy does not
// describe its surroundings to whoever picks the URL.
class UpstreamError extends Error {}

// ── SSRF guard ────────────────────────────────────────────────────────────────

// net.BlockList parses addresses into binary form before matching, so every
// spelling of the same address is caught: ::ffff:7f00:1 and ::ffff:127.0.0.1,
// 0:0:0:0:0:0:0:1 and ::1. A hand-written regex over the string misses those.
const blocked = new net.BlockList()
for (const [addr, prefix] of [
  ['0.0.0.0', 8],        // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],    // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],   // link-local + cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // documentation
  ['203.0.113.0', 24],   // documentation
  ['224.0.0.0', 3],      // multicast + reserved + broadcast
]) blocked.addSubnet(addr, prefix, 'ipv4')
for (const [addr, prefix] of [
  ['::', 128],           // unspecified
  ['::1', 128],          // loopback
  // No ::ffff:0:0/96 rule here: BlockList also matches plain IPv4 addresses
  // against the v6 rules in mapped form, so that entry would block all of
  // IPv4. Mapped addresses are handled explicitly in isPrivateAddress().
  ['64:ff9b::', 96],     // NAT64 - the embedded v4 may be private
  ['2001::', 32],        // Teredo - tunnels to an arbitrary v4 host
  ['2002::', 16],        // 6to4 - can wrap a private v4
  ['fc00::', 7],         // unique-local
  ['fe80::', 10],        // link-local
  ['fec0::', 10],        // site-local (deprecated, still routed by some stacks)
  ['ff00::', 8],         // multicast
]) blocked.addSubnet(addr, prefix, 'ipv6')

export function isPrivateAddress(ip) {
  const family = net.isIP(ip)
  if (family === 4) return blocked.check(ip, 'ipv4')
  if (family === 6) {
    if (blocked.check(ip, 'ipv6')) return true
    // An IPv4-mapped address reaches the v4 host, so it must pass the v4 rules
    // too. SocketAddress canonicalises the spelling to ::ffff:a.b.c.d first.
    //
    // Measured as an equivalent mutant in #153: deleting this arm leaves all
    // twelve blocked v4 subnets still refused in mapped form, because BlockList
    // matches plain v4 rules against mapped addresses by itself. Kept as a
    // second line of defence for the day that stops being true, which is not
    // something a test can tell apart from the line below doing the work.
    const canonical = new net.SocketAddress({ address: ip, family: 'ipv6' }).address
    const mapped = canonical.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    return mapped ? blocked.check(mapped[1], 'ipv4') : false
  }
  return true                                             // unparseable → refuse
}

// Checked at socket-connect time, not beforehand. A separate "resolve, check,
// then fetch" sequence resolves the name twice, and a DNS server with TTL 0 can
// answer a public address to the check and an internal one to the connection
// (DNS rebinding). Hooking the lookup the socket itself performs closes that gap:
// whatever address passes here is the address the socket connects to.
//
// All answers are inspected, not just the first - a host returning one public
// and one internal address must not slip through on the ordering.
//
// `lookup` and `isPrivate` are parameters only so the tests can run against a
// local server without touching real DNS; production always uses the defaults.
export function makeGuardedLookup({ lookup = dns.lookup, isPrivate = isPrivateAddress } = {}) {
  return function guardedLookup(hostname, options, callback) {
    lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return callback(new UpstreamError('hostname does not resolve'))
      if (!addrs.length) return callback(new UpstreamError('hostname does not resolve'))
      if (addrs.some(a => isPrivate(a.address))) {
        return callback(new UpstreamError('target resolves to a private address'))
      }
      if (options.all) return callback(null, addrs)
      callback(null, addrs[0].address, addrs[0].family)
    })
  }
}

// ── auth ──────────────────────────────────────────────────────────────────────

function askOpenCloud(ocUserUrl, authHeader) {
  return new Promise((resolve) => {
    const req = http.get(ocUserUrl, {
      headers: { Authorization: authHeader, 'OCS-APIRequest': 'true' }
    }, (res) => { res.resume(); resolve(res.statusCode === 200) })
    req.on('error', () => resolve(false))
    req.setTimeout(3000, () => { req.destroy(); resolve(false) })
  })
}

// One OpenCloud round trip per token per minute instead of one per feed: a
// user with eight subscriptions otherwise costs eight OCS calls on every
// reload, and a client hammering the proxy with a bad token costs one each.
// Only positive answers are cached, keyed by a hash so the map never holds a
// usable token. An OpenCloud access token lives for minutes to hours, so a
// revoked one being honoured for up to 60 s more is within its own lifetime.
function makeAuthenticator(ocUserUrl) {
  const verified = new Map()   // sha256(header) → expiry (ms), kept in LRU order

  // clear() would send a stampede of OCS re-validations to OpenCloud: purge
  // expired entries first, then drop only the least recently used one.
  function makeRoom(now) {
    // Purging the expired first changes no answer - isAuthenticated checks
    // `until > now` before trusting an entry, and the cap below holds either
    // way - so #153 measured it as a survivor and left it. The one case where
    // it saves a real revalidation is a touched entry that expired while older
    // live ones sit in front of it, and reaching that from a test needs a short
    // AUTH_CACHE_MS, which is read from the environment at import time. Making
    // it injectable would mean changing production to measure an optimisation
    // inside a cache that is already bounded.
    for (const [k, until] of verified) {
      if (until <= now) verified.delete(k)
    }
    while (verified.size >= AUTH_CACHE_MAX) {
      verified.delete(verified.keys().next().value)
    }
  }

  return async function isAuthenticated(authHeader) {
    if (!authHeader) return false
    const key = createHash('sha256').update(authHeader).digest('hex')
    const now = Date.now()
    const until = verified.get(key)
    if (until && until > now) {
      // Touch: Map iterates in insertion order, so re-inserting moves the
      // entry to the back and keeps frequently used tokens cached.
      verified.delete(key)
      verified.set(key, until)
      return true
    }
    if (!await askOpenCloud(ocUserUrl, authHeader)) return false
    if (AUTH_CACHE_MS > 0) {
      if (verified.size >= AUTH_CACHE_MAX) makeRoom(now)
      verified.delete(key)
      verified.set(key, now + AUTH_CACHE_MS)
    }
    return true
  }
}

// ── upstream fetch ────────────────────────────────────────────────────────────

// Plain http/https instead of fetch(): only the low-level request exposes the
// `lookup` option that guardedLookup needs. A literal IP in the URL never hits
// the resolver, so it is checked directly.
function requestOnce(url, { guardedLookup, isPrivate, agents }) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new UpstreamError('only http/https allowed')
  const literal = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(literal) && isPrivate(literal)) throw new UpstreamError('target resolves to a private address')

  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(url, {
      method: 'GET',
      headers: { 'User-Agent': 'opencloud-calendar-ics-proxy/2.1', 'Accept': 'text/calendar, text/plain;q=0.5' },
      lookup: guardedLookup,
      agent: agents[url.protocol],
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

// Redirects are followed by hand so every hop goes through requestOnce() and
// its guards. Automatic following would let a public URL bounce straight to
// an internal one.
async function fetchFeed(startUrl, guards) {
  let url = new URL(startUrl)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await requestOnce(url, guards)
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      // A malformed Location must go through the upstream error path (502),
      // not crash into the general handler as an internal error (500).
      let next
      try {
        next = new URL(res.headers.location, url)
      } catch {
        res.resume()
        throw new UpstreamError('upstream sent an invalid redirect location')
      }
      url = next
      res.resume()                                        // discard the redirect body
      continue
    }
    return res
  }
  throw new UpstreamError('too many redirects')
}

// Streams the body so an oversized feed is aborted instead of buffered whole.
async function readCapped(res) {
  const declared = Number(res.headers['content-length'])
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    res.destroy()
    throw new UpstreamError('calendar too large')
  }
  const chunks = []
  let total = 0
  for await (const chunk of res) {
    total += chunk.length
    if (total > MAX_BYTES) {
      res.destroy()
      throw new UpstreamError('calendar too large')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function clientMessage(err) {
  if (err instanceof UpstreamError) return err.message
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'feed did not answer in time'
  return 'feed not reachable'
}

// Feed URLs often carry their secret in the path - Google's and Outlook's
// private feeds do - and container logs are not a secret store. The log gets
// the host plus a short hash of the full URL to tell feeds apart, nothing more.
function logName(targetUrl) {
  const hash = createHash('sha256').update(targetUrl).digest('hex').slice(0, 8)
  return `${new URL(targetUrl).host} #${hash}`
}

// ── server ────────────────────────────────────────────────────────────────────

export { createProxyServer, makeAuthenticator }

function createProxyServer({ ocUserUrl = OC_USER_URL, lookup, isPrivate = isPrivateAddress } = {}) {
  // Own connection pools, not the process-global agent. A pooled keep-alive
  // socket is reused by host:port without a new lookup - correct here, since
  // every socket in these pools was opened through guardedLookup, but a shared
  // agent could hand us a socket that something else in the process opened.
  const agents = {
    'http:': new http.Agent({ keepAlive: true }),
    'https:': new https.Agent({ keepAlive: true }),
  }
  const guards = { guardedLookup: makeGuardedLookup({ lookup, isPrivate }), isPrivate, agents }
  const isAuthenticated = makeAuthenticator(ocUserUrl)

  return http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Allow': 'GET, HEAD' }); res.end('Method not allowed'); return
      }
      if (!req.url.startsWith(PATH_PREFIX)) {
        res.writeHead(404); res.end('Not found'); return
      }
      if (!await isAuthenticated(req.headers['authorization'])) {
        res.writeHead(401, { 'WWW-Authenticate': 'Bearer' })
        res.end('Unauthorized')
        return
      }

      // decodeURIComponent throws URIError on malformed input such as "%ZZ" -
      // uncaught this takes the whole process down.
      let targetUrl
      try {
        targetUrl = decodeURIComponent(req.url.slice(PATH_PREFIX.length))
      } catch {
        res.writeHead(400); res.end('Invalid URL encoding'); return
      }
      try {
        new URL(targetUrl)
      } catch {
        res.writeHead(400); res.end('Invalid URL'); return
      }

      let upstream, body
      try {
        upstream = await fetchFeed(targetUrl, guards)
        body = await readCapped(upstream)
      } catch (err) {
        const msg = clientMessage(err)
        if (msg !== err.message) console.error(`upstream ${logName(targetUrl)}: ${err.message}`)
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Upstream error: ' + msg)
        return
      }

      // The upstream Content-Type is deliberately discarded. Echoing it would let
      // any user serve HTML from your OpenCloud origin through this path.
      res.writeHead(upstream.statusCode, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': 'attachment; filename="calendar.ics"',
        'Cache-Control': 'private, max-age=3600',
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (err) {
      if (!res.headersSent) { res.writeHead(500); res.end('Internal error') }
      console.error('unhandled:', err?.message)
    }
  })
}

// Listen only when started as `node server.js`, not when the tests import it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createProxyServer()
  server.listen(PORT, () => console.log('ICS proxy listening on port ' + server.address().port))
}
