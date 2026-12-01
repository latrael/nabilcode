import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS autonomy_audit (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      type TEXT NOT NULL,
      kind TEXT,
      tool TEXT,
      summary TEXT NOT NULL,
      target TEXT NOT NULL,
      thread_id TEXT,
      run_id TEXT,
      untrusted INTEGER NOT NULL,
      status TEXT NOT NULL,
      resolved_by TEXT,
      resolved_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS autonomy_audit_created_at_idx ON autonomy_audit (created_at)
  `;
});
