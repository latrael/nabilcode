import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS autonomy_run_admissions (
      run_id TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      role TEXT,
      local_day TEXT NOT NULL,
      PRIMARY KEY (run_id, provider_instance_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS autonomy_run_admissions_provider_day_idx
    ON autonomy_run_admissions (provider_instance_id, local_day)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS autonomy_run_admissions_role_day_idx
    ON autonomy_run_admissions (role, local_day, run_id)
  `;
});
