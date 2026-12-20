/* global describe it */

const {expect} = require('chai')
const {parseLink, cleanLink, isUnsupported} = require('./links')
const {isPrivateAddress} = require('./readPage')
const {readSiteData, minutes} = require('./siteData')

const page = data => `<html><head><script type="application/ld+json">
${typeof data === 'string' ? data : JSON.stringify(data)}
</script></head></html>`

describe('Import readers', () => {
  describe('links', () => {
    it('cleans a link so the same page always matches', () => {
      const clean = text => cleanLink(parseLink(text))
      expect(clean('http://WWW.BBCGoodFood.com/recipes/soup?utm_source=x&utm_medium=y&fbclid=z#method'))
        .to.equal('https://bbcgoodfood.com/recipes/soup')
      expect(clean('https://example.com/recipe?id=7&print=true')).to.equal('https://example.com/recipe?id=7&print=true')
    })

    it('only takes web links', () => {
      expect(parseLink('javascript:alert(1)')).to.equal(null) // eslint-disable-line no-script-url
      expect(parseLink('file:///etc/passwd')).to.equal(null)
      expect(parseLink('https://user:pass@example.com/')).to.equal(null)
      expect(parseLink('not a link')).to.equal(null)
    })

    it('knows the video and social sites', () => {
      const unsupported = text => isUnsupported(parseLink(text))
      expect(unsupported('https://www.instagram.com/p/abc')).to.equal(true)
      expect(unsupported('https://youtu.be/abc')).to.equal(true)
      expect(unsupported('https://m.youtube.com/watch?v=abc')).to.equal(true)
      expect(unsupported('https://www.pinterest.co.uk/pin/123')).to.equal(true)
      expect(unsupported('https://www.bbcgoodfood.com/recipes/soup')).to.equal(false)
      expect(unsupported('https://notyoutube.com/soup')).to.equal(false)
    })
  })

  describe('private addresses', () => {
    it('refuses loopback, private, link-local and mapped addresses', () => {
      ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
        '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'not an address']
        .forEach(address => expect(isPrivateAddress(address), address).to.equal(true))
    })

    it('allows public addresses', () => {
      ['93.184.216.34', '172.32.0.1', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']
        .forEach(address => expect(isPrivateAddress(address), address).to.equal(false))
    })
  })

  describe('site data', () => {
    it('finds a Recipe at the top, in a list or under @graph', () => {
      const recipe = {'@type': 'Recipe', name: 'Stew', recipeIngredient: ['beef'], recipeInstructions: 'Cook it.'}
      expect(readSiteData(page(recipe)).title).to.equal('Stew')
      expect(readSiteData(page([{'@type': 'Organization'}, recipe])).title).to.equal('Stew')
      expect(readSiteData(page({'@graph': [{'@type': 'WebSite'}, Object.assign({}, recipe, {'@type': ['Recipe', 'NewsArticle']})]})).title).to.equal('Stew')
    })

    it('returns null when a page has no Recipe data', () => {
      expect(readSiteData('<html><body>no data</body></html>')).to.equal(null)
      expect(readSiteData(page({'@type': 'Article', name: 'News'}))).to.equal(null)
      expect(readSiteData(page('{ not json'))).to.equal(null)
    })

    it('keeps step text as published, minus HTML, and splits a block of instructions', () => {
      const result = readSiteData(page({
        '@type': 'Recipe',
        name: 'Mac &amp; cheese',
        recipeIngredient: ['<b>200g</b> macaroni', '  ', '100g cheddar'],
        recipeInstructions: '<p>Boil the pasta.</p><p>Stir in the   cheese.</p>'
      }))
      expect(result.title).to.equal('Mac & cheese')
      expect(result.ingredients).to.deep.equal([{line: '200g macaroni'}, {line: '100g cheddar'}])
      expect(result.steps).to.deep.equal([{text: 'Boil the pasta.'}, {text: 'Stir in the cheese.'}])
    })

    it('reads servings, time and photo in their usual shapes', () => {
      const result = readSiteData(page({
        '@type': 'Recipe', name: 'Pie', recipeIngredient: ['flour'], recipeInstructions: ['Bake.'],
        recipeYield: 'Serves 6-8', prepTime: 'PT20M', cookTime: 'PT1H', image: {'@type': 'ImageObject', url: 'https://example.com/pie.jpg'}
      }))
      expect(result).to.include({servings: 6, totalMinutes: 80, photoUrl: 'https://example.com/pie.jpg'})
      expect(result.steps).to.deep.equal([{text: 'Bake.'}])
    })

    it('reads ISO durations', () => {
      expect(minutes('PT1H30M')).to.equal(90)
      expect(minutes('P0DT0H45M')).to.equal(45)
      expect(minutes('PT0S')).to.equal(null)
      expect(minutes('45 minutes')).to.equal(null)
    })
  })
})
