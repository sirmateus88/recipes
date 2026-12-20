const Sequelize = require('sequelize')
const db = require('../db')

// One row per import try (PRD 05 S2a, S6). The saved queries for the fallback
// rate and the top failing sites read this table (runbook).
const ImportAttempt = db.define('importAttempt', {
  id: {
    type: Sequelize.UUID,
    defaultValue: Sequelize.UUIDV4,
    primaryKey: true
  },
  url: {
    type: Sequelize.TEXT,
    allowNull: false
  },
  site: Sequelize.TEXT,
  source: {
    type: Sequelize.TEXT,
    allowNull: false,
    validate: {isIn: [['paste', 'share', 'reopen']]}
  },
  outcome: {
    type: Sequelize.TEXT,
    allowNull: false,
    validate: {isIn: [['ok', 'failed']]}
  },
  reader: {
    type: Sequelize.TEXT,
    validate: {isIn: [['site_data', 'spoonacular']]}
  },
  fallbackReason: {
    type: Sequelize.TEXT,
    validate: {isIn: [['none', 'incomplete', 'unreadable']]}
  },
  failureReason: {
    type: Sequelize.TEXT,
    validate: {isIn: [['not_recipe', 'partial', 'blocked', 'timeout', 'unsupported', 'other']]}
  },
  durationMs: {
    type: Sequelize.INTEGER,
    allowNull: false
  }
}, {
  tableName: 'import_attempts',
  underscored: true,
  updatedAt: false
})

module.exports = ImportAttempt
