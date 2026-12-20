/* global describe beforeEach it */

const {expect} = require('chai')
const request = require('supertest')
const db = require('../db')
const app = require('../index')
const {signToken} = require('../auth/token')
const {User, Recipe, Save, Recent} = require('../db/models')

process.env.JWT_SECRET = 'test-secret'

describe('Recipe routes', () => {
  let owner, other, ownerToken, otherToken

  beforeEach(() => {
    return db.sync({force: true})
      .then(() => Promise.all([
        User.create({email: 'owner@example.com', password: 'password1'}),
        User.create({email: 'other@example.com', password: 'password2'})
      ]))
      .then(users => {
        [owner, other] = users
        ownerToken = signToken(owner)
        otherToken = signToken(other)
      })
  })

  const pumpkinBread = () => ({
    title: 'Pumpkin Bread',
    servings: 2,
    ingredients: [
      {line: '1 1/2 cups plain flour', amount: 1.5, unit: 'cup', name: 'plain flour', section: 'For the loaf'},
      {line: 'salt to taste', name: 'salt'}
    ],
    steps: [{text: '  Bake it, then   cool it.', section: 'For the loaf'}]
  })

  const as = (method, path, token) => request(app)[method](path).set('Authorization', `Bearer ${token}`)

  const createRecipe = (body = pumpkinBread()) => as('post', '/api/recipes', ownerToken)
    .send(body)
    .expect(201)
    .then(res => res.body)

  describe('the old routes', () => {
    it('are gone', () => {
      return as('get', '/api/recipies', ownerToken).expect(404)
        .then(() => as('post', '/api/recipies', ownerToken)
          .send({name: 'x', ingredients: ['x'], recipie: ['x']})
          .expect(404))
    })
  })

  describe('POST /api/recipes', () => {
    it('returns 401 without a token', () => {
      return request(app)
        .post('/api/recipes')
        .send(pumpkinBread())
        .expect(401)
        .then(() => Recipe.count())
        .then(count => expect(count).to.equal(0))
    })

    it('sets the owner to the caller, ignoring the body', () => {
      return createRecipe(Object.assign(pumpkinBread(), {ownerId: other.id, kind: 'import'}))
        .then(created => Recipe.findByPk(created.id))
        .then(found => {
          expect(found.ownerId).to.equal(owner.id)
          expect(found.kind).to.equal('own')
        })
    })

    it('stores every line exactly as sent, with what the phone read from it', () => {
      return createRecipe()
        .then(created => {
          expect(created.title).to.equal('Pumpkin Bread')
          expect(created.servings).to.equal(2)
          expect(created.saved).to.equal(true)
          return Recipe.findByPk(created.id)
        })
        .then(found => {
          expect(found.ingredients).to.deep.equal(pumpkinBread().ingredients)
          expect(found.steps).to.deep.equal([{text: '  Bake it, then   cool it.', section: 'For the loaf'}])
        })
    })

    it('drops empty lines and fields it does not keep', () => {
      const body = pumpkinBread()
      body.ingredients.push({line: '   '}, {line: 'eggs', amount: 'two', unit: '', colour: 'brown'})
      body.steps.unshift({text: ''})
      return createRecipe(body)
        .then(created => {
          expect(created.ingredients).to.have.length(3)
          expect(created.ingredients[2]).to.deep.equal({line: 'eggs'})
          expect(created.steps).to.have.length(1)
        })
    })

    it('defaults servings to 1', () => {
      const body = pumpkinBread()
      delete body.servings
      return createRecipe(body)
        .then(created => expect(created.servings).to.equal(1))
    })

    it('saves the new recipe for its owner', () => {
      return createRecipe()
        .then(created => Save.findOne({where: {userId: owner.id, recipeId: created.id}}))
        .then(save => expect(save).to.not.equal(null))
    })

    it('refuses a recipe with no title, ingredient or step, or with bad servings or rows', () => {
      const refused = changes => as('post', '/api/recipes', ownerToken)
        .send(Object.assign(pumpkinBread(), changes))
        .expect(400)
      return refused({title: ' '})
        .then(() => refused({ingredients: []}))
        .then(() => refused({ingredients: [{line: ' '}]}))
        .then(() => refused({steps: [{text: ''}]}))
        .then(() => refused({steps: ['bake it']}))
        .then(() => refused({steps: undefined}))
        .then(() => refused({servings: 0}))
        .then(() => refused({servings: 2.5}))
        .then(() => refused({servings: '4'}))
        .then(() => Recipe.count())
        .then(count => expect(count).to.equal(0))
    })
  })

  describe('GET /api/recipes/:id', () => {
    it("returns the owner's recipe", () => {
      return createRecipe()
        .then(created => as('get', `/api/recipes/${created.id}`, ownerToken).expect(200))
        .then(res => {
          expect(res.body.kind).to.equal('own')
          expect(res.body.saved).to.equal(true)
          expect(res.body.ingredients).to.deep.equal(pumpkinBread().ingredients)
        })
    })

    it("hides someone else's recipe", () => {
      return createRecipe()
        .then(created => as('get', `/api/recipes/${created.id}`, otherToken).expect(404))
    })

    it('returns 404 for a shared import or a malformed id', () => {
      return Recipe.create({kind: 'import', title: 'Soup', sourceUrl: 'https://example.com/soup'})
        .then(shared => as('get', `/api/recipes/${shared.id}`, ownerToken).expect(404))
        .then(() => as('get', '/api/recipes/42', ownerToken).expect(404))
    })
  })

  describe('PUT /api/recipes/:id', () => {
    const edited = () => ({
      title: 'Spiced Pumpkin Bread',
      servings: 4,
      ingredients: [{line: '2 eggs', amount: 2, name: 'eggs'}],
      steps: [{text: 'Mix.'}, {text: 'Bake.'}]
    })

    it('replaces the title, servings and both lists', () => {
      return createRecipe()
        .then(created => as('put', `/api/recipes/${created.id}`, ownerToken).send(edited()).expect(200))
        .then(res => {
          expect(res.body.title).to.equal('Spiced Pumpkin Bread')
          return Recipe.findByPk(res.body.id)
        })
        .then(found => {
          expect(found.servings).to.equal(4)
          expect(found.ingredients).to.deep.equal(edited().ingredients)
          expect(found.steps).to.deep.equal(edited().steps)
        })
    })

    it("can't edit someone else's recipe", () => {
      return createRecipe()
        .then(created => as('put', `/api/recipes/${created.id}`, otherToken)
          .send(edited())
          .expect(404)
          .then(() => Recipe.findByPk(created.id)))
        .then(found => expect(found.title).to.equal('Pumpkin Bread'))
    })

    it('refuses an edit that leaves no step', () => {
      return createRecipe()
        .then(created => as('put', `/api/recipes/${created.id}`, ownerToken)
          .send(Object.assign(edited(), {steps: []}))
          .expect(400))
    })

    it('returns 401 without a token', () => {
      return createRecipe()
        .then(created => request(app)
          .put(`/api/recipes/${created.id}`)
          .send(edited())
          .expect(401))
    })
  })

  describe('DELETE /api/recipes/:id', () => {
    let recipe

    beforeEach(() => createRecipe()
      .then(created => {
        recipe = created
      }))

    it('returns 401 without a token', () => {
      return request(app).delete(`/api/recipes/${recipe.id}`).expect(401)
    })

    it("returns 403 for someone else's recipe", () => {
      return as('delete', `/api/recipes/${recipe.id}`, otherToken)
        .expect(403)
        .then(() => Recipe.findByPk(recipe.id))
        .then(found => expect(found).to.not.equal(null))
    })

    it('returns 403 for a shared import', () => {
      return Recipe.create({kind: 'import', title: 'Soup', sourceUrl: 'https://example.com/soup'})
        .then(shared => as('delete', `/api/recipes/${shared.id}`, ownerToken).expect(403))
    })

    it('returns 404 when the recipe does not exist, or for a malformed id', () => {
      return as('delete', '/api/recipes/00000000-0000-4000-8000-000000000000', ownerToken).expect(404)
        .then(() => as('delete', '/api/recipes/42', ownerToken).expect(404))
    })

    it("deletes the owner's recipe, and its saves and recents", () => {
      return Recent.create({userId: owner.id, recipeId: recipe.id, lastOpenedAt: new Date()})
        .then(() => as('delete', `/api/recipes/${recipe.id}`, ownerToken).expect(204))
        .then(() => Promise.all([
          Recipe.findByPk(recipe.id),
          Save.count({where: {recipeId: recipe.id}}),
          Recent.count({where: {recipeId: recipe.id}})
        ]))
        .then(([found, saves, recents]) => {
          expect(found).to.equal(null)
          expect(saves).to.equal(0)
          expect(recents).to.equal(0)
        })
    })
  })
})
