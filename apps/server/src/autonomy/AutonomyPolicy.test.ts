import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
  type AutonomyActionKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as AutonomyPolicy from "./AutonomyPolicy.ts";

const dependencies = Layer.mergeAll(
  ServerSettings.ServerSettingsService.layerTest(),
  NodeCrypto.layer,
  NodeServices.layer,
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
);
const layer = AutonomyPolicy.layer.pipe(
  Layer.provide(Layer.mock(ProjectionStore.ProjectionStoreV2)({})),
  Layer.provide(dependencies),
  Layer.provideMerge(Sqlite.layerMemory),
);
const test = it.layer(layer);

const pendingApproval = (policy: AutonomyPolicy.AutonomyPolicy["Service"]) =>
  policy.subscribe.pipe(
    Stream.flatMap((snapshot) => Stream.fromIterable(snapshot.entries)),
    Stream.filter((entry) => entry.status === "pending"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const kinds: ReadonlyArray<AutonomyActionKind> = [
  "send-message",
  "merge",
  "push-default-branch",
  "delete",
  "spend",
  "irreversible",
];

test("autonomy approvals", (it) => {
  it.effect("holds every action class until an owner makes a one-time decision", () =>
    Effect.gen(function* () {
      const policy = yield* AutonomyPolicy.AutonomyPolicy;
      for (const kind of kinds) {
        let performed = false;
        const action = yield* policy
          .requireApproval({ kind, summary: kind, threadId: null, target: "example" })
          .pipe(
            Effect.andThen(
              Effect.sync(() => {
                performed = true;
              }),
            ),
            Effect.result,
            Effect.forkScoped,
          );
        const pending = yield* pendingApproval(policy);
        assert.equal(pending.kind, kind);
        assert.isTrue(pending.untrusted);
        assert.isFalse(performed);

        const allowed = kind !== "delete";
        const decision = {
          id: pending.id,
          decision: allowed ? "allow" : "deny",
          via: "app",
        } as const;
        assert.isTrue(yield* policy.respond(decision));
        assert.isFalse(yield* policy.respond(decision));
        const result = yield* Fiber.join(action);
        assert.equal(result._tag, allowed ? "Success" : "Failure");
        assert.equal(performed, allowed);
      }
    }),
  );

  it.effect("lets free shell commands run and denies one it cannot check", () =>
    Effect.gen(function* () {
      const policy = yield* AutonomyPolicy.AutonomyPolicy;
      const caller = {
        threadId: ThreadId.make("thread"),
        runId: RunId.make("run"),
        attemptId: RunAttemptId.make("attempt"),
        instanceId: ProviderInstanceId.make("provider"),
        workspace: "/repo",
      };
      assert.equal(
        yield* policy.approveShellCommand(caller, { source: "git status", cwd: "/repo" }),
        "unmatched",
      );
      // The mocked Git driver has no default-branch lookup, so the check itself crashes.
      const denied = yield* policy
        .approveShellCommand(caller, { source: "git push origin trunk", cwd: "/repo" })
        .pipe(Effect.flip);
      assert.equal(denied.denied, "T3 could not check this shell command for approval.");
    }),
  );

  it.effect("rejects an approval when its action has no live waiter", () =>
    Effect.gen(function* () {
      const policy = yield* AutonomyPolicy.AutonomyPolicy;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO autonomy_audit (id, created_at, type, kind, summary, target, untrusted, status)
        VALUES ('orphan', '2026-11-30T00:00:00.000Z', 'approval', 'delete', 'delete', '', 1, 'pending')
      `;
      assert.isFalse(yield* policy.respond({ id: "orphan", decision: "allow", via: "telegram" }));
    }),
  );
});

it.effect("routes shell approval through the audit and binds it to the requesting run", () =>
  Effect.gen(function* () {
    const stopped = yield* Ref.make(false);
    const ids = {
      threadId: ThreadId.make("thread"),
      id: RunId.make("run"),
      activeAttemptId: RunAttemptId.make("attempt"),
      providerInstanceId: ProviderInstanceId.make("provider"),
      userMessageId: MessageId.make("input"),
    };
    yield* Effect.gen(function* () {
      const policy = yield* AutonomyPolicy.AutonomyPolicy;
      const caller = {
        threadId: ids.threadId,
        runId: ids.id,
        attemptId: ids.activeAttemptId,
        instanceId: ids.providerInstanceId,
        workspace: null,
      };
      const check = policy.approveShellCommand(caller, { source: "gh pr merge 42", cwd: null });
      const result = yield* check.pipe(Effect.forkScoped);
      const request = yield* pendingApproval(policy);
      assert.equal(request.kind, "merge");
      assert.equal(request.target, "Pull request #42");
      assert.equal(request.runId, ids.id);
      assert.isTrue(request.untrusted);
      assert.isTrue(yield* policy.respond({ id: request.id, decision: "allow", via: "telegram" }));
      assert.equal(yield* Fiber.join(result), "approved");

      const stale = yield* check.pipe(Effect.flip, Effect.forkScoped);
      const pending = yield* pendingApproval(policy);
      yield* Ref.set(stopped, true);
      yield* policy.respond({ id: pending.id, decision: "allow", via: "telegram" });
      assert.match((yield* Fiber.join(stale)).denied, /run or provider session has ended/);
      assert.match((yield* check.pipe(Effect.flip)).denied, /run or provider session has ended/);
    }).pipe(
      Effect.provide(
        AutonomyPolicy.layer.pipe(
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Ref.get(stopped).pipe(
                  Effect.map(
                    (value) =>
                      ({
                        runs: [{ ...ids, status: value ? "cancelled" : "running", ordinal: 1 }],
                        messages: [
                          { id: ids.userMessageId, creationSource: "web", untrusted: true },
                        ],
                      }) as never,
                  ),
                ),
            }),
          ),
          Layer.provide(dependencies),
          Layer.provide(Sqlite.layerMemory),
        ),
      ),
    );
  }),
);
