import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProviderInstanceId,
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

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AutonomyPolicy from "./AutonomyPolicy.ts";

const layer = AutonomyPolicy.layer.pipe(
  Layer.provide(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
  Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(NodeCrypto.layer),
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

it.effect("an approval cannot resume an action after its requesting run stops", () =>
  Effect.gen(function* () {
    const stopped = yield* Ref.make(false);
    const ids = {
      threadId: ThreadId.make("thread"),
      id: RunId.make("run"),
      providerInstanceId: ProviderInstanceId.make("provider"),
      userMessageId: MessageId.make("input"),
    };
    yield* Effect.gen(function* () {
      const policy = yield* AutonomyPolicy.AutonomyPolicy;
      const request = yield* policy
        .requireApproval({
          kind: "delete",
          summary: "Delete project",
          target: "project",
          threadId: ids.threadId,
          providerInstanceId: ids.providerInstanceId,
        })
        .pipe(Effect.flip, Effect.forkScoped);
      const pending = yield* pendingApproval(policy);
      assert.equal(pending.runId, ids.id);
      yield* Ref.set(stopped, true);
      yield* policy.respond({ id: pending.id, decision: "allow", via: "telegram" });
      assert.equal((yield* Fiber.join(request))._tag, "AutonomyCallerInactive");
    }).pipe(
      Effect.provide(
        AutonomyPolicy.layer.pipe(
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadRecords: () =>
                Ref.get(stopped).pipe(
                  Effect.map(
                    (value) =>
                      ({
                        runs: [{ ...ids, status: value ? "cancelled" : "running", ordinal: 1 }],
                        messages: [{ id: ids.userMessageId, creationSource: "web" }],
                      }) as never,
                  ),
                ),
            }),
          ),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Sqlite.layerMemory),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    );
  }),
);
