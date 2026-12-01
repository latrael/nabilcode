import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskUpsertInput,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

const target = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const member = (id: string, unattended: boolean) => ({
  id,
  label: id.toUpperCase(),
  role: "builder" as const,
  instructions: "",
  chain: [target("codex", "gpt-6.1-sol"), target("antigravity", "gemini-4-neon")] as const,
  unattended,
});

const provider = (instanceId: string, usedPercent?: number): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(instanceId),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-03T11:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...(usedPercent === undefined
    ? {}
    : {
        usageLimits: {
          checkedAt: "2026-09-03T11:00:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent }],
        },
      }),
});

const harness = (codexUsedPercent: number) => {
  const sent = Ref.makeUnsafe<Array<{ threadId: string; modelSelection?: ModelSelection }>>([]);
  const layerDependencies = Layer.mergeAll(
    NodeCrypto.layer,
    Scheduler.layer,
    ManagedPolicy.layerTest(),
    ServerSettings.ServerSettingsService.layerTest({
      team: {
        threadId: "thread:team",
        members: [member("builder", true), member("research", false)],
      },
    } as never),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([provider("codex", codexUsedPercent), provider("antigravity")]),
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () =>
        Effect.succeed({ projectId: "project-team", deletedAt: null, archivedAt: null } as never),
      sendToThread: (input) =>
        Ref.update(sent, (all) => [
          ...all,
          {
            threadId: input.threadId,
            ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
          },
        ]).pipe(Effect.as({} as never)),
      getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
    }),
    Layer.mock(SecretRequests.SecretRequests)({}),
  );
  const input = (teamMemberId: string) =>
    decodeUpsertInput({
      id: `scheduled-task:team-${teamMemberId}`,
      title: "Nightly",
      prompt: "Run the nightly checks.",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      projectId: "project-elsewhere",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      teamMemberId,
    });
  return {
    sent,
    input,
    layer: ScheduledTaskService.layer.pipe(
      Layer.provideMerge(layerDependencies),
      Layer.provideMerge(SqlitePersistence.layerMemory),
    ),
  };
};

it.effect("binds a schedule to an unattended member and the Team thread", () => {
  const { input, layer } = harness(10);
  return Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* service.upsert(yield* input("builder"));
    expect(task).toMatchObject({
      teamMemberId: "builder",
      threadId: "thread:team",
      threadMode: "continue",
      projectId: "project-team",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("refuses to schedule a member that is not unattended", () => {
  const { input, layer } = harness(10);
  return Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const failure = yield* service.upsert(yield* input("research")).pipe(Effect.flip);
    expect(failure.message).toContain("not marked unattended");
    expect((yield* service.list()).tasks).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("fires into the Team thread on the member's target at the reserve", () => {
  const { sent, input, layer } = harness(10);
  return Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* service.upsert(yield* input("builder"));
    yield* service.runNow({ id: task.id });
    expect(yield* Ref.get(sent)).toEqual([
      { threadId: "thread:team", modelSelection: target("codex", "gpt-6.1-sol") },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("falls back down the member's list past the reserve", () => {
  const { sent, input, layer } = harness(90);
  return Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* service.upsert(yield* input("builder"));
    yield* service.runNow({ id: task.id });
    expect((yield* Ref.get(sent))[0]?.modelSelection).toEqual(
      target("antigravity", "gemini-4-neon"),
    );
  }).pipe(Effect.provide(layer));
});

it.effect("fails the run, and sends nothing, when the member was unmarked unattended", () => {
  const { sent, input, layer } = harness(10);
  return Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { task } = yield* service.upsert(yield* input("builder"));
    yield* settings.updateSettings({
      team: { members: [member("builder", false), member("research", false)] },
    });
    const { task: ran } = yield* service.runNow({ id: task.id });
    expect(ran).toMatchObject({ lastRunStatus: "failed" });
    expect(ran.lastRunError).toContain("not marked unattended");
    expect(yield* Ref.get(sent)).toEqual([]);
  }).pipe(Effect.provide(layer));
});
