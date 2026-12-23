/* global describe before after it */

const {expect} = require('chai')
const db = require('./index')
const migrate = require('./migrate')
const {User, Recipe, Save, Recent, CreditUse, ImportAttempt, CookSession} = require('./models')

// Other specs build tables with db.sync, which skips check constraints. This one
// runs the real migrations, and checks the models and the tables agree.
describe('Migrations', () => {
  let user

  const ownRow = () => ({
    kind: 'own',
    ownerId: user.id,
    title: 'Lasagne',
    servings: 1,
    ingredients: [{line: 'pasta'}],
    steps: [{text: 'layer it'}]
  })

  const refused = attempt => attempt().then(
    () => { throw new Error('expected the database to refuse this') },
    err => expect(err.name).to.equal('SequelizeDatabaseError')
  )

  before(() => db.query('DROP SCHEMA public CASCADE')
    .then(() => db.query('CREATE SCHEMA public'))
    // tables as the old db.sync made them, which the first migration replaces
    .then(() => db.query('CREATE TABLE users (id serial PRIMARY KEY, email text, password text)'))
    .then(() => db.query('CREATE TABLE recipies (id serial PRIMARY KEY, "AuthorId" integer REFERENCES users (id))'))
    .then(() => migrate())
    .then(() => User.create({email: 'cook@example.com', password: 'password1'}))
    .then(created => {
      user = created
    }))

  // leave a clean slate for db.sync in the other specs
  after(() => db.query('DROP SCHEMA public CASCADE')
    .then(() => db.query('CREATE SCHEMA public')))

  it('replaces the old tables', () => {
    return db.getQueryInterface().showAllTables()
      .then(tables => {
        expect(tables).to.include.members(['users', 'recipes', 'saves', 'recents', 'credit_uses', 'import_attempts', 'cook_sessions'])
        expect(tables).to.not.include('recipies')
      })
  })

  it('is safe to run again', () => {
    return migrate().then(() => User.count())
      .then(count => expect(count).to.equal(1))
  })

  it('has every column the models use', () => {
    const models = [User, Recipe, Save, Recent, CreditUse, ImportAttempt, CookSession]
    return Promise.all(models.map(model =>
      db.getQueryInterface().describeTable(model.getTableName())
        .then(columns => {
          const fields = Object.values(model.rawAttributes).map(attribute => attribute.field)
          expect(columns, model.name).to.include.all.keys(...fields)
        })))
  })

  it('refuses an own recipe with no ingredients or no steps', () => {
    return refused(() => Recipe.create(Object.assign(ownRow(), {ingredients: []})))
      .then(() => refused(() => Recipe.create(Object.assign(ownRow(), {steps: null}))))
      .then(() => refused(() => Recipe.create(Object.assign(ownRow(), {ownerId: null}))))
  })

  it('refuses an import holding ingredients or steps, or with no link', () => {
    const importRow = {kind: 'import', title: 'Soup', sourceUrl: 'https://example.com/soup'}
    return refused(() => Recipe.create(Object.assign({}, importRow, {ingredients: [{line: 'water'}]})))
      .then(() => refused(() => Recipe.create(Object.assign({}, importRow, {steps: [{text: 'boil'}]}))))
      .then(() => refused(() => Recipe.create({kind: 'import', title: 'Soup'})))
  })

  it('allows one row per imported link', () => {
    const importRow = {kind: 'import', title: 'Stew', sourceUrl: 'https://example.com/stew'}
    return Recipe.create(importRow)
      .then(() => Recipe.create(importRow))
      .then(
        () => { throw new Error('expected a duplicate link to be refused') },
        err => expect(err.name).to.equal('SequelizeUniqueConstraintError')
      )
  })

  it('charges a use once', () => {
    const use = {userId: user.id, useId: '00000000-0000-4000-8000-000000000001', kind: 'import', month: '2026-11-01'}
    return CreditUse.create(use)
      .then(() => CreditUse.create(use))
      .then(
        () => { throw new Error('expected a second charge to be refused') },
        err => expect(err.name).to.equal('SequelizeUniqueConstraintError')
      )
  })

  it('records an import attempt only with its reader or its failure reason', () => {
    const attempt = {userId: user.id, url: 'https://example.com/soup', source: 'paste', durationMs: 900}
    return ImportAttempt.create(Object.assign({outcome: 'ok', reader: 'site_data'}, attempt))
      .then(() => refused(() => ImportAttempt.create(Object.assign({outcome: 'ok'}, attempt))))
      .then(() => refused(() => ImportAttempt.create(Object.assign({outcome: 'failed'}, attempt))))
  })

  it('refuses a cook session whose furthest step is past its step count', () => {
    const session = {id: '00000000-0000-4000-8000-0000000000a1', userId: user.id, stepCount: 4}
    return refused(() => CookSession.create(Object.assign({}, session, {furthestStep: 5})))
      .then(() => refused(() => db.query(
        "INSERT INTO cook_sessions (id, started_at, updated_at, furthest_step, step_count) VALUES ('00000000-0000-4000-8000-0000000000a2', now(), now(), 0, 0)")))
  })

  it('refuses negative gesture counts and unknown sensor checks', () => {
    const insert = (id, column, value) => db.query(
      `INSERT INTO cook_sessions (id, started_at, updated_at, furthest_step, step_count, ${column}) VALUES ('${id}', now(), now(), 1, 1, ${value})`)
    return refused(() => insert('00000000-0000-4000-8000-0000000000b1', 'waves', '-1'))
      .then(() => refused(() => insert('00000000-0000-4000-8000-0000000000b2', 'quick_reversals', '-1')))
      .then(() => refused(() => insert('00000000-0000-4000-8000-0000000000b3', 'sensor_check', "'maybe'")))
  })

  it('cascades as the architecture doc says', () => {
    return Recipe.create(ownRow())
      .then(recipe => Promise.all([
        Save.create({userId: user.id, recipeId: recipe.id, savedAt: new Date()}),
        Recent.create({userId: user.id, recipeId: recipe.id, lastOpenedAt: new Date()}),
        CreditUse.create({
          userId: user.id,
          useId: '00000000-0000-4000-8000-000000000002',
          kind: 'convert',
          recipeId: recipe.id,
          month: '2026-11-01'
        }),
        CookSession.create({
          id: '00000000-0000-4000-8000-0000000000a3',
          userId: user.id,
          recipeId: recipe.id,
          furthestStep: 2,
          stepCount: 3
        })
      ])
        .then(([, , use, session]) => recipe.destroy()
          .then(() => Promise.all([Save.count(), Recent.count(), use.reload(), session.reload()]))))
      .then(([saves, recents, use, session]) => {
        expect(saves).to.equal(0)
        expect(recents).to.equal(0)
        expect(use.recipeId).to.equal(null)
        expect(session.recipeId).to.equal(null)
      })
      .then(() => user.destroy())
      .then(() => Promise.all([CreditUse.count(), ImportAttempt.findOne(), CookSession.findOne()]))
      .then(([uses, attempt, session]) => {
        expect(uses).to.equal(0)
        // an account's import attempts and cook sessions stay, with the link to it emptied
        expect(attempt.userId).to.equal(null)
        expect(session.userId).to.equal(null)
      })
  })
})
