const router = require('express').Router()
const {db, Recipe, Save} = require('../db/models')
const {requireUser} = require('../auth/token')
const {isUuid} = require('../uuid')
module.exports = router

// Recipes the cook writes (PRD 04 S1 to S6). Every route is token-only and
// works only on the caller's own recipes; imports are read through the import.
router.use(requireUser)

const MAX_SERVINGS = 1000

const isText = value => typeof value === 'string'
const isBlank = value => !isText(value) || value.trim() === ''

// Copies only the fields we keep, leaving out the empty ones
const pick = fields => Object.keys(fields).reduce((row, key) => {
  if (fields[key] !== null && fields[key] !== undefined) row[key] = fields[key]
  return row
}, {})

const optionalText = value => (isBlank(value) ? null : value)
const optionalAmount = value => (typeof value === 'number' && isFinite(value) && value > 0 ? value : null)

// The phone splits and reads each line; the server keeps every line exactly as
// sent and only drops empty ones (S2). Resolves to null when a row is malformed.
const readRows = (rows, textKey, readRow) => {
  if (!Array.isArray(rows)) return null
  if (!rows.every(row => row && typeof row === 'object' && isText(row[textKey]))) return null
  return rows.filter(row => !isBlank(row[textKey])).map(readRow)
}

const readIngredient = row => pick({
  line: row.line,
  amount: optionalAmount(row.amount),
  unit: optionalText(row.unit),
  name: optionalText(row.name),
  section: optionalText(row.section)
})

const readStep = row => pick({text: row.text, section: optionalText(row.section)})

// Resolves to the fields to store, or null if the recipe can't be saved: it
// needs a title, an ingredient and a step (A5)
const readRecipe = body => {
  const {title, servings} = body || {}
  const ingredients = readRows(body && body.ingredients, 'line', readIngredient)
  const steps = readRows(body && body.steps, 'text', readStep)
  const goodServings = servings === undefined ||
    (Number.isInteger(servings) && servings >= 1 && servings <= MAX_SERVINGS)
  if (isBlank(title) || !goodServings || !ingredients || !ingredients.length || !steps || !steps.length) return null
  return {title, servings: servings || 1, ingredients, steps}
}

const toReply = (recipe, saved) => ({
  id: recipe.id,
  kind: recipe.kind,
  title: recipe.title,
  servings: recipe.servings,
  photoUrl: recipe.photoUrl,
  sourceUrl: recipe.sourceUrl,
  siteName: recipe.siteName,
  adaptedFromId: recipe.adaptedFromId,
  ingredients: recipe.ingredients,
  steps: recipe.steps,
  saved,
  createdAt: recipe.createdAt,
  updatedAt: recipe.updatedAt
})

const BAD_RECIPE = 'A recipe needs a title, an ingredient and a step'

router.post('/', (req, res, next) => {
  const fields = readRecipe(req.body)
  if (!fields) return res.status(400).send(BAD_RECIPE)
  // the owner is always the logged-in user, never taken from the body, and own
  // recipes start saved, in one transaction so one is never left out of Saved
  db.transaction(transaction =>
    Recipe.create(Object.assign({kind: 'own', ownerId: req.user.id}, fields), {transaction})
      .then(created => Save.create(
        {userId: req.user.id, recipeId: created.id, savedAt: new Date()},
        {transaction}
      )
        .then(() => created)))
    .then(created => res.status(201).json(toReply(created, true)))
    .catch(next)
})

// Resolves to the caller's own recipe, or null
const findOwn = (id, user) => (isUuid(id)
  ? Recipe.findOne({where: {id, kind: 'own', ownerId: user.id}})
  : Promise.resolve(null))

router.get('/:id', (req, res, next) => {
  findOwn(req.params.id, req.user)
    .then(found => {
      if (!found) return res.status(404).send('Not found')
      return Save.count({where: {userId: req.user.id, recipeId: found.id}})
        .then(saves => res.json(toReply(found, saves > 0)))
    })
    .catch(next)
})

// Edit replaces the title, servings and both lists in one update (A14)
router.put('/:id', (req, res, next) => {
  const fields = readRecipe(req.body)
  findOwn(req.params.id, req.user)
    .then(found => {
      if (!found) return res.status(404).send('Not found')
      if (!fields) return res.status(400).send(BAD_RECIPE)
      return found.update(fields)
        .then(updated => Save.count({where: {userId: req.user.id, recipeId: updated.id}})
          .then(saves => res.json(toReply(updated, saves > 0))))
    })
    .catch(next)
})

router.delete('/:id', (req, res, next) => {
  if (!isUuid(req.params.id)) return res.status(404).send('Not found')
  Recipe.findByPk(req.params.id)
    .then(found => {
      if (!found) return res.status(404).send('Not found')
      // shared imports have no owner, so nobody can delete one
      if (found.ownerId !== req.user.id) return res.status(403).send('Not your recipe')
      // the database removes its saves and recents (S6)
      return found.destroy()
        .then(() => res.sendStatus(204))
    })
    .catch(next)
})
