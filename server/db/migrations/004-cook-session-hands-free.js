// Hands-free columns on cook_sessions (PRD 07 P11, S1; architecture doc,
// cook_sessions). Sessions recorded before this, or by an app that doesn't
// send them, keep zero counts and empty hands-free fields.
const statements = [
  `ALTER TABLE cook_sessions
    ADD COLUMN hands_free_on boolean,
    ADD COLUMN waves integer NOT NULL DEFAULT 0 CHECK (waves >= 0),
    ADD COLUMN holds integer NOT NULL DEFAULT 0 CHECK (holds >= 0),
    ADD COLUMN quick_reversals integer NOT NULL DEFAULT 0 CHECK (quick_reversals >= 0),
    ADD COLUMN sensor_check text CHECK (sensor_check IN ('passed', 'failed', 'not_run')),
    ADD COLUMN phone_model text,
    ADD COLUMN os_version text`
]

const runAll = (context, list) => context.sequelize.transaction(transaction =>
  list.reduce(
    (done, sql) => done.then(() => context.sequelize.query(sql, {transaction})),
    Promise.resolve()
  ))

module.exports = {
  up: ({context}) => runAll(context, statements),
  down: ({context}) => runAll(context, [`ALTER TABLE cook_sessions
    DROP COLUMN hands_free_on, DROP COLUMN waves, DROP COLUMN holds, DROP COLUMN quick_reversals,
    DROP COLUMN sensor_check, DROP COLUMN phone_model, DROP COLUMN os_version`])
}
