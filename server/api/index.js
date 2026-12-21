const router = require('express').Router()
module.exports = router

router.use('/recipes', require('./recipes'))
router.use('/convert', require('./convert'))
router.use('/cook-sessions', require('./cookSessions'))
router.use('/settings', require('./settings'))
router.use('/import', require('./import'))
router.use('/home', require('./home'))
router.use('/recents', require('./recents'))
router.use('/saves', require('./saves'))


router.use((req, res, next) => {
  const error = new Error('Not Found')
  error.status = 404
  next(error)
})
