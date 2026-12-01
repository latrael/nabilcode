import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE github_watch (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      config_json TEXT NOT NULL,
      digested_through INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE github_watch_cursors (
      repository TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      checked_through INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE github_watch_items (
      repository TEXT NOT NULL,
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      delivered_at INTEGER NOT NULL,
      PRIMARY KEY (repository, kind, item_id)
    )
  `;
  yield* sql`
    CREATE INDEX github_watch_items_delivered_idx ON github_watch_items (delivered_at)
  `;
});
