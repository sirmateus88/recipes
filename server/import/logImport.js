// Says in the server log how each import was read and what the app was sent,
// for local development and the test server only. Never in production, where
// imported ingredients and steps go to the phone and nowhere else (PRD 05 S8).
const READERS = {site_data: 'our parser', spoonacular: 'Spoonacular'}

// Railway's test server runs with NODE_ENV=production, so APP_ENV marks it.
// NODE_ENV=test is the specs, which stay quiet.
const shouldLog = env => env.APP_ENV === 'dev' || env.APP_ENV === 'test' ||
  (!env.APP_ENV && env.NODE_ENV !== 'production' && env.NODE_ENV !== 'test')

// result is readRecipe's; sent is the reply's body
const describeImport = (link, result, sent, ms, indent) => {
  const why = result.fallbackReason ? ` (our parser: ${result.fallbackReason})` : ''
  const outcome = result.reader
    ? `parsed by ${READERS[result.reader]}${why}`
    : `failed: ${result.failureReason}${why}`
  return `[import] ${outcome} in ${ms} ms: ${link}\n[import] sent to the app: ${JSON.stringify(sent, null, indent)}`
}

const logImport = (link, result, sent, ms) => {
  if (!shouldLog(process.env)) return
  // Railway splits log entries at line breaks, so there the JSON is one line
  console.log(describeImport(link, result, sent, ms, process.env.NODE_ENV === 'production' ? 0 : 2))
}

module.exports = {logImport, describeImport, shouldLog}
