// Every import try, success or failure (PRD 05 S2a, S6; architecture doc,
// import_attempts). An account's attempts outlive it with user_id emptied.
const statements = [
  `CREATE TABLE import_attempts (
    id uuid PRIMARY KEY,
    user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    url text NOT NULL,
    site text,
    source text NOT NULL CHECK (source IN ('paste', 'share', 'reopen')),
    outcome text NOT NULL CHECK (outcome IN ('ok', 'failed')),
    reader text CHECK (reader IN ('site_data', 'spoonacular')),
    fallback_reason text CHECK (fallback_reason IN ('none', 'incomplete', 'unreadable')),
    failure_reason text CHECK (failure_reason IN ('not_recipe', 'partial', 'blocked', 'timeout', 'unsupported', 'other')),
    duration_ms integer NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT import_attempts_shape CHECK (
      (outcome = 'ok' AND reader IS NOT NULL AND failure_reason IS NULL)
      OR (outcome = 'failed' AND failure_reason IS NOT NULL)
    )
  )`,
  'CREATE INDEX import_attempts_created_at ON import_attempts (created_at)',
  'CREATE INDEX import_attempts_site ON import_attempts (site)'
]

const runAll = (context, list) => context.sequelize.transaction(transaction =>
  list.reduce(
    (done, sql) => done.then(() => context.sequelize.query(sql, {transaction})),
    Promise.resolve()
  ))

module.exports = {
  up: ({context}) => runAll(context, statements),
  down: ({context}) => runAll(context, ['DROP TABLE IF EXISTS import_attempts'])
}
