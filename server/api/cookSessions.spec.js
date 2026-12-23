/* global describe beforeEach it */

const {expect} = require('chai')
const request = require('supertest')
const db = require('../db')
const app = require('../index')
const {signToken} = require('../auth/token')
const {User, Recipe, CookSession} = require('../db/models')

process.env.JWT_SECRET = 'test-secret'

describe('Cook session route', () => {
  let cook, token, otherToken, own, othersRecipe, imported

  const SESSION = '00000000-0000-4000-8000-0000000000a1'

  const post = (body, as = token) => request(app)
    .post('/api/cook-sessions')
    .set('Authorization', `Bearer ${as}`)
    .send(body)

  const session = fields => Object.assign({id: SESSION, recipeId: own.id, furthestStep: 1, stepCount: 5, reachedDone: false}, fields)

  beforeEach(() => {
    return db.sync({force: true})
      .then(() => Promise.all([
        User.create({email: 'cook@example.com', password: 'password1'}),
        User.create({email: 'other@example.com', password: 'password2'})
      ]))
      .then(([first, second]) => {
        cook = first
        token = signToken(first)
        otherToken = signToken(second)
        const ownRecipe = ownerId => ({kind: 'own', ownerId, title: 'Bread', ingredients: [{line: 'flour'}], steps: [{text: 'bake'}]})
        return Promise.all([
          Recipe.create(ownRecipe(first.id)),
          Recipe.create(ownRecipe(second.id)),
          Recipe.create({kind: 'import', title: 'Soup', sourceUrl: 'https://example.com/soup'})
        ])
      })
      .then(recipes => {
        [own, othersRecipe, imported] = recipes
      })
  })

  it('returns 401 without a token', () => {
    return request(app).post('/api/cook-sessions').send({}).expect(401)
  })

  it('records a session, then updates the same row', () => {
    return post(session()).expect(204)
      .then(() => post(session({furthestStep: 3})).expect(204))
      .then(() => CookSession.findAll())
      .then(rows => {
        expect(rows).to.have.length(1)
        expect(rows[0]).to.include({id: SESSION, userId: cook.id, recipeId: own.id, furthestStep: 3, stepCount: 5, reachedDone: false})
        expect(rows[0].startedAt).to.be.an.instanceof(Date)
      })
  })

  it('never moves the furthest step back or forgets Done', () => {
    return post(session({furthestStep: 5, reachedDone: true})).expect(204)
      .then(() => post(session({furthestStep: 2, reachedDone: false})).expect(204))
      .then(() => CookSession.findByPk(SESSION))
      .then(row => expect(row).to.include({furthestStep: 5, reachedDone: true}))
  })

  it('records sessions of imports', () => {
    return post(session({recipeId: imported.id})).expect(204)
      .then(() => CookSession.count())
      .then(count => expect(count).to.equal(1))
  })

  it('refuses a furthest step past the step count, and other malformed requests', () => {
    return post(session({furthestStep: 6})).expect(400)
      .then(() => post(session({id: 'not-a-uuid'})).expect(400))
      .then(() => post(session({stepCount: 0, furthestStep: 0})).expect(400))
      .then(() => post(session({reachedDone: 'yes'})).expect(400))
      .then(() => CookSession.count())
      .then(count => expect(count).to.equal(0))
  })

  describe('hands-free fields (PRD 07)', () => {
    const handsFree = {handsFreeOn: true, waves: 4, holds: 1, quickReversals: 1, sensorCheck: 'passed', phoneModel: 'Pixel 9', osVersion: 'Android 16'}

    it('records them, keeps the counts from going back and keeps fields left out', () => {
      return post(session(handsFree)).expect(204)
        .then(() => post(session({waves: 9, holds: 0, quickReversals: 2})).expect(204))
        .then(() => CookSession.findByPk(SESSION))
        .then(row => expect(row).to.include({
          handsFreeOn: true, waves: 9, holds: 1, quickReversals: 2, sensorCheck: 'passed', phoneModel: 'Pixel 9', osVersion: 'Android 16'
        }))
    })

    it('records a session with Hands-free off', () => {
      return post(session({handsFreeOn: false, waves: 0, holds: 0, quickReversals: 0, sensorCheck: 'failed'})).expect(204)
        .then(() => CookSession.findByPk(SESSION))
        .then(row => expect(row).to.include({handsFreeOn: false, waves: 0, holds: 0, quickReversals: 0, sensorCheck: 'failed'}))
    })

    it('still takes a request without them', () => {
      return post(session()).expect(204)
        .then(() => CookSession.findByPk(SESSION))
        .then(row => expect(row).to.include({handsFreeOn: null, waves: 0, holds: 0, quickReversals: 0, sensorCheck: null, phoneModel: null}))
    })

    it('refuses malformed values', () => {
      return post(session({waves: -1})).expect(400)
        .then(() => post(session({holds: 1.5})).expect(400))
        .then(() => post(session({handsFreeOn: 'yes'})).expect(400))
        .then(() => post(session({sensorCheck: 'maybe'})).expect(400))
        .then(() => post(session({phoneModel: 'x'.repeat(101)})).expect(400))
        .then(() => CookSession.count())
        .then(count => expect(count).to.equal(0))
    })

    it('won\'t let another account change them', () => {
      return post(session(Object.assign({recipeId: imported.id}, handsFree))).expect(204)
        .then(() => post(session({recipeId: imported.id, waves: 50, sensorCheck: 'failed'}), otherToken).expect(404))
        .then(() => CookSession.findByPk(SESSION))
        .then(row => expect(row).to.include({waves: 4, sensorCheck: 'passed'}))
    })
  })

  it('won\'t record a session for another account\'s recipe', () => {
    return post(session({recipeId: othersRecipe.id})).expect(404)
      .then(() => CookSession.count())
      .then(count => expect(count).to.equal(0))
  })

  it('won\'t let another account update a session', () => {
    return post(session({recipeId: imported.id, furthestStep: 2})).expect(204)
      .then(() => post(session({recipeId: imported.id, furthestStep: 5, reachedDone: true}), otherToken).expect(404))
      .then(() => CookSession.findByPk(SESSION))
      .then(row => expect(row).to.include({userId: cook.id, furthestStep: 2, reachedDone: false}))
  })
})
