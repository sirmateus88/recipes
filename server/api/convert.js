const router = require('express').Router()
const {CreditUse} = require('../db/models')
const {parseLimiter} = require('../rateLimit')
const {requireUser} = require('../auth/token')
const {isUuid} = require('../uuid')
const {foodAPI, callFoodAPI} = require('../spoonacular')
const {findVisibleRecipe, firstOfThisMonth} = require('./recipeLists')
module.exports = router

// Converting cups and tablespoons to grams (PRD 06 S1, S2). Replaces
// GET /api/parse/convert. Spends Spoonacular quota, so it needs a login.
router.use(parseLimiter)
router.use(requireUser)

// The whole request finishes within this; the rows are asked in parallel
const CONVERT_TIMEOUT_MS = 10000
const MAX_ROWS = 100
// our stored unit -> Spoonacular's spelling. Only these are converted (A12)
const SOURCE_UNITS = {cup: 'cups', tbsp: 'tbsp'}

const isRow = row => row && typeof row === 'object' &&
  typeof row.name === 'string' && row.name.trim() !== '' &&
  typeof row.amount === 'number' && isFinite(row.amount) && row.amount > 0 &&
  typeof row.unit === 'string'

// Resolves to grams, or null when Spoonacular has no answer in grams. Rejects
// when Spoonacular can't be reached or refuses us.
const toGrams = row => {
  const sourceUnit = SOURCE_UNITS[row.unit]
  if (!sourceUnit) return Promise.resolve(null)
  return callFoodAPI('recipes/convert', {
    ingredientName: row.name.trim(),
    sourceAmount: row.amount,
    sourceUnit,
    targetUnit: 'grams'
  }, {timeout: CONVERT_TIMEOUT_MS})
    .then(response => {
      const {targetAmount, targetUnit} = response.data || {}
      const grams = Number(targetAmount)
      return targetUnit === 'grams' && isFinite(grams) && grams > 0 ? grams : null
    })
}

// A row that fails upstream is "can't convert", the same as no answer; the
// whole request fails only when every row failed upstream
const settle = promise => promise.then(
  grams => ({grams}),
  err => {
    const status = err.response && err.response.status
    // log the upstream failure, but never its reply: it includes our request and key
    console.error(`Spoonacular convert error (${status || 'no response'}): ${err.message}`)
    return {grams: null, failed: true, status}
  })

// The first conversion in a use of an own recipe is 1 credit; an import's
// conversions are part of its import (S2). The unique (user, use) index makes
// a repeat a no-op.
const charge = (user, recipe, useId) => {
  if (recipe.kind !== 'own') return Promise.resolve(false)
  return CreditUse.create({userId: user.id, useId, kind: 'convert', recipeId: recipe.id, month: firstOfThisMonth()})
    .then(() => true, err => {
      if (err.name === 'SequelizeUniqueConstraintError') return false
      throw err
    })
}

/**
 * POST /api/convert {recipeId, rows: [{name, amount, unit}]}. Replies
 * {grams: [number or null, ...]} in the rows' order; null is "can't convert".
 * The sheet shows these before the cook decides, so asking counts nothing;
 * POST /api/convert/use counts the credit when the cook applies them.
 */
router.post('/', (req, res, next) => {
  const {recipeId, rows} = req.body || {}
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS || !rows.every(isRow)) {
    return res.status(400).json({error: 'Send recipeId and rows of {name, amount, unit}'})
  }
  findVisibleRecipe(recipeId, req.user)
    .then(recipe => {
      if (!recipe) return res.status(404).json({error: 'Recipe not found'})
      return Promise.all(rows.map(row => settle(toGrams(row))))
        .then(results => {
          const asked = rows.filter(row => SOURCE_UNITS[row.unit])
          if (asked.length && results.filter(result => result.failed).length === asked.length) {
            const status = results.find(result => result.failed).status
            return res.status(status === 402 || status === 429 ? 503 : 502).json({error: 'Could not convert ingredients'})
          }
          res.json({grams: results.map(result => result.grams)})
        })
    })
    .catch(next)
})

/**
 * POST /api/convert/use {recipeId, useId}: the cook applied at least one
 * conversion in this use of the recipe (S2). Counts 1 credit the first time
 * for an own recipe, nothing for an import or a repeat. The app sends it only
 * when a row converted, so failed conversions never count. Replies 204.
 */
router.post('/use', (req, res, next) => {
  const {recipeId, useId} = req.body || {}
  if (!isUuid(useId)) return res.status(400).json({error: 'Send recipeId and useId'})
  findVisibleRecipe(recipeId, req.user)
    .then(recipe => {
      if (!recipe) return res.status(404).json({error: 'Recipe not found'})
      return charge(req.user, recipe, useId).then(() => res.sendStatus(204))
    })
    .catch(next)
})

// exposed so specs can mock Spoonacular
router.foodAPI = foodAPI
