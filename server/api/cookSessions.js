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

// Hands-free fields (PRD 07 P11) are optional, so an app without them still works
const MAX_GESTURES = 100000
const SENSOR_CHECKS = ['passed', 'failed', 'not_run']
const isGestures = value => value === undefined || (Number.isInteger(value) && value >= 0 && value <= MAX_GESTURES)
const isDeviceText = value => value === undefined || (typeof value === 'string' && value.length <= 100)
const handsFreeOk = body =>
  (body.handsFreeOn === undefined || typeof body.handsFreeOn === 'boolean') &&
  isGestures(body.waves) && isGestures(body.holds) && isGestures(body.quickReversals) &&
  (body.sensorCheck === undefined || SENSOR_CHECKS.includes(body.sensorCheck)) &&
  isDeviceText(body.phoneModel) && isDeviceText(body.osVersion)
const orNull = value => (value === undefined ? null : value)

/**
 * POST /api/cook-sessions {id, recipeId, furthestStep, stepCount, reachedDone},
 * plus optional handsFreeOn, waves, holds, quickReversals, sensorCheck,
 * phoneModel and osVersion (PRD 07).
 * The app makes the id once per session and sends it with every call; the
 * first call creates the row and later ones update it. The furthest step,
 * reaching Done and the gesture counts (running totals) never go back; a
 * hands-free field left out keeps its saved value. Replies 204, or 404 when the recipe can't be
 * seen or the session belongs to another account.
 */
router.post('/', (req, res, next) => {
  const {id, recipeId, furthestStep, stepCount, reachedDone} = req.body || {}
  if (!isUuid(id) || !isCount(furthestStep) || !isCount(stepCount) || furthestStep > stepCount ||
    (reachedDone !== undefined && typeof reachedDone !== 'boolean') || !handsFreeOk(req.body)) {
    return res.status(400).json({error: 'Send id, recipeId, furthestStep, stepCount and reachedDone'})
  }
  findVisibleRecipe(recipeId, req.user)
    .then(recipe => {
      if (!recipe) return res.status(404).json({error: 'Recipe not found'})
      // one statement, so two quick updates can't undo each other. A recipe
      // edited mid-cook can change the step count, so the furthest step is
      // capped to it.
      return db.query(`
        INSERT INTO cook_sessions (id, user_id, recipe_id, started_at, updated_at, furthest_step, step_count, reached_done,
          hands_free_on, waves, holds, quick_reversals, sensor_check, phone_model, os_version)
        VALUES (:id, :userId, :recipeId, now(), now(), :furthestStep, :stepCount, :reachedDone,
          :handsFreeOn, :waves, :holds, :quickReversals, :sensorCheck, :phoneModel, :osVersion)
        ON CONFLICT (id) DO UPDATE SET
          updated_at = now(),
          step_count = EXCLUDED.step_count,
          furthest_step = LEAST(GREATEST(cook_sessions.furthest_step, EXCLUDED.furthest_step), EXCLUDED.step_count),
          reached_done = cook_sessions.reached_done OR EXCLUDED.reached_done,
          hands_free_on = COALESCE(EXCLUDED.hands_free_on, cook_sessions.hands_free_on),
          waves = GREATEST(cook_sessions.waves, EXCLUDED.waves),
          holds = GREATEST(cook_sessions.holds, EXCLUDED.holds),
          quick_reversals = GREATEST(cook_sessions.quick_reversals, EXCLUDED.quick_reversals),
          sensor_check = COALESCE(EXCLUDED.sensor_check, cook_sessions.sensor_check),
          phone_model = COALESCE(EXCLUDED.phone_model, cook_sessions.phone_model),
          os_version = COALESCE(EXCLUDED.os_version, cook_sessions.os_version)
        WHERE cook_sessions.user_id = EXCLUDED.user_id AND cook_sessions.recipe_id = EXCLUDED.recipe_id
        RETURNING id
      `, {
        replacements: {
          id, userId: req.user.id, recipeId: recipe.id, furthestStep, stepCount, reachedDone: reachedDone === true,
          handsFreeOn: orNull(req.body.handsFreeOn),
          waves: req.body.waves || 0,
          holds: req.body.holds || 0,
          quickReversals: req.body.quickReversals || 0,
          sensorCheck: orNull(req.body.sensorCheck),
          phoneModel: orNull(req.body.phoneModel),
          osVersion: orNull(req.body.osVersion)
        },
        type: db.QueryTypes.SELECT
      })
        .then(rows => (rows.length ? res.sendStatus(204) : res.status(404).json({error: 'Session not found'})))
    })
    .catch(next)
})
