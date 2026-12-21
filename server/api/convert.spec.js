/* global describe beforeEach afterEach it */

const {expect} = require('chai')
const request = require('supertest')
const MockAdapter = require('axios-mock-adapter')
const db = require('../db')
const app = require('../index')
const convertRouter = require('./convert')
const {signToken} = require('../auth/token')
const {User, Recipe, CreditUse} = require('../db/models')

process.env.JWT_SECRET = 'test-secret'

describe('Convert route', () => {
  let mock, cook, other, token, otherToken, own, imported

  const USE = '00000000-0000-4000-8000-000000000001'
  const OTHER_USE = '00000000-0000-4000-8000-000000000002'

  const flour = {name: 'plain flour', amount: 2.5, unit: 'cup'}
  const butter = {name: 'butter', amount: 2, unit: 'tbsp'}

  const post = (body, as = token) => request(app)
    .post('/api/convert')
    .set('Authorization', `Bearer ${as}`)
    .send(body)

  // what Spoonacular says for a few ingredients
  const answer = config => {
    const {ingredientName, sourceAmount} = config.params
    if (ingredientName === 'plain flour') return [200, {sourceAmount, targetAmount: 312.5, targetUnit: 'grams'}]
    if (ingredientName === 'butter') return [200, {sourceAmount, targetAmount: 28.4, targetUnit: 'grams'}]
    // a row Spoonacular can't convert answers in another unit
    return [200, {sourceAmount, targetAmount: sourceAmount, targetUnit: 'cups'}]
  }

  beforeEach(() => {
    process.env.SPOONACULAR_API_KEY = 'test-key'
    mock = new MockAdapter(convertRouter.foodAPI)
    return db.sync({force: true})
      .then(() => Promise.all([
        User.create({email: 'cook@example.com', password: 'password1'}),
        User.create({email: 'other@example.com', password: 'password2'})
      ]))
      .then(users => {
        [cook, other] = users
        token = signToken(cook)
        otherToken = signToken(other)
        return Promise.all([
          Recipe.create({kind: 'own', ownerId: cook.id, title: 'Bread', ingredients: [{line: 'flour'}], steps: [{text: 'bake'}]}),
          Recipe.create({kind: 'import', title: 'Soup', sourceUrl: 'https://example.com/soup'})
        ])
      })
      .then(recipes => {
        [own, imported] = recipes
      })
  })

  afterEach(() => mock.restore())

  describe('login', () => {
    it('returns 401 without a token and never calls Spoonacular', () => {
      let called = false
      mock.onAny().reply(() => {
        called = true
        return [200, {}]
      })
      return request(app).post('/api/convert')
        .send({recipeId: own.id, rows: [flour]})
        .expect(401)
        .then(() => expect(called).to.equal(false))
    })
  })

  describe('the old route', () => {
    it('is gone, along with GET /api/parse', () => {
      return request(app).get('/api/parse/convert').set('Authorization', `Bearer ${token}`)
        .query({ingredientName: 'flour', sourceAmount: 1, sourceUnit: 'cups', targetUnit: 'grams'})
        .expect(404)
        .then(() => request(app).get('/api/parse').set('Authorization', `Bearer ${token}`).expect(404))
    })
  })

  describe('converting', () => {
    it('asks Spoonacular for grams and replies in the rows\' order', () => {
      const sent = []
      mock.onGet('recipes/convert').reply(config => {
        sent.push(config.params)
        return answer(config)
      })
      return post({recipeId: own.id, rows: [flour, butter]})
        .expect(200)
        .then(res => {
          expect(res.body).to.deep.equal({grams: [312.5, 28.4]})
          expect(sent).to.deep.include({ingredientName: 'plain flour', sourceAmount: 2.5, sourceUnit: 'cups', targetUnit: 'grams', apiKey: 'test-key'})
          expect(sent).to.deep.include({ingredientName: 'butter', sourceAmount: 2, sourceUnit: 'tbsp', targetUnit: 'grams', apiKey: 'test-key'})
        })
    })

    it('gives null for a row Spoonacular can\'t convert', () => {
      mock.onGet('recipes/convert').reply(answer)
      return post({recipeId: own.id, rows: [flour, {name: 'mystery powder', amount: 1, unit: 'cup'}]})
        .expect(200)
        .then(res => expect(res.body).to.deep.equal({grams: [312.5, null]}))
    })

    it('gives null for a row that fails upstream while others convert', () => {
      mock.onGet('recipes/convert', {params: {ingredientName: 'butter', sourceAmount: 2, sourceUnit: 'tbsp', targetUnit: 'grams', apiKey: 'test-key'}}).networkError()
      mock.onGet('recipes/convert').reply(answer)
      return post({recipeId: own.id, rows: [flour, butter]})
        .expect(200)
        .then(res => expect(res.body).to.deep.equal({grams: [312.5, null]}))
    })

    it('never asks about units other than cups and tablespoons', () => {
      let called = false
      mock.onAny().reply(() => {
        called = true
        return [200, {}]
      })
      return post({recipeId: own.id, rows: [{name: 'salt', amount: 1, unit: 'tsp'}]})
        .expect(200)
        .then(res => {
          expect(res.body).to.deep.equal({grams: [null]})
          expect(called).to.equal(false)
        })
    })

    it('returns 503 when the quota is used up, without our key or the upstream reply', () => {
      mock.onGet('recipes/convert').reply(402, {message: 'daily points limit reached'})
      return post({recipeId: own.id, rows: [flour]})
        .expect(503)
        .then(res => {
          expect(res.body).to.deep.equal({error: 'Could not convert ingredients'})
          expect(res.text).to.not.include('test-key')
          expect(res.text).to.not.include('daily points')
        })
    })

    it('returns 502 when Spoonacular can\'t be reached', () => {
      mock.onGet('recipes/convert').networkError()
      return post({recipeId: own.id, rows: [flour, butter]}).expect(502)
    })

    it('refuses malformed requests', () => {
      return post({recipeId: own.id, rows: []}).expect(400)
        .then(() => post({recipeId: own.id, rows: 'flour'}).expect(400))
        .then(() => post({recipeId: own.id, rows: [{name: 'flour', amount: '2', unit: 'cup'}]}).expect(400))
        .then(() => post({recipeId: own.id, rows: [{name: ' ', amount: 2, unit: 'cup'}]}).expect(400))
    })
  })

  describe('credits', () => {
    const use = (body, as = token) => request(app)
      .post('/api/convert/use')
      .set('Authorization', `Bearer ${as}`)
      .send(body)

    beforeEach(() => mock.onGet('recipes/convert').reply(answer))

    it('asking for grams counts nothing: the sheet shows them before the cook decides', () => {
      return post({recipeId: own.id, rows: [flour]}).expect(200)
        .then(() => CreditUse.count())
        .then(count => expect(count).to.equal(0))
    })

    it('applying them counts 1 for an own recipe, once per use', () => {
      return use({recipeId: own.id, useId: USE}).expect(204)
        .then(() => use({recipeId: own.id, useId: USE}).expect(204))
        .then(() => CreditUse.findAll())
        .then(uses => {
          expect(uses).to.have.length(1)
          expect(uses[0]).to.include({userId: cook.id, useId: USE, kind: 'convert', recipeId: own.id})
        })
        .then(() => use({recipeId: own.id, useId: OTHER_USE}).expect(204))
        .then(() => CreditUse.count())
        .then(count => expect(count).to.equal(2))
    })

    it('never counts for an import', () => {
      return use({recipeId: imported.id, useId: USE}).expect(204)
        .then(() => CreditUse.count())
        .then(count => expect(count).to.equal(0))
    })

    it('needs a token, a use id and a recipe the cook can see', () => {
      return request(app).post('/api/convert/use').send({recipeId: own.id, useId: USE}).expect(401)
        .then(() => use({recipeId: own.id, useId: 'not-a-uuid'}).expect(400))
        .then(() => use({recipeId: own.id, useId: USE}, otherToken).expect(404))
        .then(() => CreditUse.count())
        .then(count => expect(count).to.equal(0))
    })
  })

  describe('another account', () => {
    it('can\'t convert for someone else\'s own recipe, and nothing is asked', () => {
      let called = false
      mock.onAny().reply(() => {
        called = true
        return [200, {}]
      })
      return post({recipeId: own.id, rows: [flour]}, otherToken)
        .expect(404)
        .then(() => expect(called).to.equal(false))
    })
  })
})
