// One row per cooking session (PRD 06 S3; architecture doc, cook_sessions).
// The app makes the id, so repeated updates land on the same row. Only the
// core columns for now: the hands-free and overlay columns come with PRDs 7
// and 9. A session outlives its account and recipe with the link emptied.
const statements = [
  `CREATE TABLE cook_sessions (
    id uuid PRIMARY KEY,
    user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    recipe_id uuid REFERENCES recipes (id) ON DELETE SET NULL,
    started_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    furthest_step integer NOT NULL,
    step_count integer NOT NULL CHECK (step_count >= 1),
    reached_done boolean NOT NULL DEFAULT false,
    CONSTRAINT cook_sessions_step CHECK (furthest_step BETWEEN 1 AND step_count)
  )`,
  'CREATE INDEX cook_sessions_started_at ON cook_sessions (started_at)'
]

const runAll = (context, list) => context.sequelize.transaction(transaction =>
  list.reduce(
    (done, sql) => done.then(() => context.sequelize.query(sql, {transaction})),
    Promise.resolve()
  ))

module.exports = {
  up: ({context}) => runAll(context, statements),
  down: ({context}) => runAll(context, ['DROP TABLE IF EXISTS cook_sessions'])
}
