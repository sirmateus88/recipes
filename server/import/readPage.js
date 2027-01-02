const axios = require('axios')
const dns = require('dns')
const http = require('http')
const https = require('https')
const net = require('net')
const {URL} = require('url')

// Fetching a recipe page (PRD 05 S5): a 10-second limit, an honest user
// agent, redirects followed, and never a private or local address, so the
// import can't be used to reach anything inside Railway's network.
const PAGE_TIMEOUT_MS = 10000
const MAX_REDIRECTS = 5
const MAX_BYTES = 5 * 1024 * 1024
// We say what we are. Pretending to be a browser gets us blocked by sites that
// let an honest reader in (checked 2027-01-01, PRD 12)
const USER_AGENT = 'RecipeImporter/1.0'

// A failure with the kind the import route turns into a reason
const pageError = (kind, message) => Object.assign(new Error(message), {kind})

const v4Private = address => {
  const [a, b] = address.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
}

// Loopback, private, link-local, carrier-grade NAT, multicast and reserved
// addresses, in IPv4 and IPv6
const isPrivateAddress = address => {
  const version = net.isIP(address)
  if (version === 4) return v4Private(address)
  if (version !== 6) return true
  const lower = address.toLowerCase()
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return v4Private(mapped[1])
  return lower === '::' || lower === '::1' ||
    /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower) ||
    lower.startsWith('::ffff:') || lower.startsWith('64:ff9b:')
}

// Specs replace resolver.lookup so they never touch DNS
const resolver = {lookup: dns.lookup}

const resolveAll = hostname => new Promise((resolve, reject) =>
  resolver.lookup(hostname, {all: true}, (err, addresses) => (err ? reject(err) : resolve(addresses))))

// Resolves when every address the host has is public
const checkHost = url => {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    return isPrivateAddress(host)
      ? Promise.reject(pageError('private', 'Private address'))
      : Promise.resolve()
  }
  return resolveAll(host)
    .catch(() => {
      throw pageError('unreadable', 'Host not found')
    })
    .then(addresses => {
      if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
        throw pageError('private', 'Private address')
      }
    })
}

// The connection checks the address again as it connects, so a host can't
// pass checkHost and then resolve somewhere private
const checkedLookup = (hostname, options, callback) => {
  resolver.lookup(hostname, Object.assign({}, options, {all: true}), (err, addresses) => {
    if (err) return callback(err)
    if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
      return callback(pageError('private', 'Private address'))
    }
    if (options && options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

const pageClient = axios.create()

const getOnce = (url, timeout) => pageClient.get(url.href, {
  timeout,
  maxRedirects: 0,
  maxContentLength: MAX_BYTES,
  httpAgent: new http.Agent({lookup: checkedLookup}),
  httpsAgent: new https.Agent({lookup: checkedLookup}),
  headers: {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-GB,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate'
  },
  // keep the page as text
  transformResponse: [data => data],
  validateStatus: status => status >= 200 && status < 400
})

const BLOCKED = [401, 402, 403, 407, 429, 451]

const describeFailure = err => {
  if (err.kind) return err
  if (err.code === 'ECONNABORTED') return pageError('timeout', 'Page timed out')
  if (err.response && BLOCKED.indexOf(err.response.status) !== -1) {
    return pageError('blocked', `Page refused us (${err.response.status})`)
  }
  return pageError('unreadable', err.response ? `Page replied ${err.response.status}` : err.message)
}

// Resolves to {html, url}, or rejects with an error whose kind is timeout,
// private, blocked or unreadable
const readPage = (link, timeout = PAGE_TIMEOUT_MS) => {
  const deadline = Date.now() + timeout
  const follow = (url, hops) => {
    const left = deadline - Date.now()
    if (left <= 0) return Promise.reject(pageError('timeout', 'Page timed out'))
    return checkHost(url)
      .then(() => getOnce(url, left))
      .then(res => {
        if (res.status < 300) return {html: typeof res.data === 'string' ? res.data : '', url: url.href}
        const location = res.headers && res.headers.location
        if (!location || hops >= MAX_REDIRECTS) throw pageError('unreadable', 'Too many redirects')
        let next
        try {
          next = new URL(location, url)
        } catch (err) {
          throw pageError('unreadable', 'Bad redirect')
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') throw pageError('unreadable', 'Bad redirect')
        return follow(next, hops + 1)
      })
  }
  let timer
  const overall = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(pageError('timeout', 'Page timed out')), timeout)
  })
  return Promise.race([follow(new URL(link), 0), overall])
    .then(
      page => {
        clearTimeout(timer)
        return page
      },
      err => {
        clearTimeout(timer)
        throw describeFailure(err)
      })
}

module.exports = {readPage, isPrivateAddress, resolver, pageClient, PAGE_TIMEOUT_MS}
