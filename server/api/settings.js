const router = require('express').Router()
const {requireUser} = require('../auth/token')
module.exports = router

// Settings about the cook, kept on the account in users.settings (architecture
// doc). So far only Always convert cups and spoons (PRD 06 A19). Token-only.
router.use(requireUser)

const DEFAULTS = {autoWeights: false}
const KEYS = Object.keys(DEFAULTS)

const toReply = settings => KEYS.reduce((reply, key) => {
  reply[key] = settings && settings[key] !== undefined ? settings[key] : DEFAULTS[key]
  return reply
}, {})

// GET /api/settings replies {autoWeights}
router.get('/', (req, res) => {
  res.json(toReply(req.user.settings))
})

// PUT /api/settings {autoWeights} changes the keys sent and replies with all of
// them. Unknown keys are refused, so the column only ever holds known settings.
router.put('/', (req, res, next) => {
  const body = req.body || {}
  const keys = Object.keys(body)
  if (!keys.length || !keys.every(key => KEYS.indexOf(key) !== -1 && typeof body[key] === 'boolean')) {
    return res.status(400).json({error: 'Send autoWeights as true or false'})
  }
  const settings = Object.assign({}, req.user.settings, body)
  req.user.update({settings})
    .then(user => res.json(toReply(user.settings)))
    .catch(next)
})
