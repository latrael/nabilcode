import { SourceControlProviderError } from "@t3tools/contracts";
import type { SourceControlActivity } from "@t3tools/source-control-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import { definition } from "../shared/definition.ts";
import * as GitHubRest from "./GitHubRest.ts";

const PAGE_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const isoSeconds = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis)).replace(/\.\d{3}Z$/, "Z");
const Timestamp = Schema.DateTimeUtcFromString.pipe(
  Schema.decodeTo(Schema.Number, {
    decode: SchemaGetter.transform((value) => value.epochMilliseconds),
    encode: SchemaGetter.transform((value) => DateTime.makeUnsafe(value)),
  }),
);
const Common = {
  id: Schema.Int,
  html_url: Schema.String,
  created_at: Timestamp,
};
const Subject = Schema.Struct({
  ...Common,
  number: Schema.Int,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  pull_request: Schema.optionalKey(Schema.Unknown),
});
const ReviewComment = Schema.Struct({
  ...Common,
  path: Schema.String,
  body: Schema.String,
});
const Run = Schema.Struct({
  ...Common,
  updated_at: Timestamp,
  run_attempt: Schema.Int,
  name: Schema.NullOr(Schema.String),
  head_branch: Schema.NullOr(Schema.String),
});
const subjects = Schema.fromJsonString(Schema.Array(Subject));
const comments = Schema.fromJsonString(Schema.Array(ReviewComment));
const runs = Schema.fromJsonString(
  Schema.Struct({ total_count: Schema.Int, workflow_runs: Schema.Array(Run) }),
);
const isSourceControlError = Schema.is(SourceControlProviderError);
const hasNext = (headers: GitHubRest.GitHubRestResponse["headers"]) =>
  headers.link?.includes('rel="next"') === true;

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;

  return Effect.fn("GitHubRepositoryActivity.list")(
    function* ({ repository, since, until }: { repository: string; since: number; until: number }) {
      const path = `repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
      const read = (endpoint: string, query: string, page: number) =>
        api.rest({
          host: "github.com",
          operation: "listRepositoryActivity",
          path: `${path}/${endpoint}?${query}&per_page=${PAGE_SIZE}&page=${page}`,
          allowReserve: false,
        });
      const recent = (at: number) => at >= since && at < until;

      const readSubjects = Effect.fn("GitHubRepositoryActivity.readSubjects")(function* (
        kind: "issue" | "pull_request",
      ) {
        const endpoint = kind === "issue" ? "issues" : "pulls";
        const rows: SourceControlActivity[] = [];
        for (let page = 1; ; page++) {
          const response = yield* read(
            endpoint,
            "state=all&sort=created&direction=desc",
            page,
          ).pipe(
            Effect.catchTags({
              GitHubApiResponseError: (error) =>
                kind === "issue" && error.status === 410
                  ? Effect.succeed(null)
                  : Effect.fail(error),
            }),
          );
          if (response === null) return rows;
          const items = yield* Schema.decodeEffect(subjects)(response.body);
          for (const item of items) {
            if (item.created_at < since) return rows;
            if (recent(item.created_at) && (kind !== "issue" || item.pull_request === undefined))
              rows.push({
                id: String(item.number),
                kind,
                occurredAt: item.created_at,
                title: `#${item.number} ${item.title}`,
                body: item.body ?? "",
                url: item.html_url,
              });
          }
          if (!hasNext(response.headers)) return rows;
        }
      });

      const readComments = Effect.gen(function* () {
        const rows: SourceControlActivity[] = [];
        const query = `since=${encodeURIComponent(isoSeconds(since - 1_000))}`;
        for (let page = 1; ; page++) {
          const response = yield* read("pulls/comments", query, page);
          const items = yield* Schema.decodeEffect(comments)(response.body);
          for (const item of items) {
            if (recent(item.created_at))
              rows.push({
                id: String(item.id),
                kind: "review_comment",
                occurredAt: item.created_at,
                title: `Review comment on ${item.path}`,
                body: item.body,
                url: item.html_url,
              });
          }
          if (!hasNext(response.headers)) return rows;
        }
      });

      const readFailures = Effect.fn("GitHubRepositoryActivity.readFailures")(function* (
        status: "failure" | "timed_out",
      ) {
        const rows: SourceControlActivity[] = [];
        // A rerun can start 30 days after creation and wait up to 35 more days.
        const ranges = [
          { start: Math.floor((since - 65 * DAY_MS) / 1_000), end: Math.floor(until / 1_000) },
        ];
        for (const range of ranges) {
          const created = `${isoSeconds(range.start * 1_000)}..${isoSeconds(range.end * 1_000)}`;
          for (let page = 1; ; page++) {
            const response = yield* read(
              "actions/runs",
              `status=${status}&created=${encodeURIComponent(created)}`,
              page,
            );
            const result = yield* Schema.decodeEffect(runs)(response.body);
            // The API truncates filtered searches at 1,000 runs.
            if (page === 1 && result.total_count >= 1_000) {
              if (range.start === range.end)
                return yield* new SourceControlProviderError({
                  provider: definition.kind,
                  cwd: "",
                  repository,
                  operation: "listRepositoryActivity",
                  detail: "GitHub returned too many workflow runs in one second.",
                });
              const middle = Math.floor((range.start + range.end) / 2);
              ranges.push(
                { start: range.start, end: middle },
                { start: middle + 1, end: range.end },
              );
              break;
            }
            for (const run of result.workflow_runs) {
              if (recent(run.updated_at))
                rows.push({
                  id: `${run.id}:${run.run_attempt}`,
                  kind: "ci_failure",
                  occurredAt: run.updated_at,
                  title: run.name ?? "GitHub Actions workflow",
                  body: run.head_branch === null ? "" : `Branch: ${run.head_branch}`,
                  url: run.html_url,
                });
            }
            if (!hasNext(response.headers)) break;
          }
        }
        return rows;
      });

      const result = yield* Effect.all(
        [
          readSubjects("issue"),
          readSubjects("pull_request"),
          readComments,
          readFailures("failure"),
          readFailures("timed_out"),
        ],
        { concurrency: 4 },
      );
      return result.flat();
    },
    (effect, { repository }) =>
      Effect.mapError(effect, (cause) =>
        isSourceControlError(cause)
          ? cause
          : new SourceControlProviderError({
              provider: definition.kind,
              cwd: "",
              repository,
              operation: "listRepositoryActivity",
              detail: "Could not read GitHub repository activity.",
              cause,
            }),
      ),
  );
});
