const {callFoodAPI} = require('../spoonacular')
const {plainText, readInstructions} = require('./siteData')

// The fallback reader (PRD 05 S2): Spoonacular's extract endpoint, mapped to
// the same shape as the site's own data. Rejects with kind timeout or failed.
const readSpoonacular = (link, timeout) =>
  callFoodAPI('recipes/extract', {url: link}, {timeout: Math.max(timeout, 1000)})
    .then(res => {
      const data = res.data || {}
      const groups = Array.isArray(data.analyzedInstructions) ? data.analyzedInstructions : []
      let steps = groups.reduce((all, group) => all.concat((group.steps || [])
        .map(step => plainText(step.step))
        .filter(text => text !== '')
        .map(text => (plainText(group.name) ? {text, section: plainText(group.name)} : {text}))), [])
      if (!steps.length) steps = readInstructions(data.instructions)
      return {
        title: plainText(data.title),
        servings: data.servings > 0 ? Math.round(data.servings) : null,
        totalMinutes: data.readyInMinutes > 0 ? Math.round(data.readyInMinutes) : null,
        photoUrl: typeof data.image === 'string' && /^https?:\/\//i.test(data.image) ? data.image : null,
        ingredients: (Array.isArray(data.extendedIngredients) ? data.extendedIngredients : [])
          .map(ing => plainText(ing.original || ing.originalString))
          .filter(line => line !== '')
          .map(line => ({line})),
        steps
      }
    })
    .catch(err => {
      if (err.kind) throw err
      const status = err.response && err.response.status
      // log the upstream failure, but never its reply: it includes our request and key
      console.error(`Spoonacular extract error (${status || 'no response'}): ${err.message}`)
      throw Object.assign(new Error('Spoonacular failed'), {kind: err.code === 'ECONNABORTED' ? 'timeout' : 'failed'})
    })

module.exports = {readSpoonacular}
