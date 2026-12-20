const axios = require('axios')

// Spoonacular, called directly (PRD-001). The import falls back to it, and
// /api/parse/convert passes conversions through. Specs mock foodAPI.
const foodAPI = axios.create({
  baseURL: 'https://api.spoonacular.com/'
})

// axios `params` URL-encodes values, so recipe URLs keep their ? and & parts
const callFoodAPI = (path, params, options) =>
  foodAPI.get(path, Object.assign({
    params: Object.assign({}, params, {apiKey: process.env.SPOONACULAR_API_KEY})
  }, options))

module.exports = {foodAPI, callFoodAPI}
