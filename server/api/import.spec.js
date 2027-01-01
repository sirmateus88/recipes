/* global describe beforeEach afterEach it */

const {expect} = require('chai')
const request = require('supertest')
const MockAdapter = require('axios-mock-adapter')
const db = require('../db')
const app = require('../index')
const {foodAPI} = require('../spoonacular')
const {pageClient, resolver} = require('../import/readPage')
const {signToken} = require('../auth/token')
const {User, Recipe, Save, CreditUse, ImportAttempt} = require('../db/models')

process.env.JWT_SECRET = 'test-secret'

// A page that publishes its recipe for Google, as most big recipe sites do
const pageWithData = recipe => `<!doctype html><html><head><title>Soup</title>
<script type="application/ld+json">${JSON.stringify({'@context': 'https://schema.org', '@graph': [
    {'@type': 'WebPage', name: 'Soup page'},
    Object.assign({'@type': 'Recipe'}, recipe)
  ]})}</script></head><body><p>A long life story.</p></body></html>`

const tomatoSoup = {
  name: 'Tomato soup',
  image: ['https://example.com/soup.jpg'],
  recipeYield: ['4', '4 bowls'],
  totalTime: 'PT40M',
  recipeIngredient: ['1 kg tomatoes', '2 tbsp olive oil', '1 onion, chopped'],
  recipeInstructions: [
    {'@type': 'HowToSection', name: 'For the soup', itemListElement: [
      {'@type': 'HowToStep', text: 'Soften the onion in the oil.'},
      {'@type': 'HowToStep', text: 'Add the tomatoes and simmer for 30 minutes.'}
    ]},
    {'@type': 'HowToStep', text: 'Blend &amp; serve.'}
  ]
}

const spoonacularSoup = {
  title: 'Tomato soup',
  servings: 4,
  readyInMinutes: 40,
  image: 'https://img.spoonacular.com/soup.jpg',
  extendedIngredients: [{original: '1 kg tomatoes'}, {original: '1 onion'}],
  analyzedInstructions: [{name: '', steps: [{step: 'Simmer.'}, {step: 'Blend.'}]}]
}

