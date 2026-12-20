const {URL} = require('url')

// Query parameters that only track where a click came from
const TRACKING = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|_ga|ref|ref_src)$/i

// Video and social sites we don't read yet (PRD 05 A3)
const UNSUPPORTED = ['tiktok.com', 'instagram.com', 'youtube.com', 'youtu.be', 'facebook.com', 'fb.watch', 'pinterest.com', 'pin.it']

// Resolves to a URL for an http or https link, or null
const parseLink = text => {
  if (typeof text !== 'string' || text.length > 2048) return null
  let url
  try {
    url = new URL(text.trim())
  } catch (err) {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname || url.username || url.password) return null
  return url
}

const siteName = url => url.hostname.toLowerCase().replace(/^www\./, '')

// Cleaned before lookup so two cooks pasting the same page share one row:
// https, lowercase host, no www, no fragment, no tracking parameters
// (architecture doc, recipes)
const cleanLink = url => {
  const clean = new URL(url.href)
  clean.protocol = 'https:'
  clean.hostname = siteName(clean)
  clean.hash = ''
  Array.from(clean.searchParams.keys())
    .filter(key => TRACKING.test(key))
    .forEach(key => clean.searchParams.delete(key))
  return clean.href
}

const isUnsupported = url => {
  const site = siteName(url)
  return UNSUPPORTED.some(domain => site === domain || site.endsWith(`.${domain}`)) ||
    /(^|\.)pinterest\.[a-z.]+$/.test(site)
}

module.exports = {parseLink, siteName, cleanLink, isUnsupported}
