/* global describe it */

const {expect} = require('chai')
const {parseLink, cleanLink, isUnsupported} = require('./links')
const {isPrivateAddress} = require('./readPage')
const {readSiteData, minutes} = require('./siteData')
const {readSections, sectionKey} = require('./sections')
const {describeImport, shouldLog} = require('./logImport')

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

  describe('import log', () => {
    it('is on in development and on the test server, never in production or specs', () => {
      expect(shouldLog({})).to.equal(true)
      expect(shouldLog({NODE_ENV: 'production', APP_ENV: 'test'})).to.equal(true)
      expect(shouldLog({NODE_ENV: 'production'})).to.equal(false)
      expect(shouldLog({NODE_ENV: 'production', APP_ENV: 'production'})).to.equal(false)
      expect(shouldLog({NODE_ENV: 'test'})).to.equal(false)
    })

    it('says which reader was used, why, and what was sent', () => {
      const link = 'https://example.com/soup'
      expect(describeImport(link, {reader: 'site_data'}, {title: 'Soup'}, 12, 0))
        .to.equal(`[import] parsed by our parser in 12 ms: ${link}\n[import] sent to the app: {"title":"Soup"}`)
      expect(describeImport(link, {reader: 'spoonacular', fallbackReason: 'unreadable'}, {}, 12, 0))
        .to.include('parsed by Spoonacular (our parser: unreadable)')
      expect(describeImport(link, {failureReason: 'blocked', fallbackReason: 'unreadable'}, {}, 12, 0))
        .to.include('failed: blocked (our parser: unreadable)')
    })
  })

  describe('ingredient sections', () => {
    const recipe = (lines, steps) => ({ingredients: lines.map(line => ({line})), steps: steps || [{text: 'Mix.'}]})
    const sections = (lines, html, steps) => readSections(recipe(lines, steps), html)
      .ingredients.map(row => [row.line, row.section])

    const lines = ['1 ½ cups flour', '2 eggs (beaten)', '1/2 cup icing sugar']
    const expected = [['1 ½ cups flour', 'Cake'], ['2 eggs (beaten)', 'Cake'], ['1/2 cup icing sugar', 'Frosting']]

    it('reads WP Recipe Maker groups, and a group without a name has no section', () => {
      const item = (amount, name, notes) => `<li class="wprm-recipe-ingredient"><span class="sr-only">&#x25a2; </span>
        <span class="wprm-recipe-ingredient-amount">${amount}</span>&#32;<span>${name}</span> <span>${notes || ''}</span></li>`
      const group = (name, items) => `<div class="wprm-recipe-ingredient-group">${name
        ? `<h4 class="wprm-recipe-group-name wprm-recipe-ingredient-group-name">${name}</h4>` : ''}<ul>${items}</ul></div>`
      const html = `<ul><li>Home</li><li>About</li></ul><h3>Ingredients</h3>
        ${group('Cake', item('1 1/2', 'cups flour') + item(2, 'eggs', 'beaten'))}${group('Frosting:', item('½', 'cup icing sugar'))}`
      expect(sections(lines, html)).to.deep.equal(expected)
      const unnamed = `${group('Cake', item('1 1/2', 'cups flour') + item(2, 'eggs', 'beaten'))}${group('', item('½', 'cup icing sugar'))}`
      expect(sections(lines, unnamed)[2]).to.deep.equal(['1/2 cup icing sugar', undefined])
    })

    it('reads Tasty Recipes, Mediavine, Dotdash and Food Network groups', () => {
      const list = (heading, rows) => `${heading}<ul>${rows.map(row => `<li>${row}</li>`).join('')}</ul>`
      const plain = box => `<h4>About me</h4><div class="${box}"><h3>Ingredients</h3>
        ${list('<h4>Cake</h4>', lines.slice(0, 2))}${list('<h4>Frosting</h4>', lines.slice(2))}</div>`
      const dotdash = name => `<p class="mm-recipes-structured-ingredients__list-heading">${name}</p>`
      const network = name => `<h3 class="o-Ingredients__a-SubHeadline"> ${name}: </h3>`
      const line = text => `<p class="o-Ingredients__a-Ingredient"><label><span>${text}</span></label></p>`
      const pages = [
        plain('tasty-recipes-ingredients'),
        plain('mv-create-ingredients'),
        list(dotdash('Cake'), lines.slice(0, 2)) + list(dotdash('Frosting'), lines.slice(2)),
        line('Deselect All') + network('Cake') + line(lines[0]) + line(lines[1]) + network('Frosting') + line(lines[2])
      ]
      pages.forEach(html => expect(sections(lines, html)).to.deep.equal(expected))
    })

    it("ignores groups that don't line up with the published list", () => {
      const html = '<h3 class="o-Ingredients__a-SubHeadline">Cake</h3><li>salt</li><li>pepper</li><li>oil</li>'
      expect(sections(lines, html)).to.deep.equal(lines.map(line => [line, undefined]))
    })

    it('turns header lines into sections and drops them', () => {
      expect(sections(['1 cup flour', 'For the glaze', '1 cup sugar', 'FROSTING', '2 tbsp butter', 'To finish:', 'Sprinkles']))
        .to.deep.equal([['1 cup flour', undefined], ['1 cup sugar', 'For the glaze'], ['2 tbsp butter', 'FROSTING'], ['Sprinkles', 'To finish']])
    })

    it('keeps ingredients that only look like headers', () => {
      const kept = ['1 tin tomatoes, for the sauce:', 'For the garnish, chopped parsley', 'Salt to taste']
      expect(sections(kept)).to.deep.equal(kept.map(line => [line, undefined]))
      const capitals = ['SALT', 'PEPPER', '2 EGGS']
      expect(sections(capitals)).to.deep.equal(capitals.map(line => [line, undefined]))
    })

    it("pairs names with the steps' sections and uses their wording", () => {
      expect(['For the frosting:', 'Frosting', 'To make the frosting', 'MAKE THE FROSTING'].map(sectionKey))
        .to.deep.equal(['frosting', 'frosting', 'frosting', 'frosting'])
      expect(sections(['For the frosting:', '1 cup sugar'], null, [{text: 'Beat.', section: 'Frosting'}]))
        .to.deep.equal([['1 cup sugar', 'Frosting']])
    })
  })
})