describe('Import route', () => {
  let user, token, pages, spoonacular, spoonacularCalls

  const importLink = (url, extra) => request(app)
    .post('/api/import')
    .set('Authorization', `Bearer ${token}`)
    .send(Object.assign({url}, extra))

  const lastAttempt = () => ImportAttempt.findOne({order: [['createdAt', 'DESC']]})

  beforeEach(() => {
    process.env.SPOONACULAR_API_KEY = 'test-key'
    // every host is public unless a spec says otherwise; no real DNS
    resolver.lookup = (host, options, callback) => callback(null, [{address: '93.184.216.34', family: 4}])
    pages = new MockAdapter(pageClient)
    spoonacular = new MockAdapter(foodAPI)
    spoonacularCalls = 0
    spoonacular.onAny().reply(() => {
      spoonacularCalls++
      return [500, {}]
    })
    return db.sync({force: true})
      .then(() => User.create({email: 'cook@example.com', password: 'password1'}))
      .then(created => {
        user = created
        token = signToken(user)
      })
  })

  afterEach(() => {
    pages.restore()
    spoonacular.restore()
  })

  const useSpoonacular = reply => {
    spoonacular.reset()
    spoonacular.onGet('recipes/extract').reply(config => {
      spoonacularCalls++
      expect(config.params.apiKey).to.equal('test-key')
      return reply
    })
  }

  it('needs a login', () => {
    return request(app)
      .post('/api/import')
      .send({url: 'https://example.com/soup'})
      .expect(401)
  })

  it('refuses something that is not a link', () => {
    return importLink('soup please').expect(400)
      .then(() => importLink('ftp://example.com/soup').expect(400))
      .then(() => ImportAttempt.count())
      .then(count => expect(count).to.equal(0))
  })

  it("reads the site's own data without calling Spoonacular", () => {
    pages.onGet('https://www.example.com/soup').reply(200, pageWithData(tomatoSoup))
    return importLink('https://www.example.com/soup', {source: 'paste'})
      .expect(200)
      .then(res => {
        expect(spoonacularCalls).to.equal(0)
        expect(res.body).to.include({
          kind: 'import', title: 'Tomato soup', servings: 4, totalMinutes: 40,
          photoUrl: 'https://example.com/soup.jpg', siteName: 'example.com',
          sourceUrl: 'https://example.com/soup', saved: false
        })
        expect(res.body.ingredients).to.deep.equal([{line: '1 kg tomatoes'}, {line: '2 tbsp olive oil'}, {line: '1 onion, chopped'}])
        expect(res.body.steps).to.deep.equal([
          {text: 'Soften the onion in the oil.', section: 'For the soup'},
          {text: 'Add the tomatoes and simmer for 30 minutes.', section: 'For the soup'},
          {text: 'Blend & serve.'}
        ])
        return Promise.all([Recipe.findByPk(res.body.id), lastAttempt(), CreditUse.findAll()])
      })
      .then(([row, attempt, uses]) => {
        // the shared row never holds the ingredients or steps (S8)
        expect(row.ingredients).to.equal(null)
        expect(row.steps).to.equal(null)
        expect(row.title).to.equal('Tomato soup')
        expect(attempt).to.include({outcome: 'ok', reader: 'site_data', fallbackReason: null, site: 'example.com', userId: user.id})
        expect(uses).to.have.length(1)
        expect(uses[0]).to.include({kind: 'import', source: 'paste', recipeId: row.id})
      })
  })

  it('sends the section of each ingredient, from either reader (PRD 12 S1)', () => {
    const withHeader = Object.assign({}, tomatoSoup, {
      recipeIngredient: ['Soup:', '1 kg tomatoes', 'For the croutons:', '2 slices bread']
    })
    const expected = [{line: '1 kg tomatoes', section: 'For the soup'}, {line: '2 slices bread', section: 'For the croutons'}]
    pages.onGet('https://example.com/soup').reply(200, pageWithData(withHeader))
    pages.onGet('https://example.com/blocked').reply(403)
    useSpoonacular([200, Object.assign({}, spoonacularSoup, {
      extendedIngredients: withHeader.recipeIngredient.map(original => ({original})),
      analyzedInstructions: [{name: 'For the soup', steps: [{step: 'Simmer.'}]}]
    })])
    return importLink('https://example.com/soup').expect(200)
      .then(res => expect(res.body.ingredients).to.deep.equal(expected))
      .then(() => importLink('https://example.com/blocked').expect(200))
      .then(res => expect(res.body.ingredients).to.deep.equal(expected))
  })

  it('falls back to Spoonacular when the page has no recipe data, and records why', () => {
    pages.onGet('https://example.com/soup').reply(200, '<html><body>Just a blog post</body></html>')
    useSpoonacular([200, spoonacularSoup])
    return importLink('https://example.com/soup')
      .expect(200)
      .then(res => {
        expect(spoonacularCalls).to.equal(1)
        expect(res.body.title).to.equal('Tomato soup')
        expect(res.body.ingredients).to.deep.equal([{line: '1 kg tomatoes'}, {line: '1 onion'}])
        expect(res.body.steps).to.deep.equal([{text: 'Simmer.'}, {text: 'Blend.'}])
        return lastAttempt()
      })
      .then(attempt => expect(attempt).to.include({outcome: 'ok', reader: 'spoonacular', fallbackReason: 'none'}))
  })

  it('falls back when the site data is incomplete', () => {
    pages.onGet('https://example.com/soup').reply(200, pageWithData({name: 'Tomato soup', recipeIngredient: ['tomatoes']}))
    useSpoonacular([200, spoonacularSoup])
    return importLink('https://example.com/soup')
      .expect(200)
      .then(() => lastAttempt())
      .then(attempt => expect(attempt).to.include({reader: 'spoonacular', fallbackReason: 'incomplete'}))
  })

  it('falls back when the page refuses us, and says blocked if Spoonacular can\'t read it either', () => {
    pages.onGet('https://example.com/paywalled').reply(403, 'Subscribe')
    useSpoonacular([200, {title: 'Subscribe', extendedIngredients: [], analyzedInstructions: []}])
    return importLink('https://example.com/paywalled')
      .expect(422)
      .then(res => {
        expect(res.body.reason).to.equal('blocked')
        return lastAttempt()
      })
      .then(attempt => expect(attempt).to.include({outcome: 'failed', failureReason: 'blocked', fallbackReason: 'unreadable'}))
  })

  it('refuses a partial recipe and uses no credit', () => {
    pages.onGet('https://example.com/half').reply(200, pageWithData({name: 'Half', recipeIngredient: ['flour']}))
    useSpoonacular([200, {title: 'Half', extendedIngredients: [{original: 'flour'}], analyzedInstructions: []}])
    return importLink('https://example.com/half')
      .expect(422)
      .then(res => {
        expect(res.body.reason).to.equal('partial')
        return Promise.all([CreditUse.count(), Recipe.count()])
      })
      .then(([uses, recipes]) => {
        expect(uses).to.equal(0)
        expect(recipes).to.equal(0)
      })
  })

  it('says not_recipe for a page with no recipe at all', () => {
    pages.onGet('https://example.com/about').reply(200, '<html><body>About us</body></html>')
    useSpoonacular([200, {title: 'About us', extendedIngredients: [], analyzedInstructions: []}])
    return importLink('https://example.com/about')
      .expect(422)
      .then(res => expect(res.body).to.include({reason: 'not_recipe', site: 'example.com'}))
  })

  it('gives up on a page that times out, without calling Spoonacular', () => {
    pages.onGet('https://example.com/slow').timeout()
    return importLink('https://example.com/slow').expect(422)
      .then(res => {
        expect(res.body.reason).to.equal('timeout')
        expect(spoonacularCalls).to.equal(0)
      })
  })

  it('returns other when Spoonacular fails, never a raw error', () => {
    pages.onGet('https://example.com/soup').reply(200, '<html></html>')
    useSpoonacular([402, {message: 'daily points limit reached', apiKey: 'test-key'}])
    return importLink('https://example.com/soup').expect(422)
      .then(res => {
        expect(res.body.reason).to.equal('other')
        expect(res.text).to.not.include('test-key')
        return Promise.all([lastAttempt(), CreditUse.count()])
      })
      .then(([attempt, uses]) => {
        expect(attempt).to.include({failureReason: 'other', fallbackReason: 'none'})
        expect(uses).to.equal(0)
      })
  })

  it('refuses private and local addresses without fetching them or calling Spoonacular', () => {
    let fetched = false
    pages.onAny().reply(() => {
      fetched = true
      return [200, pageWithData(tomatoSoup)]
    })
    resolver.lookup = (host, options, callback) => callback(null, host === 'internal.example.com'
      ? [{address: '10.0.0.5', family: 4}]
      : [{address: '127.0.0.1', family: 4}])
    const links = ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://localhost:8081/health', 'https://internal.example.com/soup']
    return links.reduce((done, link) => done.then(() => importLink(link).expect(422)
      .then(res => expect(res.body.reason, link).to.equal('other'))), Promise.resolve())
      .then(() => {
        expect(fetched).to.equal(false)
        expect(spoonacularCalls).to.equal(0)
      })
  })

  it('checks every redirect for private addresses too', () => {
    pages.onGet('https://example.com/soup').reply(301, '', {location: 'http://192.168.1.1/soup'})
    pages.onGet('http://192.168.1.1/soup').reply(200, pageWithData(tomatoSoup))
    return importLink('https://example.com/soup').expect(422)
      .then(res => expect(res.body.reason).to.equal('other'))
  })

  it('follows a redirect to a public page', () => {
    pages.onGet('https://example.com/old').reply(302, '', {location: '/new'})
    pages.onGet('https://example.com/new').reply(200, pageWithData(tomatoSoup))
    return importLink('https://example.com/old').expect(200)
      .then(res => expect(res.body.title).to.equal('Tomato soup'))
  })

  it('records video and social links as unsupported without reading them', () => {
    let fetched = false
    pages.onAny().reply(() => {
      fetched = true
      return [200, '']
    })
    return importLink('https://www.tiktok.com/@cook/video/123', {source: 'share'}).expect(422)
      .then(res => {
        expect(res.body.reason).to.equal('unsupported')
        expect(fetched).to.equal(false)
        return lastAttempt()
      })
      .then(attempt => expect(attempt).to.include({failureReason: 'unsupported', source: 'share', site: 'tiktok.com'}))
  })

  it('shares one row per cleaned link, and says when the cook has saved it', () => {
    pages.onAny().reply(200, pageWithData(tomatoSoup))
    let first
    return importLink('https://example.com/soup?utm_source=newsletter#method').expect(200)
      .then(res => {
        first = res.body
        expect(first.sourceUrl).to.equal('https://example.com/soup')
        return Save.create({userId: user.id, recipeId: first.id, savedAt: new Date()})
      })
      .then(() => importLink('http://WWW.Example.com/soup', {source: 'reopen'}).expect(200))
      .then(res => {
        expect(res.body.id).to.equal(first.id)
        expect(res.body.saved).to.equal(true)
        expect(res.body.useId).to.not.equal(first.useId)
        return Promise.all([Recipe.count(), CreditUse.findAll({order: [['createdAt', 'ASC']]})])
      })
      .then(([recipes, uses]) => {
        expect(recipes).to.equal(1)
        // a re-open is charged like an import (S7)
        expect(uses.map(use => use.source)).to.deep.equal(['paste', 'reopen'])
      })
  })
})
