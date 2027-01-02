const {plainText, withFractions} = require('./siteData')
const {sectionKey, sectionName} = require('./sectionNames')
const {readStepSections} = require('./stepSections')

// Ingredient sections, such as Cake and Frosting (PRD 12 S1, S2). schema.org's
// ingredient list is flat, so they come from the page's recipe plugin HTML, or
// from header lines inside the list ("For the frosting:").

// Only letters and numbers, so spacing, brackets and fraction characters
// don't matter when a line on the page is compared with a published one
const compact = text => withFractions(plainText(text)).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// The elements the common recipe plugins and big sites name a group with
const GROUP_NAME = /wprm-recipe-ingredient-group-name|structured-ingredients__list-heading|o-Ingredients__a-SubHeadline/
// Tasty Recipes and Mediavine Create use a plain h4 inside their ingredient box
const PLAIN_BOX = /(?:^|\s)(?:tasty-recipes-ingredients|mv-create-ingredients)(?:\s|$)/
// WP Recipe Maker wraps each group, so one without a name ends the one before
const GROUP = /(?:^|\s)wprm-recipe-ingredient-group(?:\s|$)/

const classOf = tag => {
  const match = tag.match(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
  return match ? match[1] || match[2] || '' : ''
}

// No real page lists this many; past it we stop looking
const MAX_ROWS = 2000

// The ingredient rows on the page in order, each with the group it sits under
const pageRows = html => {
  const body = html.replace(/<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  const TAG = /<(h[2-6]|p|div|span|li)\b[^>]*>/gi
  const rows = []
  let section = ''
  let inPlainBox = false
  let match
  // what the element holds, up to its closing tag or the next one of its kind
  const inside = name => {
    const rest = body.slice(TAG.lastIndex, TAG.lastIndex + 5000)
    const end = rest.search(new RegExp(`</?${name}\\b`, 'i'))
    return end === -1 ? '' : rest.slice(0, end)
  }
  while (rows.length < MAX_ROWS && (match = TAG.exec(body)) !== null) {
    const name = match[1].toLowerCase()
    const classes = classOf(match[0])
    if (PLAIN_BOX.test(classes)) {
      inPlainBox = true
      section = ''
    } else if (GROUP.test(classes)) {
      section = ''
    } else if (GROUP_NAME.test(classes) || (inPlainBox && name === 'h4')) {
      section = sectionName(inside(name))
    } else if (name === 'li' || (name === 'p' && /ingredient/i.test(classes))) {
      rows.push({text: compact(inside(name)), section})
    }
  }
  return rows
}

// The share of lines that must be found on the page, in the same order, before
// its groups are trusted
const ENOUGH = 0.8

const sameLine = (row, line) => row !== '' && line !== '' &&
  (row === line || (line.length > 3 && row.indexOf(line) !== -1) || (row.length > 3 && line.indexOf(row) !== -1))

// Adds the page's groups to the lines, or resolves to null when the page names
// none or its list doesn't line up with the published one
const fromPage = (ingredients, html) => {
  const rows = pageRows(html)
  if (!rows.some(row => row.section)) return null
  if (ingredients.length > rows.length) return null
  const lines = ingredients.map(row => compact(row.line))
  let best = {found: 0, at: 0}
  for (let at = 0; at + lines.length <= rows.length; at++) {
    const found = lines.filter((line, index) => sameLine(rows[at + index].text, line)).length
    if (found > best.found) best = {found, at}
  }
  if (!best.found || best.found < lines.length * ENOUGH) return null
  const named = ingredients.map((row, index) => {
    const {section} = rows[best.at + index]
    return section ? Object.assign({}, row, {section}) : row
  })
  return named.some(row => row.section) ? named : null
}

const isCapitals = line => /\p{Lu}{2}/u.test(line) && !/\p{Ll}/u.test(line)

// A line with no amount that ends in a colon, is in capitals or starts "For the"
const isHeader = (line, capitalsCount) => {
  if (/^[\d\p{No}]/u.test(line)) return false
  return /:$/.test(line) || (capitalsCount && isCapitals(line)) || (/^for the\s/i.test(line) && line.indexOf(',') === -1)
}

// Header lines name the section of the lines after them and aren't ingredients
const fromHeaderLines = ingredients => {
  // a site that writes everything in capitals isn't naming sections with them
  const capitalsCount = ingredients.filter(row => isCapitals(row.line)).length * 2 < ingredients.length
  let section = ''
  const rows = ingredients.reduce((kept, row) => {
    if (isHeader(row.line, capitalsCount)) section = sectionName(row.line)
    else kept.push(section ? Object.assign({}, row, {section}) : row)
    return kept
  }, [])
  return rows.length ? rows : ingredients
}

/**
 * The recipe with a section on each ingredient that has one. A section the
 * steps also name is given the steps' wording, so the two match exactly. Steps
 * the site gives no sections get them from their own text, where it's clear.
 */
const readSections = (recipe, html) => {
  const ingredients = (html && fromPage(recipe.ingredients, html)) || fromHeaderLines(recipe.ingredients)
  const stepNames = recipe.steps.reduce((names, step) => {
    if (step.section && !names.has(sectionKey(step.section))) names.set(sectionKey(step.section), step.section)
    return names
  }, new Map())
  const named = Object.assign({}, recipe, {
    ingredients: ingredients.map(row => {
      const name = row.section && stepNames.get(sectionKey(row.section))
      return name ? Object.assign({}, row, {section: name}) : row
    })
  })
  return Object.assign(named, {steps: readStepSections(named)})
}

module.exports = {readSections, sectionKey}
