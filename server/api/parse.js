const router = require('express').Router()
const {parseLimiter} = require('../rateLimit')
const {requireUser} = require('../auth/token')
const {foodAPI, callFoodAPI} = require('../spoonacular')

// log the upstream failure, but never send it on: it includes our request and key
const sendFoodAPIError = (res, err, message) => {
  const status = err.response && err.response.status
  console.error(`Spoonacular error (${status || 'no response'}): ${err.message}`)
  res.status(status === 402 || status === 429 ? 503 : 502).json({error: message})
}

router.use(parseLimiter)
// every route here spends Spoonacular quota, so all of them need a login (PRD-001 R18)
router.use(requireUser)

// Importing a recipe moved to POST /api/import (PRD 05 S1)

router.get('/convert', (req, res, next) => {
  const {ingredientName, sourceAmount, sourceUnit, targetUnit} = req.query
  console.log('request query: ', req.query)

  callFoodAPI('recipes/convert', {ingredientName, sourceAmount, sourceUnit, targetUnit})
  .then(response => response.data)
  .then(data => {
    res.status(200).send(data)
  })
  .catch(err => sendFoodAPIError(res, err, 'Could not convert ingredient'))

})


module.exports = router
// exposed so specs can mock Spoonacular
router.foodAPI = foodAPI
