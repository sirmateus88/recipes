const router = require('express').Router()
const {db} = require('../db/models')
const {requireUser} = require('../auth/token')
const {isUuid} = require('../uuid')
const {findVisibleRecipe} = require('./recipeLists')
module.exports = router

// Recording how far each cooking session gets (PRD 06 S3). Token-only.
router.use(requireUser)

const MAX_STEPS = 1000
const isCount = value => Number.isInteger(value) && value >= 1 && value <= MAX_STEPS

/**
 * POST /api/cook-sessions {id, recipeId, furthestStep, stepCount, reachedDone}.
 * The app makes the id once per session and sends it with every call; the
 * first call creates the row and later ones update it. The furthest step and
 * reaching Done never go back. Replies 204, or 404 when the recipe can't be
 * seen or the session belongs to another account.
 */
router.post('/', (req, res, next) => {
  const {id, recipeId, furthestStep, stepCount, reachedDone} = req.body || {}
  if (!isUuid(id) || !isCount(furthestStep) || !isCount(stepCount) || furthestStep > stepCount ||
    (reachedDone !== undefined && typeof reachedDone !== 'boolean')) {
    return res.status(400).json({error: 'Send id, recipeId, furthestStep, stepCount and reachedDone'})
  }
  findVisibleRecipe(recipeId, req.user)
    .then(recipe => {
      if (!recipe) return res.status(404).json({error: 'Recipe not found'})
      // one statement, so two quick updates can't undo each other. A recipe
      // edited mid-cook can change the step count, so the furthest step is
      // capped to it.
      return db.query(`
        INSERT INTO cook_sessions (id, user_id, recipe_id, started_at, updated_at, furthest_step, step_count, reached_done)
        VALUES (:id, :userId, :recipeId, now(), now(), :furthestStep, :stepCount, :reachedDone)
        ON CONFLICT (id) DO UPDATE SET
          updated_at = now(),
          step_count = EXCLUDED.step_count,
          furthest_step = LEAST(GREATEST(cook_sessions.furthest_step, EXCLUDED.furthest_step), EXCLUDED.step_count),
          reached_done = cook_sessions.reached_done OR EXCLUDED.reached_done
        WHERE cook_sessions.user_id = EXCLUDED.user_id AND cook_sessions.recipe_id = EXCLUDED.recipe_id
        RETURNING id
      `, {
        replacements: {id, userId: req.user.id, recipeId: recipe.id, furthestStep, stepCount, reachedDone: reachedDone === true},
        type: db.QueryTypes.SELECT
      })
        .then(rows => (rows.length ? res.sendStatus(204) : res.status(404).json({error: 'Session not found'})))
    })
    .catch(next)
})
