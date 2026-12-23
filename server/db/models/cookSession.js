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
  },
  // Hands-free use (PRD 07 P11)
  handsFreeOn: {
    type: Sequelize.BOOLEAN
  },
  waves: {
    type: Sequelize.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: {min: 0}
  },
  holds: {
    type: Sequelize.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: {min: 0}
  },
  quickReversals: {
    type: Sequelize.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: {min: 0}
  },
  sensorCheck: {
    type: Sequelize.TEXT,
    validate: {isIn: [['passed', 'failed', 'not_run']]}
  },
  phoneModel: {
    type: Sequelize.TEXT
  },
  osVersion: {
    type: Sequelize.TEXT
  }
}, {
  tableName: 'cook_sessions',
  underscored: true,
  createdAt: 'startedAt'
})

module.exports = CookSession
