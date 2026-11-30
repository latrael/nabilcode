import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  type ServerProvider,
  type TeamMember,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TeamHandoffService from "./TeamHandoffService.ts";

const teamThreadId = ThreadId.make("thread:team");
const leadProjectId = ProjectId.make("project:general");
const memberProjectId = ProjectId.make("project:app");
const leadRunId = RunId.make("run:lead");
const leadRootNodeId = NodeId.make("node:lead-root");
const userMessageId = MessageId.make("message:user");
const checkedAt = "2026-09-03T11:00:00.000Z";

const scope = (threadId = teamThreadId): McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:team"),
  requestNamespace: "provider-session:lead",
  thread: {
    threadId,
    providerSessionId: "provider-session:lead",
    providerInstanceId: ProviderInstanceId.make("claude"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const target = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

const members: ReadonlyArray<TeamMember> = [
  {
    id: "lead",
    label: "Lead",
    role: "lead",
    instructions: "",
    chain: [target("claude", "opus")],
    unattended: false,
  },
  {
    id: "builder",
    label: "Builder",
    role: "builder",
    instructions: "Write the code and run the tests.",
    chain: [target("codex", "gpt-6.1-sol"), target("antigravity", "gemini-4-neon")],
    unattended: true,
  },
  {
    id: "research",
    label: "Research",
    role: "research",
    instructions: "",
    chain: [target("antigravity", "gemini-4-neon")],
    unattended: false,
  },
];

const provider = (instanceId: string, usedPercent?: number): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(instanceId),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  ...(usedPercent === undefined
    ? {}
    : {
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent,
              resetsAt: "2026-09-03T14:10:00.000Z",
            },
          ],
        },
      }),
});

const harness = (options: {
  readonly codexUsedPercent?: number;
  readonly scheduled?: boolean;
  readonly codexDisabledInMemberProject?: boolean;
}) => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const parent = {
    thread: {
      id: teamThreadId,
      projectId: leadProjectId,
      worktreePath: null,
      runtimeMode: "full-access",
      interactionMode: "default",
    },
    runs: [
      {
        id: leadRunId,
        ordinal: 1,
        status: "running",
        rootNodeId: leadRootNodeId,
        providerInstanceId: ProviderInstanceId.make("claude"),
        userMessageId,
      },
    ],
    messages: [
      {
        id: userMessageId,
        creationSource: options.scheduled === true ? "server" : "web",
        ...(options.scheduled === true ? { scheduledTaskId: ScheduledTaskId.make("nightly") } : {}),
      },
    ],
  };
  const layer = TeamHandoffService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        ServerSettings.ServerSettingsService.layerTest({
          team: { threadId: teamThreadId, members: [...members] },
          providerInstances: {
            [ProviderInstanceId.make("antigravity")]: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
            },
          },
          ...(options.codexDisabledInMemberProject === true
            ? {
                projectSettingsOverrides: {
                  [memberProjectId]: {
                    providerInstances: { [ProviderInstanceId.make("codex")]: { enabled: false } },
                  },
                },
              }
            : {}),
        } as never),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            provider("claude"),
            provider("codex", options.codexUsedPercent),
            provider("antigravity"),
          ]),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(parent as never),
          hasReceipt: () => Effect.succeed(false),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              const id = NodeId.make(`task:${command.commandId}`);
              return {
                sequence: dispatched.length,
                storedEvents: [
                  {
                    event: {
                      type: "subagent.updated",
                      payload: {
                        id,
                        origin: "app_owned",
                        childThreadId: ThreadId.make(`child:${command.commandId}`),
                      },
                    },
                  },
                ],
              } as never;
            }),
        }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ProjectService.ProjectService)({
          getById: (projectId) =>
            Effect.succeed(
              projectId === memberProjectId
                ? Option.some({ id: memberProjectId, title: "App", workspaceRoot: "/app" } as never)
                : Option.none(),
            ),
        }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "" }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      ),
    ),
  );
  return { dispatched, layer };
};

