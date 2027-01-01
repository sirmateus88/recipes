const router = require('express').Router()
const crypto = require('crypto')
const {db, Save, CreditUse, ImportAttempt} = require('../db/models')
const {requireUser} = require('../auth/token')
const {parseLimiter} = require('../rateLimit')
const {firstOfThisMonth} = require('./recipeLists')
const {parseLink, siteName, cleanLink, isUnsupported} = require('../import/links')
const {readPage} = require('../import/readPage')
const {readSiteData} = require('../import/siteData')
const {readSpoonacular} = require('../import/spoonacular')
const {readSections} = require('../import/sections')
const {logImport} = require('../import/logImport')
module.exports = router

// The app gives up at 15 seconds (PRD 05 A5), so the server stops a little sooner
const TOTAL_MS = 14000
const SOURCES = ['paste', 'share', 'reopen']

// No partial imports: a title, an ingredient and a step (S3)
const isComplete = recipe => !!(recipe && recipe.title && recipe.ingredients.length && recipe.steps.length)
const hasSome = recipe => !!(recipe && (recipe.ingredients.length || recipe.steps.length))

// Reads the page's own schema.org data first, and falls back to Spoonacular
// only when that has none, is incomplete or can't be read (S2). Resolves to
// {recipe, reader, fallbackReason} or {failureReason, fallbackReason}.
const readRecipe = (link, started) =>
  readPage(link)
    .then(page => ({page}), pageError => ({pageError}))
    .then(({page, pageError}) => {
      if (pageError && pageError.kind === 'timeout') return {failureReason: 'timeout'}
      // a private address is never sent anywhere, Spoonacular included (S5)
      if (pageError && pageError.kind === 'private') return {failureReason: 'other'}
      const fromSite = page ? readSiteData(page.html) : null
      if (isComplete(fromSite)) return {recipe: readSections(fromSite, page.html), reader: 'site_data'}

      let fallbackReason = fromSite ? 'incomplete' : 'none'
      if (pageError) fallbackReason = 'unreadable'
      const blocked = !!(pageError && pageError.kind === 'blocked')
      const failedReason = err => {
        if (err.kind === 'timeout') return 'timeout'
        return blocked ? 'blocked' : 'other'
      }
      return readSpoonacular(link, TOTAL_MS - (Date.now() - started))
        .then(
          fromSpoonacular => {
            if (isComplete(fromSpoonacular)) return {recipe: readSections(fromSpoonacular), reader: 'spoonacular', fallbackReason}
            if (hasSome(fromSite) || hasSome(fromSpoonacular)) return {failureReason: 'partial', fallbackReason}
            return {failureReason: blocked ? 'blocked' : 'not_recipe', fallbackReason}
          },
          err => ({failureReason: failedReason(err), fallbackReason})
        )
    })

// The shared row for a link holds only its title, photo and site, so Home can
// list it; the ingredients and steps go to the phone and nowhere else (S8)
const keepImport = (recipe, sourceUrl, site, transaction) => db.query(`
  INSERT INTO recipes (id, kind, title, photo_url, source_url, site_name, last_imported_at, created_at, updated_at)
  VALUES (:id, 'import', :title, :photoUrl, :sourceUrl, :site, now(), now(), now())
  ON CONFLICT (source_url) WHERE kind = 'import' DO UPDATE SET
    title = EXCLUDED.title, photo_url = EXCLUDED.photo_url, site_name = EXCLUDED.site_name,
    last_imported_at = EXCLUDED.last_imported_at, updated_at = EXCLUDED.updated_at
  RETURNING id
`, {
  replacements: {id: crypto.randomUUID(), title: recipe.title, photoUrl: recipe.photoUrl, sourceUrl, site},
  type: db.QueryTypes.SELECT,
  transaction
}).then(rows => rows[0].id)

/**
 * POST /api/import {url, source} (S1). Replies 200 with the whole recipe, or
 * 422 with {reason}: not_recipe, partial, blocked, timeout, unsupported or
 * other. Every try is recorded (S2a, S6); only a success uses a credit (S7).
 */
router.post('/', parseLimiter, requireUser, (req, res, next) => {
  const started = Date.now()
  const body = req.body || {}
  const url = parseLink(body.url)
  if (!url) return res.status(400).json({reason: 'not_link'})
  const source = SOURCES.indexOf(body.source) !== -1 ? body.source : 'paste'
  const site = siteName(url)
  const sourceUrl = cleanLink(url)
  const userId = req.user.id

  const record = (fields, transaction) => ImportAttempt.create(Object.assign({
    userId, url: sourceUrl, site, source, durationMs: Date.now() - started
  }, fields), {transaction})

  const fail = (failureReason, fallbackReason) =>
    record({outcome: 'failed', failureReason, fallbackReason})
      .then(() => {
        const reply = {reason: failureReason, site, sourceUrl}
        logImport(sourceUrl, {failureReason, fallbackReason}, reply, Date.now() - started)
        res.status(422).json(reply)
      })

  // video and social links are recorded, never read (A3)
  if (isUnsupported(url)) return fail('unsupported').catch(next)

  readRecipe(url.href, started)
    .then(result => {
      if (!result.recipe) return fail(result.failureReason, result.fallbackReason)
      const {recipe} = result
      const useId = crypto.randomUUID()
      return db.transaction(transaction =>
        // one query at a time: they share the transaction's connection
        keepImport(recipe, sourceUrl, site, transaction)
          .then(recipeId => CreditUse.create({userId, useId, kind: 'import', recipeId, source, month: firstOfThisMonth()}, {transaction})
            .then(() => record({outcome: 'ok', reader: result.reader, fallbackReason: result.fallbackReason}, transaction))
            .then(() => Save.count({where: {userId, recipeId}, transaction}))
            .then(saves => ({recipeId, saved: saves > 0}))))
        .then(({recipeId, saved}) => {
          const reply = {
            id: recipeId,
            kind: 'import',
            title: recipe.title,
            servings: recipe.servings,
            totalMinutes: recipe.totalMinutes,
            photoUrl: recipe.photoUrl,
            sourceUrl,
            siteName: site,
            ingredients: recipe.ingredients,
            steps: recipe.steps,
            saved,
            useId
          }
          logImport(sourceUrl, result, reply, Date.now() - started)
          res.json(reply)
        })
    })
    // anything unexpected is a failure with reason other, never a raw 500 (S1)
    .catch(err => {
      console.error('Import failed:', err.message)
      if (res.headersSent) return
      return fail('other').catch(next)
    })
})
