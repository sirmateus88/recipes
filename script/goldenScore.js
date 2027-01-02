// Scores an import against the golden dataset (PRD 12 S8). No network or
// database: script/golden.js does the reading. The format is in
// recipily-docs/golden/README.md.
const {sectionKey} = require('../server/import/sections')

// Default is the CSV's name for the ingredients and steps that come before or
// between named sections. An import leaves those without one.
const sectionOf = name => sectionKey(name || '').replace(/^default$/, '')

const FIELDS = ['title', 'servings', 'ingredients', 'steps', 'sections', 'amount', 'unit', 'name', 'uses']
const COLUMNS = ['recipe', 'link', 'kind', 'order', 'section', 'text', 'amount', 'unit', 'name', 'uses', 'grams']

// Rows of cells; quoted cells can hold commas, line breaks and doubled quotes
const parseCsv = text => {
  const rows = [[]]
  const CELL = /("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n|\n|\r|$)/g
  const source = text.replace(/^\uFEFF/, '')
  let match
  while (CELL.lastIndex < source.length && (match = CELL.exec(source)) !== null) {
    const cell = match[1]
    rows[rows.length - 1].push(cell[0] === '"' ? cell.slice(1, -1).replace(/""/g, '"') : cell)
    if (match[2] !== ',' && match[2] !== '') rows.push([])
  }
  return rows.filter(row => row.some(cell => cell.trim() !== ''))
}

// [{number, link, title, servings, ingredients, steps}], each list in order.
// The made-up example.com recipe from the template is left out.
const readGolden = text => {
  const [header, ...rows] = parseCsv(text)
  const missing = COLUMNS.filter(column => !header || header.indexOf(column) === -1)
  if (missing.length) throw new Error(`The CSV has no ${missing.join(', ')} column`)
  const recipes = new Map()
  rows.forEach(cells => {
    const row = COLUMNS.reduce((all, column) => {
      all[column] = (cells[header.indexOf(column)] || '').trim()
      return all
    }, {})
    if (/^https?:\/\/(www\.)?example\.com\//.test(row.link)) return
    if (!recipes.has(row.recipe)) {
      recipes.set(row.recipe, {number: row.recipe, link: row.link, title: '', servings: '', ingredients: [], steps: []})
    }
    const recipe = recipes.get(row.recipe)
    if (row.kind === 'ingredient') recipe.ingredients.push(row)
    else if (row.kind === 'step') recipe.steps.push(row)
    else if (row.kind === 'title' || row.kind === 'servings') recipe[row.kind] = row.text
    else throw new Error(`Recipe ${row.recipe} has a row of unknown kind "${row.kind}"`)
  })
  const inOrder = list => list.sort((a, b) => Number(a.order) - Number(b.order))
  return Array.from(recipes.values()).map(recipe =>
    Object.assign(recipe, {ingredients: inOrder(recipe.ingredients), steps: inOrder(recipe.steps)}))
}

// Spacing, brackets, curly or straight quotes, the kind of dash and the way a
// fraction is written don't count. A missing dash does: 4-5 isn't 45.
const same = text => String(text === undefined || text === null ? '' : text)
  .replace(/[‘’]/g, '\'')
  .replace(/[“”]/g, '"')
  .replace(/[¼-¾⅐-⅞]/g, fraction => fraction.normalize('NFKD'))
  .replace(/⁄/g, '/')
  .replace(/[‐-―−]/g, '-')
  .replace(/[()[\]]/g, '')
  .replace(/\s+/g, '')

const words = text => String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [] // eslint-disable-line no-useless-escape

// From 0 to 1, how many words two lines share
const likeness = (one, other) => {
  const left = words(one)
  const right = words(other)
  const spare = right.slice()
  const shared = left.filter(word => {
    const at = spare.indexOf(word)
    if (at !== -1) spare.splice(at, 1)
    return at !== -1
  }).length
  return left.length + right.length ? (2 * shared) / (left.length + right.length) : 0
}

const PAIRED = 0.5

/**
 * Lines up two lists in order: [[expected index or null, got index or null]].
 * Lines pair when they're the same or share at least half their words, so one
 * missing line doesn't make every later line wrong.
 */
const lineUp = (expected, got) => {
  const gain = expected.map(one => got.map(other => {
    if (same(one) === same(other)) return 2
    const like = likeness(one, other)
    return like >= PAIRED ? like : 0
  }))
  const best = Array.from({length: expected.length + 1}, () => new Array(got.length + 1).fill(0))
  for (let i = expected.length - 1; i >= 0; i--) {
    for (let j = got.length - 1; j >= 0; j--) {
      const pair = gain[i][j] ? gain[i][j] + best[i + 1][j + 1] : 0
      best[i][j] = Math.max(pair, best[i + 1][j], best[i][j + 1])
    }
  }
  const pairs = []
  let i = 0
  let j = 0
  while (i < expected.length || j < got.length) {
    if (i < expected.length && j < got.length && gain[i][j] && best[i][j] === gain[i][j] + best[i + 1][j + 1]) {
      pairs.push([i++, j++])
    } else if (j >= got.length || (i < expected.length && best[i][j] === best[i + 1][j])) {
      pairs.push([i++, null])
    } else {
      pairs.push([null, j++])
    }
  }
  return pairs
}

const sameNumber = (one, other) => Math.abs(Number(one) - Number(other)) < 0.01

/**
 * Scores one recipe. got is the import's recipe or null, failure says why there
 * is none (every field then scores 0). phone holds the app's own readIngredient
 * and matchSteps. Resolves to {fields: {name: {right, of}}, mismatches}.
 */
const scoreRecipe = (golden, got, failure, phone) => {
  const fields = {}
  const mismatches = []
  // wrong says what to show: {at, expected, got}
  const check = (field, right, wrong) => {
    const score = fields[field] || (fields[field] = {right: 0, of: 0})
    score.of++
    if (right) score.right++
    else if (!failure) mismatches.push(Object.assign({field}, wrong))
  }
  const recipe = got || {title: '', servings: null, ingredients: [], steps: []}

  check('title', same(golden.title) === same(recipe.title), {at: 'title', expected: golden.title, got: recipe.title})
  check('servings', same(golden.servings) === same(recipe.servings),
    {at: 'servings', expected: golden.servings, got: recipe.servings})

  const lines = (field, kind, expected, found) => {
    const pairs = lineUp(expected.map(row => row.text), found.map(row => row.text))
    pairs.forEach(([e, g]) => {
      const want = e === null ? null : expected[e]
      const have = g === null ? null : found[g]
      const at = want ? `${kind} ${want.order}` : `extra ${kind}`
      check(field, !!want && !!have && same(want.text) === same(have.text),
        {at, expected: want && want.text, got: have && have.text})
      if (want) {
        check('sections', !!have && sectionOf(want.section) === sectionOf(have.section),
          {at, expected: want.section || '(none)', got: have ? have.section || '(none)' : '(line missing)'})
      }
    })
    return pairs
  }

  const ingredientPairs = lines('ingredients', 'ingredient', golden.ingredients,
    recipe.ingredients.map(row => ({text: row.line, section: row.section})))
  const stepPairs = lines('steps', 'step', golden.steps, recipe.steps)

  const read = recipe.ingredients.map(row => Object.assign({line: row.line, section: row.section}, phone.readIngredient(row.line)))

  // the optional columns count only where they're filled in; a name or amount
  // also makes a blank unit mean "no unit"
  ingredientPairs.filter(([e]) => e !== null).forEach(([e, g]) => {
    const want = golden.ingredients[e]
    const have = g === null ? {} : read[g]
    const at = `ingredient ${want.order}`
    if (want.amount) check('amount', sameNumber(want.amount, have.amount), {at, expected: want.amount, got: have.amount})
    if (want.amount || want.unit) {
      check('unit', g !== null && want.unit === (have.unit || ''), {at, expected: want.unit || '(none)', got: have.unit || '(none)'})
    }
    if (want.name) {
      check('name', same(want.name).toLowerCase() === same(have.name).toLowerCase(), {at, expected: want.name, got: have.name})
    }
  })

  // once any step says what it uses, a blank means it uses nothing
  if (golden.steps.some(step => step.uses)) {
    const orderOf = index => {
      const pair = ingredientPairs.find(([, g]) => g === index)
      return pair && pair[0] !== null ? golden.ingredients[pair[0]].order : `"${read[index].line}"`
    }
    const matched = phone.matchSteps(read, recipe.steps)
    stepPairs.filter(([e]) => e !== null).forEach(([e, g]) => {
      const want = golden.steps[e].uses.split(';').map(order => order.trim()).filter(Boolean)
      const have = g === null ? null : matched[g].map(orderOf)
      const wrong = have && want.filter(order => have.indexOf(order) === -1)
        .concat(have.filter(order => want.indexOf(order) === -1))
      check('uses', !!have && !wrong.length, {
        at: `step ${golden.steps[e].order}`, expected: want.join(';') || '(none)', got: have ? have.join(';') || '(none)' : '(step missing)'
      })
    })
  }
  return {fields, mismatches}
}

const addUp = scores => scores.reduce((total, score) => ({right: total.right + score.right, of: total.of + score.of}), {right: 0, of: 0})
const percent = score => (score.of ? Math.round((100 * score.right) / score.of) : null)

// Every recipe's score for each field, and the total
const totals = recipes => FIELDS.reduce((all, field) => {
  const scores = recipes.map(recipe => recipe.fields[field]).filter(Boolean)
  if (scores.length) all[field] = addUp(scores)
  return all
}, {})

module.exports = {FIELDS, parseCsv, readGolden, same, lineUp, scoreRecipe, addUp, percent, totals}