const requests = (commands: ReadonlyArray<OrchestrationV2ServerCommand>) =>
  commands.filter((command) => command.type === "delegated_task.request");

describe("TeamHandoffService.assign", () => {
  it.effect("fans out one delegated task per assignment, with stable ids for retries", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
      const { dispatched, layer } = harness({});
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const input = {
          assignments: [
            { member: "builder", task: "Fix the login bug.", projectId: memberProjectId },
            { member: "research", task: "Find how sessions expire." },
          ],
          clientRequestId: "plan-1",
        } as const;
        const first = yield* service.assign(scope(), input);
        const retry = yield* service.assign(scope(), input);
        assert.deepEqual(retry, first);
        assert.deepEqual(
          first.tasks.map((task) => [task.member, task.projectId, task.model]),
          [
            ["builder", memberProjectId, "gpt-6.1-sol"],
            ["research", leadProjectId, "gemini-4-neon"],
          ],
        );
        const [builder, research] = requests(dispatched);
        assert.include(builder, {
          parentThreadId: teamThreadId,
          parentRunId: leadRunId,
          parentNodeId: leadRootNodeId,
          task: "Write the code and run the tests.\n\nFix the login bug.",
          projectId: memberProjectId,
          completionWake: "always",
          runtimeMode: "full-access",
        });
        assert.deepEqual(builder?.type === "delegated_task.request" && builder.team, {
          memberId: "builder",
        });
        assert.include(research, { task: "Find how sessions expire." });
        assert.notProperty(research, "projectId");
        assert.deepEqual(
          dispatched.map((command) => command.commandId),
          [
            "command:mcp:provider-session%3Alead:team-assign:plan-1:0",
            "command:mcp:provider-session%3Alead:team-assign:plan-1:1",
            "command:mcp:provider-session%3Alead:team-assign:plan-1:0",
            "command:mcp:provider-session%3Alead:team-assign:plan-1:1",
          ],
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { name: "at the reserve", options: { codexUsedPercent: 90 } },
    { name: "turned off in the member's project", options: { codexDisabledInMemberProject: true } },
  ])("falls back down the chain when the first target is $name", ({ options }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
      const { dispatched, layer } = harness(options);
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const result = yield* service.assign(scope(), {
          assignments: [{ member: "builder", task: "Fix it.", projectId: memberProjectId }],
        });
        assert.deepEqual(result.tasks[0]?.fellBackFrom, {
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.1-sol",
        });
        const [request] = requests(dispatched);
        assert.deepEqual(request?.type === "delegated_task.request" && request.team, {
          memberId: "builder",
          fallbackFrom: target("codex", "gpt-6.1-sol"),
        });
        assert.deepEqual(
          request?.type === "delegated_task.request" && request.modelSelection,
          target("antigravity", "gemini-4-neon"),
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    {
      name: "a caller outside the Team thread",
      caller: ThreadId.make("thread:other"),
      assignments: [{ member: "builder", task: "Fix it." }],
      scheduled: false,
      code: "capability_denied",
    },
    {
      name: "an attended member on a scheduled Lead turn",
      caller: teamThreadId,
      assignments: [
        { member: "builder", task: "Fix it." },
        { member: "research", task: "Look it up." },
      ],
      scheduled: true,
      code: "capability_denied",
    },
    {
      name: "an unknown member",
      caller: teamThreadId,
      assignments: [
        { member: "builder", task: "Fix it." },
        { member: "designer", task: "Draw it." },
      ],
      scheduled: false,
      code: "invalid_request",
    },
  ] as const)(
    "refuses $name and starts none of the work",
    ({ caller, assignments, scheduled, code }) =>
      Effect.gen(function* () {
        const { dispatched, layer } = harness({ scheduled });
        yield* Effect.gen(function* () {
          const service = yield* TeamHandoffService.TeamHandoffService;
          const error = yield* service
            .assign(scope(caller), { assignments: [assignments[0], ...assignments.slice(1)] })
            .pipe(Effect.flip);
          assert.equal(error.code, code);
          assert.deepEqual(dispatched, []);
        }).pipe(Effect.provide(layer));
      }),
  );
});
