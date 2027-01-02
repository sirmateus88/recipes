const {readPage} = require('./readPage')
const {readSiteData} = require('./siteData')
const {readSections} = require('./sections')

// Our own reader, with no Spoonacular: fetch the page, read its schema.org
// data, then its sections. The import route tries this first, and the golden
// score (script/golden.js) runs only this. Resolves to {recipe}, null when the
// page has no Recipe data, or {pageError} when it couldn't be fetched.
const readHtml = html => {
  const recipe = readSiteData(html)
  return {recipe: recipe && readSections(recipe, html)}
}

const readSite = link => readPage(link).then(
  page => readHtml(page.html),
  pageError => ({recipe: null, pageError})
)

// No partial imports: a title, an ingredient and a step (PRD 05 S3)
const isComplete = recipe => !!(recipe && recipe.title && recipe.ingredients.length && recipe.steps.length)

module.exports = {readSite, readHtml, isComplete}
