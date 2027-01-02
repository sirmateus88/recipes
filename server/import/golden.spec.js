/* global describe it */

const {expect} = require('chai')
const {execFileSync} = require('child_process')
const path = require('path')
const {parseCsv, readGolden, same, lineUp, scoreRecipe, percent, addUp} = require('../../script/goldenScore')

const HEADER = 'recipe,link,kind,order,section,text,amount,unit,name,uses,grams'
const CSV = `\uFEFF${HEADER}\r
0,https://www.example.com/lemon-cake,title,1,,Lemon drizzle cake,,,,,\r
1,https://site.test/cake,title,1,,Cake,,,,,\r
1,https://site.test/cake,servings,1,,8,,,,,\r
1,https://site.test/cake,ingredient,2,Frosting,"1 cup sugar, sifted",1,cup,,,\r
1,https://site.test/cake,ingredient,1,Cake,½ cup flour,0.5,cup,flour,,\r
1,https://site.test/cake,step,1,Cake,"Add the ""flour"".",,,,1,\r
1,https://site.test/cake,step,2,Frosting,Beat well.,,,,,\r
`

// stands in for the app's parser and matcher
const phone = {
  readIngredient: line => ({amount: /^1 /.test(line) ? 1 : 0.5, unit: 'cup', name: line.split(' ').pop()}),
  matchSteps: (rows, steps) => steps.map(({text}) =>
    rows.reduce((found, row, index) => (text.indexOf(row.name) === -1 ? found : found.concat(index)), []))
}

describe('Golden score', () => {
  const [golden] = readGolden(CSV)
  const perfect = () => ({
    title: 'Cake', servings: 8,
    ingredients: [{line: '1/2 cup  flour', section: 'For the cake:'}, {line: '1 cup sugar, sifted', section: 'Frosting'}],
    steps: [{text: 'Add the “flour”.', section: 'Cake'}, {text: 'Beat well.', section: 'Frosting'}]
  })
  const score = (got, failure) => {
    const result = scoreRecipe(golden, got, failure, phone)
    return Object.assign(result, {all: percent(addUp(Object.values(result.fields)))})
  }

  it('reads the CSV, in order, without the template example', () => {
    expect(parseCsv('a,"b ""c"", d\ne",\nf')).to.deep.equal([['a', 'b "c", d\ne', ''], ['f']])
    expect(readGolden(CSV)).to.have.length(1)
    expect(golden.ingredients.map(row => row.text)).to.deep.equal(['½ cup flour', '1 cup sugar, sifted'])
    expect(() => readGolden('recipe,link\n1,x')).to.throw('no kind')
  })

  it('ignores spacing, quotes, fraction characters and how a section is introduced', () => {
    const result = score(perfect())
    expect(result.mismatches).to.deep.equal([])
    expect(result.all).to.equal(100)
  })

  it('ignores brackets and the kind of dash, but not the words or a missing dash', () => {
    expect(same('1 pinch salt (to taste - optional)')).to.equal(same('1 pinch salt to taste – optional'))
    expect(same('4-5 cloves')).to.not.equal(same('45 cloves'))
    expect(same('1 pinch salt (to taste)')).to.not.equal(same('1 pinch salt'))
  })

  it('lines up lists around a missing, changed or extra line', () => {
    expect(lineUp(['a b', 'c d', 'e f'], ['a b', 'e f'])).to.deep.equal([[0, 0], [1, null], [2, 1]])
    expect(lineUp(['a b', 'c d e'], ['x y', 'a b', 'c d z'])).to.deep.equal([[null, 0], [0, 1], [1, 2]])
  })

  it('reports each mismatch as expected and got', () => {
    const got = perfect()
    got.ingredients[1] = {line: '1 cup sugar', section: 'Cake'}
    got.steps.push({text: 'Subscribe now'})
    const {fields, mismatches} = score(got)
    expect(fields.ingredients).to.deep.equal({right: 1, of: 2})
    expect(fields.steps).to.deep.equal({right: 2, of: 3})
    expect(mismatches).to.deep.equal([
      {field: 'ingredients', at: 'ingredient 2', expected: '1 cup sugar, sifted', got: '1 cup sugar'},
      {field: 'sections', at: 'ingredient 2', expected: 'Frosting', got: 'Cake'},
      {field: 'steps', at: 'extra step', expected: null, got: 'Subscribe now'}
    ])
  })

  it('checks which ingredients each step shows', () => {
    const got = perfect()
    got.steps[1].text = 'Beat the flour well.'
    expect(score(got).mismatches.filter(one => one.field === 'uses'))
      .to.deep.equal([{field: 'uses', at: 'step 2', expected: '(none)', got: '1'}])
  })

  it('scores 0 for a page we could not read', () => {
    const result = score(null, 'blocked: Page refused us (403)')
    expect(result.all).to.equal(0)
    expect(result.mismatches).to.deep.equal([])
  })

  it('never loads the Spoonacular code', () => {
    const loaded = execFileSync(process.execPath, ['-e', `
      require('./script/golden')
      console.log(Object.keys(require.cache).join('\\n'))`], {cwd: path.join(__dirname, '..', '..'), encoding: 'utf8'})
    expect(loaded).to.include('readSite.js')
    expect(loaded.toLowerCase()).to.not.include('spoonacular')
  })
})
