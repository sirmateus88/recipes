/* global describe beforeEach it */

const {expect} = require('chai')
const request = require('supertest')
const db = require('../db')
const app = require('../index')
const {signToken} = require('../auth/token')
const {User} = require('../db/models')

process.env.JWT_SECRET = 'test-secret'

describe('Settings routes', () => {
  let cook, token, otherToken

  const as = (method, who = token) => request(app)[method]('/api/settings').set('Authorization', `Bearer ${who}`)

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
      })
  })

  it('need a token', () => {
    return request(app).get('/api/settings').expect(401)
      .then(() => request(app).put('/api/settings').send({autoWeights: true}).expect(401))
  })

  it('start with Always convert off', () => {
    return as('get').expect(200)
      .then(res => expect(res.body).to.deep.equal({autoWeights: false}))
  })

  it('save Always convert to the account, and only that account', () => {
    return as('put').send({autoWeights: true}).expect(200)
      .then(res => expect(res.body).to.deep.equal({autoWeights: true}))
      .then(() => as('get').expect(200))
      .then(res => expect(res.body).to.deep.equal({autoWeights: true}))
      .then(() => cook.reload())
      .then(() => expect(cook.settings).to.deep.equal({autoWeights: true}))
      .then(() => as('get', otherToken).expect(200))
      .then(res => expect(res.body).to.deep.equal({autoWeights: false}))
  })

  it('keep keys already on the account', () => {
    return cook.update({settings: {units: 'metric'}})
      .then(() => as('put').send({autoWeights: true}).expect(200))
      .then(() => cook.reload())
      .then(() => expect(cook.settings).to.deep.equal({units: 'metric', autoWeights: true}))
  })

  it('refuse unknown keys and values that aren\'t true or false', () => {
    return as('put').send({autoWeights: 'yes'}).expect(400)
      .then(() => as('put').send({plan: 'subscribed'}).expect(400))
      .then(() => as('put').send({}).expect(400))
      .then(() => cook.reload())
      .then(() => expect(cook.settings).to.deep.equal({}))
  })
})
