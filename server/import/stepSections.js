const {sectionKey} = require('./sectionNames')

// Sections for steps that only say them in their text, such as "For the gravy:
// simmer the stock" (PRD 12). Used when the ingredients have sections and the
// site gives its steps none. The step's text never changes.

// "For the gravy:", "Make the cake:", "To make the glaze:" or "Gravy:"
const LABEL = /^(?:(?:for|make|prepare|to make|to prepare)\s+(?:the\s+)?)?([^:.!?]{2,50}):\s/i

const wordsOf = text => text.toLowerCase().match(/[a-zà-öø-ÿ]{3,}/g) || []
const SMALL = ['the', 'for', 'and', 'with', 'make', 'from', 'into', 'more', 'plus']
const mainWords = text => wordsOf(text).filter(word => SMALL.indexOf(word) === -1)

// Only what an ingredient is can place a step, not its size, how it's measured
// or how it's prepared: "a small bowl" isn't the butter "cut into small pieces".
// Nearly any step can use water, or a baking sheet.
const NOT_NAMES = new Set(('cup cups tablespoon tablespoons tbsp teaspoon teaspoons tsp ounce ounces pound pounds ' +
  'gram grams stick sticks piece pieces can cans package small medium large whole fresh freshly cold warm hot ' +
  'chopped diced minced sliced melted softened all purpose baking water').split(' '))
const ingredientWords = line => mainWords(line.replace(/\([^)]*\)/g, ' ').split(',')[0]).filter(word => !NOT_NAMES.has(word))

// Steps that put the dish together or decorate it, and the sections for that:
// "Assemble the cake:" is For Décor, not the cake
const FINISHING_STEP = /^(?:to\s+)?(?:(?:assemble|decorate|garnish)\b|finish[^:.!?]*:)/i
const FINISHING_NAME = /^(?:assembl|d[eé]cor|garnish|finish)/

const lastOf = list => list[list.length - 1]
const only = list => (list.length === 1 ? list[0] : null)

const readStepSections = recipe => {
  if (recipe.steps.some(step => step.section)) return recipe.steps
  const sections = []
  recipe.ingredients.forEach(({line, section}) => {
    // ingredients in no section are the default one, which has no name
    const key = sectionKey(section || '')
    let known = sections.find(one => one.key === key)
    if (!known) {
      known = {key, name: section || '', names: mainWords(key), words: new Set()}
      sections.push(known)
    }
    // "cake" is the Cake section's name, not its cake flour
    ingredientWords(line).filter(word => known.names.indexOf(word) === -1).forEach(word => known.words.add(word))
  })
  if (sections.length < 2) return recipe.steps
  const main = sections.find(one => !one.key) || null
  const finishing = only(sections.filter(one => one.names.some(word => FINISHING_NAME.test(word))))

  // A label means the one section whose name has all its words, or else the one
  // whose ingredients include it: "the turkey" is The Bird, which lists a turkey
  const sectionFor = label => {
    const words = mainWords(label)
    if (!words.length) return null
    return only(sections.filter(one => words.every(word => one.names.indexOf(word) !== -1))) ||
      only(sections.filter(one => one.words.has(lastOf(words))))
  }
  const labelled = recipe.steps.map(step => {
    if (FINISHING_STEP.test(step.text)) return finishing && {section: finishing, word: lastOf(finishing.names)}
    const label = step.text.match(LABEL)
    const section = label && sectionFor(label[1])
    return section ? {section, word: lastOf(mainWords(label[1]))} : null
  })
  if (!labelled.some(Boolean)) return recipe.steps

  // every word a step can name a section by
  const calledBy = sections.map(section => ({
    section,
    words: labelled.filter(one => one && one.section === section).map(one => one.word).concat(lastOf(section.names) || [])
  }))

  // An unlabelled step belongs to the section its first sentence names, or
  // carries on the one before, starting from the default one. Once the dish is
  // being finished, naming it ("This cake keeps well") doesn't go back. When that isn't clear, or the step uses another
  // section's ingredient, it gets none, and the app then looks through them all.
  let previous = main
  let isFinishing = false
  return recipe.steps.map((step, index) => {
    const words = wordsOf(step.text)
    let section = labelled[index] && labelled[index].section
    if (section) isFinishing = section === finishing
    else if (!FINISHING_STEP.test(step.text)) {
      const opening = wordsOf(step.text.split(/[.!?](?:\s|$)/)[0])
      const named = calledBy.filter(one => one.words.some(word => opening.indexOf(word) !== -1))
      let likely = named.length ? named.length === 1 && named[0].section : previous
      if (isFinishing) likely = finishing
      const usesAnother = likely && sections.some(one => one !== likely &&
        words.some(word => one.words.has(word) && !likely.words.has(word)))
      section = likely && !usesAnother ? likely : null
    }
    previous = section
    return section && section.key ? Object.assign({}, step, {section: section.name}) : step
  })
}

module.exports = {readStepSections}
