const Sequelize = require('sequelize')
const db = require('../db')

// One row per cooking session (PRD 06 S3). The app makes the id; the saved
// query for sessions that stop before the last step reads this table (runbook).
const CookSession = db.define('cookSession', {
  id: {
    type: Sequelize.UUID,
    primaryKey: true
  },
  furthestStep: {
    type: Sequelize.INTEGER,
    allowNull: false,
    validate: {min: 1}
  },
  stepCount: {
    type: Sequelize.INTEGER,
    allowNull: false,
    validate: {min: 1}
  },
  reachedDone: {
    type: Sequelize.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, {
  tableName: 'cook_sessions',
  underscored: true,
  createdAt: 'startedAt'
})

module.exports = CookSession
