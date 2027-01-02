// Scores our import code against the golden dataset (PRD 12 S8):
//   npm run golden -- ../recipily-docs/golden/golden.csv
// Each link is read live by our own reader only. Spoonacular is never asked:
// a page that refuses us scores 0, because reading it is ours to solve.
//
// To score our parsing of a page that refuses us, open it in your own browser,
// save it as "Webpage, HTML only" to golden-pages/<recipe number>.html, and run
// again. Saved pages stay on this machine (gitignored), are only used when the
// live page refuses us, and are marked in the results.
const fs = require('fs')
const path = require('path')
const {pathToFileURL} = require('url')
const {readSite, readHtml, isComplete} = require('../server/import/readSite')
const {FIELDS, readGolden, scoreRecipe, addUp, percent, totals} = require('./goldenScore')

const RUNS = path.join(__dirname, '..', 'golden-runs')
const PAGES = path.join(__dirname, '..', 'golden-pages')
// the phone's line parser and step matcher, run from the app's own files
const APP = process.env.RECIPILY_APP || path.join(__dirname, '..', '..', 'recipily-app')
const USAGE = 'Usage: npm run golden -- <path to golden.csv>'

const loadPhone = () => {
  const load = file => import(pathToFileURL(path.join(APP, 'Javascript', file)).href)
  return Promise.all([load('recipeLines.js'), load('cooking.js')])
    .then(([lines, cooking]) => ({readIngredient: lines.readIngredient, matchSteps: cooking.matchSteps}))
}

const failureOf = ({recipe, pageError}) => {
  if (pageError) return `${pageError.kind}: ${pageError.message}`
  return recipe ? null : 'no recipe data on the page'
}

const savedPage = golden => {
  const file = path.join(PAGES, `${golden.number}.html`)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
}

const readOne = (golden, phone) => readSite(golden.link)
  .catch(err => ({recipe: null, pageError: {kind: 'crashed', message: err.message}}))
  .then(live => {
    const saved = live.pageError ? savedPage(golden) : null
    const result = saved ? readHtml(saved) : live
    const failure = failureOf(result)
    return Object.assign({
      number: golden.number, title: golden.title, link: golden.link, failure,
      refused: live.pageError ? failureOf(live) : null,
      incomplete: !failure && !isComplete(result.recipe)
    }, scoreRecipe(golden, result.recipe, failure, phone))
  })

const lastRun = () => {
  if (!fs.existsSync(RUNS)) return null
  const last = fs.readdirSync(RUNS).filter(file => file.endsWith('.json')).sort().pop()
  return last ? JSON.parse(fs.readFileSync(path.join(RUNS, last), 'utf8')) : null
}

// "83% (+5)" against the run before, when it scored the same thing
const shown = (score, before) => {
  if (!score) return '-'
  const change = before ? percent(score) - percent(before) : 0
  return `${percent(score)}%${change ? ` (${change > 0 ? '+' : ''}${change})` : ''}`
}

const print = (run, before) => {
  const fields = FIELDS.filter(field => run.totals[field])
  const cell = text => String(text).padEnd(13)
  const line = (name, scores, old) => console.log(name.slice(0, 30).padEnd(32) +
    fields.map(field => cell(shown(scores[field], old && old[field]))).join('') +
    shown(addUp(Object.values(scores)), old && addUp(Object.values(old))))

  run.recipes.forEach(recipe => {
    if (!recipe.failure && !recipe.incomplete && !recipe.mismatches.length) return
    console.log(`\n${recipe.number}. ${recipe.title}\n   ${recipe.link}`)
    if (recipe.failure) console.log(`   NOT READ, scores 0: ${recipe.failure}`)
    if (recipe.failure && recipe.refused) console.log(`   To score the parsing, save the page as golden-pages/${recipe.number}.html`)
    if (recipe.incomplete) console.log('   INCOMPLETE: the import needs a title, an ingredient and a step')
    recipe.mismatches.forEach(({field, at, expected, got}) =>
      console.log(`   ${field}, ${at}\n     expected: ${expected || '(nothing)'}\n     got:      ${got || '(nothing)'}`))
  })
  console.log(`\n${''.padEnd(32)}${fields.map(cell).join('')}all`)
  run.recipes.forEach(recipe => {
    const old = before && before.recipes.find(one => one.link === recipe.link)
    line(`${recipe.number}.${recipe.refused && !recipe.failure ? ' (saved)' : ''} ${recipe.title}`, recipe.fields, old && old.fields)
  })
  line('All', run.totals, before && before.totals)
  const live = run.recipes.filter(recipe => !recipe.failure && !recipe.refused).length
  const saved = run.recipes.filter(recipe => !recipe.failure && recipe.refused).length
  console.log(`\nRead ${live} of ${run.recipes.length} pages live${saved ? ` and ${saved} from saved copies` : ''}, with our own code; Spoonacular is never used.`)
  console.log('Weights aren\'t scored yet: they wait for our own conversion table.')
  if (before) console.log(`Changes are against the run of ${before.at}.`)
}

const main = () => {
  const file = process.argv[2]
  if (!file) {
    console.error(USAGE)
    process.exit(1)
  }
  return loadPhone()
    .then(phone => Promise.all(readGolden(fs.readFileSync(file, 'utf8')).map(golden => readOne(golden, phone))))
    .then(recipes => {
      const before = lastRun()
      const run = {at: new Date().toISOString(), recipes, totals: totals(recipes)}
      print(run, before)
      fs.mkdirSync(RUNS, {recursive: true})
      const saved = path.join(RUNS, `${run.at.replace(/[:.]/g, '-')}.json`)
      fs.writeFileSync(saved, JSON.stringify(run, null, 2))
      console.log(`Saved to ${saved}`)
    })
    .catch(err => {
      console.error(err.message)
      process.exit(1)
    })
}

if (require.main === module) main()
