/* global describe it */

const {expect} = require('chai')
const {parseLink, cleanLink, isUnsupported} = require('./links')
const MockAdapter = require('axios-mock-adapter')
const {isPrivateAddress, readPage, pageClient, resolver} = require('./readPage')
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

  describe('fetching a page', () => {
    it('says what we are instead of pretending to be a browser', () => {
      const pages = new MockAdapter(pageClient)
      const {lookup} = resolver
      resolver.lookup = (host, options, callback) => callback(null, [{address: '93.184.216.34', family: 4}])
      let agent
      pages.onGet('https://example.com/soup').reply(config => {
        agent = config.headers['User-Agent']
        return [200, 'soup']
      })
      const restore = () => {
        pages.restore()
        resolver.lookup = lookup
      }
      return readPage('https://example.com/soup').then(restore, err => {
        restore()
        throw err
      }).then(() => expect(agent).to.match(/^RecipeImporter\//))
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
      expect(result).to.include({servings: 8, totalMinutes: 80, photoUrl: 'https://example.com/pie.jpg'})
      expect(result.steps).to.deep.equal([{text: 'Bake.'}])
    })

    it('writes decimal cups and spoons as fractions, and leaves other amounts alone', () => {
      const lines = {
        '0.25 cup onion': '¼ cup onion', '1.5 cups milk': '1 ½ cups milk', '0.33333334326744 cup oil': '⅓ cup oil',
        '0.67 Tbsp honey': '⅔ Tbsp honey', '.5 tsp salt': '½ tsp salt', '2.0 cups flour': '2 cups flour',
        '0.5 to 0.75 cup water': '½ to ¾ cup water', '1-1.5 teaspoons salt': '1-1 ½ teaspoons salt'
      }
      const kept = ['0.45 cup rice', '14.5 ounce can tomatoes', '0.5 g yeast', '1.5 pounds beef', '1/2 cup sugar', '2 cups flour', '0.5 cupcake']
      const recipeIngredient = Object.keys(lines).concat(kept)
      expect(readSiteData(page({'@type': 'Recipe', name: 'Pie', recipeIngredient})).ingredients.map(row => row.line))
        .to.deep.equal(Object.keys(lines).map(line => lines[line]).concat(kept))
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

    it('lines up decimals in the data with fractions or decimals on the page', () => {
      const read = ['¼ cup sugar', '2 eggs']
      ;['¼', '0.25'].forEach(amount => {
        const html = `<div class="tasty-recipes-ingredients"><h4>Cake</h4><ul><li>${amount} cup sugar</li></ul><h4>Glaze</h4><ul><li>2 eggs</li></ul></div>`
        expect(sections(read, html)).to.deep.equal([['¼ cup sugar', 'Cake'], ['2 eggs', 'Glaze']])
      })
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

    describe('steps that name their section in their text', () => {
      const roast = {
        ingredients: [
          {line: 'One 14-pound turkey', section: 'The Bird'}, {line: '4 bay leaves', section: 'The Bird'},
          {line: '7 cups chicken stock', section: 'The Gravy'}, {line: '2 tbsp flour', section: 'The Gravy'},
          {line: '1 pound sausage', section: 'The Stuffing'}
        ]
      }
      const read = (texts, ingredients = roast.ingredients) =>
        readSections({ingredients, steps: texts.map(text => ({text}))}).steps.map(step => step.section)

      it('reads labels, by the name or by an ingredient only one section has', () => {
        expect(read(['For the turkey: Roast it.', 'For the gravy: Simmer.', 'Make the stuffing: Fry.']))
          .to.deep.equal(['The Bird', 'The Gravy', 'The Stuffing'])
      })

      it('carries on, or follows what the first sentence names', () => {
        expect(read(['For the turkey: Roast it.', 'Return to the oven.', 'For the gravy: Simmer.', 'Is the turkey done? Rest it before the stuffing.']))
          .to.deep.equal(['The Bird', 'The Bird', 'The Gravy', 'The Bird'])
      })

      it('gives no section when it is unclear', () => {
        // names two sections; uses another section's ingredient; no label before it
        expect(read(['Heat the oven.', 'For the gravy: Simmer.', 'Pour the gravy over the turkey.']))
          .to.deep.equal([undefined, 'The Gravy', undefined])
        expect(read(['For the gravy: Simmer.', 'Fry the sausage.'])).to.deep.equal(['The Gravy', undefined])
      })

      const cake = [
        {line: '2 cups cake flour', section: 'Cake'}, {line: '1 tsp baking powder', section: 'Cake'}, {line: '1 cup ice-cold water', section: 'Cake'},
        {line: '12 ounces (3 sticks) butter, cut into small pieces', section: 'Frosting'}, {line: 'Sprinkles', section: 'For Décor'}
      ]

      it('puts assembling and decorating in the section for it, and stays there', () => {
        const steps = ['Make the cake: Bake.', 'Make the frosting: Beat.', 'Assemble the cake: Stack.', 'This cake keeps well.']
        expect(read(steps, cake)).to.deep.equal(['Cake', 'Frosting', 'For Décor', 'For Décor'])
        expect(read(steps, cake.slice(0, 3))[2]).to.equal(undefined)
        // another section's ingredient, or its label, still counts
        expect(read(steps.slice(0, 3).concat('Beat the butter.', 'For the frosting: Beat.'), cake).slice(3))
          .to.deep.equal([undefined, 'Frosting'])
      })

      it('compares ingredients only, not how they are measured or cut', () => {
        expect(read(['Make the cake: Sift.', 'Stir in a small bowl.', 'Make the frosting: Beat over simmering water.', 'Line a baking sheet.'], cake))
          .to.deep.equal(['Cake', 'Cake', 'Frosting', 'Frosting'])
      })

      it('treats ingredients without a section as an unnamed one', () => {
        const cookies = [{line: '2 cups flour'}, {line: '1 cup butter'}, {line: 'Sprinkles', section: 'For Decorating'}]
        expect(read(['Whisk the flour.', 'Bake.', 'Decorate the cookies.', 'Enjoy.'], cookies))
          .to.deep.equal([undefined, undefined, 'For Decorating', 'For Decorating'])
      })

      it('leaves ordinary steps, notes and recipes without sections alone', () => {
        expect(read(['Roast the turkey.', 'Note: keep it warm.'])).to.deep.equal([undefined, undefined])
        expect(read(['For the gravy: Simmer.'], [{line: '7 cups chicken stock'}])).to.deep.equal([undefined])
      })
    })

    it("pairs names with the steps' sections and uses their wording", () => {
      expect(['For the frosting:', 'Frosting', 'To make the frosting', 'MAKE THE FROSTING'].map(sectionKey))
        .to.deep.equal(['frosting', 'frosting', 'frosting', 'frosting'])
      expect(sections(['For the frosting:', '1 cup sugar'], null, [{text: 'Beat.', section: 'Frosting'}]))
        .to.deep.equal([['1 cup sugar', 'Frosting']])
    })
  })
})
