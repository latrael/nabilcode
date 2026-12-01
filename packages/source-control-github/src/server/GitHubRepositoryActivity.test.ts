import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitHubRepositoryActivity from "./GitHubRepositoryActivity.ts";
import * as GitHubRest from "./GitHubRest.ts";

const since = DateTime.makeUnsafe("2026-11-30T10:00:00Z").epochMilliseconds;
const until = since + 30 * 60_000;
const created_at = "2026-11-30T10:01:00Z";
const issue = {
  id: 101,
  number: 1,
  title: "Bug",
  body: "Issue body",
  html_url: "https://github.com/acme/web/issues/1",
  created_at,
};
const pull = { ...issue, id: 102, number: 2, html_url: "https://github.com/acme/web/pull/2" };
const comment = {
  id: 103,
  path: "app.ts",
  body: "Review body",
  html_url: `${pull.html_url}#discussion_r103`,
  created_at,
};
const failure = {
  id: 104,
  name: "Build",
  head_branch: "main",
  run_attempt: 2,
  created_at: "2026-11-29T01:00:00Z",
  updated_at: "2026-11-30T10:02:00Z",
  html_url: "https://github.com/acme/web/actions/runs/104",
};

it.effect(
  "lists new subjects, pages through review comments, and keys a failed rerun by attempt",
  () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const rest: GitHubRest.GitHubRest["Service"]["rest"] = (input) =>
        Effect.sync(() => {
          assert.equal(input.host, "github.com");
          assert.isFalse(input.allowReserve);
          const url = new URL(input.path, "https://api.github.com");
          requests.push(url.pathname);
          let rows: unknown;
          let headers = {};
          switch (url.pathname) {
            case "/repos/acme/web/issues":
              rows = [
                issue,
                { ...pull, pull_request: {} },
                { ...issue, number: 3, created_at: "2026-11-29T10:00:00Z" },
              ];
              break;
            case "/repos/acme/web/pulls":
              rows = [pull];
              break;
            case "/repos/acme/web/pulls/comments":
              assert.equal(url.searchParams.get("since"), "2026-11-30T09:59:59Z");
              if (url.searchParams.get("page") === "1") {
                rows = [{ ...comment, id: 100, created_at: "2026-11-30T09:59:00Z" }];
                headers = { link: '<https://api.github.com/unused>; rel="next"' };
              } else {
                rows = [comment];
              }
              break;
            case "/repos/acme/web/actions/runs":
              assert.oneOf(url.searchParams.get("status"), ["failure", "timed_out"]);
              assert.include(url.searchParams.get("created"), "..2026-11-30T10:30:00Z");
              rows =
                url.searchParams.get("status") === "failure"
                  ? { total_count: 1, workflow_runs: [failure] }
                  : { total_count: 0, workflow_runs: [] };
              break;
            default:
              throw new Error("Unexpected GitHub endpoint");
          }
          return {
            status: 200,
            headers,
            body: JSON.stringify(rows),
            truncated: false,
            invalidUtf8: false,
          };
        });

      const list = yield* GitHubRepositoryActivity.make.pipe(
        Effect.provide(Layer.mock(GitHubRest.GitHubRest)({ rest })),
      );
      const result = yield* list({ repository: "acme/web", since, until });
      assert.deepEqual(
        result.map(({ kind, id, url }) => [kind, id, url]),
        [
          ["issue", "1", issue.html_url],
          ["pull_request", "2", pull.html_url],
          ["review_comment", "103", comment.html_url],
          ["ci_failure", "104:2", failure.html_url],
        ],
      );
      assert.lengthOf(
        requests.filter((path) => path.endsWith("/pulls/comments")),
        2,
      );
    }),
);
