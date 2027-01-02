// Reads the schema.org Recipe data a page publishes for Google (PRD 05 S2).
// Resolves to the own-recipe shape, or null when the page has no Recipe data.

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', deg: '°', frac12: '½',
  frac14: '¼', frac34: '¾', frac13: '⅓', frac23: '⅔', times: '×', eacute: 'é', egrave: 'è',
  ecirc: 'ê', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', ntilde: 'ñ', iacute: 'í'
}

const decodeEntities = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, code) => {
  if (code[0] === '#') {
    const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return value > 0 && value <= 0x10FFFF ? String.fromCodePoint(value) : whole
  }
  const named = NAMED[code.toLowerCase()]
  return named === undefined ? whole : named
})

// Sites put HTML and entities inside their data; we keep only the words
const plainText = value => (typeof value === 'string'
  ? decodeEntities(value.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/[\s\u00a0]+/g, ' ')
    .trim()
  : '')

const SCRIPT = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi

const parseBlock = text => {
  const body = text.trim()
    .replace(/^<!--/, '')
    .replace(/-->$/, '')
    .replace(/^\/\/<!\[CDATA\[/, '')
    .replace(/\/\/\]\]>$/, '')
  try {
    return JSON.parse(body)
  } catch (err) {
    // some sites leave raw line breaks inside strings
    try {
      return JSON.parse(body.replace(/[\r\n\t]+/g, ' '))
    } catch (again) {
      return null
    }
  }
}

const isRecipe = node => {
  const type = node && node['@type']
  return Array.isArray(type) ? type.indexOf('Recipe') !== -1 : type === 'Recipe'
}

// Recipe data can sit at the top, in a list, inside @graph, or under
// mainEntity; look everywhere, a few levels deep
const findRecipe = (node, depth = 0) => {
  if (!node || typeof node !== 'object' || depth > 6) return null
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const found = findRecipe(node[i], depth + 1)
      if (found) return found
    }
    return null
  }
  if (isRecipe(node)) return node
  return findRecipe(node['@graph'], depth + 1) || findRecipe(node.mainEntity, depth + 1) ||
    findRecipe(node.mainEntityOfPage, depth + 1)
}

// ISO 8601 durations such as PT1H30M or P0DT0H45M, in minutes
const minutes = value => {
  if (typeof value !== 'string') return null
  const match = value.match(/^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i)
  if (!match) return null
  const total = (Number(match[1]) || 0) * 1440 + (Number(match[2]) || 0) * 60 + (Number(match[3]) || 0) + (Number(match[4]) || 0) / 60
  return total > 0 ? Math.round(total) : null
}

const totalMinutes = recipe => minutes(recipe.totalTime) ||
  ((minutes(recipe.prepTime) || 0) + (minutes(recipe.cookTime) || 0)) || null

// "4", "4 servings", "Serves 4-6", or a list of those. A range counts as its
// top, as the golden dataset has it (PRD 12)
const RANGE = /(\d+)\s*(?:-|–|—|to)\s*(\d+)/i

const servings = value => {
  const list = Array.isArray(value) ? value : [value]
  for (let i = 0; i < list.length; i++) {
    if (typeof list[i] === 'number' && list[i] > 0) return Math.round(list[i])
    const match = typeof list[i] === 'string' && list[i].match(/\d+/)
    if (match && Number(match[0]) > 0) {
      const range = list[i].match(RANGE)
      const top = range && range.index === match.index && Number(range[2]) > Number(range[1]) ? range[2] : match[0]
      return Math.min(Number(top), 1000)
    }
  }
  return null
}

const photo = value => {
  if (!value) return null
  if (typeof value === 'string') return /^https?:\/\//i.test(value) ? value : null
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = photo(value[i])
      if (found) return found
    }
    return null
  }
  return photo(value.url || value.contentUrl)
}

// Some sites publish "0.25 cup" where their page shows "¼ cup". Cups and spoons
// get the fraction back; other units, and decimals near no common fraction,
// stay as written (PRD 12)
const FRACTIONS = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞']]
const DECIMAL_MEASURE = /(?<![\d.,/])(\d*\.\d+|\d+)(?:(\s*(?:-|–|—|to)\s*)(\d*\.\d+|\d+))?(?=\s*(?:cups?|tablespoons?|tbsps?|tbs|teaspoons?|tsps?)\b)/gi

const asFraction = number => {
  if (!number || number.indexOf('.') === -1) return number
  const whole = Math.floor(Number(number))
  // close enough for a rounded 0.33 or 0.13
  const near = FRACTIONS.find(([value]) => Math.abs(Number(number) - whole - value) < 0.006)
  return (near && [whole || '', near[1]].filter(Boolean).join(' ')) || number
}

const withFractions = line => line.replace(DECIMAL_MEASURE, (all, low, to, high) =>
  asFraction(low) + (high ? to + asFraction(high) : ''))

const ingredients = recipe => {
  const list = recipe.recipeIngredient || recipe.ingredients
  return (Array.isArray(list) ? list : [list])
    .map(plainText)
    .filter(line => line !== '')
    .map(line => ({line: withFractions(line)}))
}

// Instructions come as one string, a list of strings, HowToSteps, or
// HowToSections holding steps. A section's name becomes each step's section.
const steps = (value, section, depth = 0) => {
  if (!value || depth > 4) return []
  if (typeof value === 'string') {
    // a block of text: one step per paragraph or line
    return value.split(/<\/p>|<br\s*\/?>|\n/i)
      .map(plainText)
      .filter(text => text !== '')
      .map(text => (section ? {text, section} : {text}))
  }
  if (Array.isArray(value)) {
    return value.reduce((all, item) => all.concat(steps(item, section, depth + 1)), [])
  }
  if (typeof value === 'object') {
    const type = value['@type']
    const isSection = type === 'HowToSection' || (Array.isArray(type) && type.indexOf('HowToSection') !== -1)
    if (isSection || (value.itemListElement && !value.text)) {
      return steps(value.itemListElement, plainText(value.name) || section, depth + 1)
    }
    const text = plainText(value.text || value.name || value.description)
    if (!text) return []
    return [section ? {text, section} : {text}]
  }
  return []
}

const readSiteData = html => {
  if (typeof html !== 'string') return null
  let match
  SCRIPT.lastIndex = 0
  while ((match = SCRIPT.exec(html)) !== null) {
    const recipe = findRecipe(parseBlock(match[1]))
    if (recipe) {
      return {
        title: plainText(recipe.name || recipe.headline),
        servings: servings(recipe.recipeYield || recipe.yield),
        totalMinutes: totalMinutes(recipe),
        photoUrl: photo(recipe.image || recipe.thumbnailUrl),
        ingredients: ingredients(recipe),
        steps: steps(recipe.recipeInstructions)
      }
    }
  }
  return null
}

module.exports = {readSiteData, readInstructions: steps, plainText, decodeEntities, minutes, withFractions}
