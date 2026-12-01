import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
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
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as RunAdmission from "../autonomy/RunAdmission.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageAwareness from "../usage/UsageAwareness.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TeamHandoffService from "./TeamHandoffService.ts";
import * as TeamService from "./TeamService.ts";

const teamThreadId = ThreadId.make("thread:team");
const leadProjectId = ProjectId.make("project:general");
const memberProjectId = ProjectId.make("project:app");
const leadRunId = RunId.make("run:lead");
const leadRootNodeId = NodeId.make("run:lead:root");
const projectLeadThreadId = ThreadId.make("thread:project-lead");
const helperThreadId = ThreadId.make("thread:helper");
const memberThreadId = ThreadId.make("thread:member");
const userMessageId = MessageId.make("message:user");
const memberTaskId = NodeId.make("task:member");
const checkedAt = "2026-09-03T11:00:00.000Z";
const home = EnvironmentId.make("environment:team");
const pc = EnvironmentId.make("environment:pc");

const scope = (threadId = teamThreadId, instance = "claudeAgent"): McpInvocationScope => ({
  environmentId: home,
  requestNamespace: "provider-session:lead",
  thread: {
    threadId,
    providerSessionId: "provider-session:lead",
    providerInstanceId: ProviderInstanceId.make(instance),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const target = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const pcTarget = { ...target("opencode", "ollama/qwen3:8b"), environmentId: pc };

const members: ReadonlyArray<TeamMember> = [
  {
    id: "lead",
    label: "Lead",
    role: "lead",
    instructions: "",
    chain: [target("claudeAgent", "opus")],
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
  { id: "grok", label: "Grok", role: "external", instructions: "", chain: [], unattended: true },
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
  readonly untrusted?: boolean;
  readonly taskUntrusted?: boolean;
  readonly blockCodex?: boolean;
  readonly codexDisabledInMemberProject?: boolean;
  readonly pcStatus?: "reachable" | "unreachable" | "expired";
  readonly pcOnly?: boolean;
  /** The PC refuses to start a handoff. */
  readonly pcRefuses?: boolean;
  /** The PC runs a version that cannot keep linked work marked untrusted and unattended. */
  readonly pcUnguarded?: boolean;
  readonly taskProjectId?: ProjectId;
}) => {
  const state = { pcStatus: options.pcStatus };
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const handoffs: Array<RemoteDelegation.RemoteHandoffInput> = [];
  // Handoffs the Team recorded, by task id, as a retry reads them back.
  const handedOff = new Map<NodeId, Record<string, unknown>>();
  const calls: Array<string> = [];
  const followUps: Array<unknown> = [];
  const thread = (
    id: ThreadId,
    projectId: ProjectId,
    parentThreadId: ThreadId | null,
    runId: RunId,
    messageId: MessageId,
    message: Record<string, unknown>,
    subagents: ReadonlyArray<Record<string, unknown>> = [],
  ) => ({
    thread: {
      id,
      projectId,
      worktreePath: null,
      deletedAt: null,
      runtimeMode: "full-access",
      interactionMode: "default",
      lineage: {
        parentThreadId,
        relationshipToParent: parentThreadId === null ? null : "subagent",
        rootThreadId: teamThreadId,
      },
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        status: "running",
        rootNodeId: NodeId.make(`${runId}:root`),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        userMessageId: messageId,
      },
    ],
    messages: [{ id: messageId, ...message }],
    subagents,
  });
  const records = new Map([
    [
      teamThreadId,
      thread(
        teamThreadId,
        leadProjectId,
        null,
        leadRunId,
        userMessageId,
        options.scheduled === true
          ? {
              creationSource: "server",
              scheduledTaskId: ScheduledTaskId.make("nightly"),
              untrusted: options.untrusted,
            }
          : { creationSource: "web" },
        [
          {
            childThreadId: projectLeadThreadId,
            runId: leadRunId,
            team: { memberId: "lead", projectLead: true },
          },
          { childThreadId: helperThreadId, runId: leadRunId, team: { memberId: "research" } },
        ],
      ),
    ],
    [
      projectLeadThreadId,
      thread(
        projectLeadThreadId,
        memberProjectId,
        teamThreadId,
        RunId.make("run:project-lead"),
        MessageId.make("message:project-lead"),
        { creationSource: "mcp" },
        [{ childThreadId: memberThreadId, team: { memberId: "builder" } }],
      ),
    ],
    [
      helperThreadId,
      thread(
        helperThreadId,
        leadProjectId,
        teamThreadId,
        RunId.make("run:helper"),
        MessageId.make("message:helper"),
        { creationSource: "mcp" },
      ),
    ],
    [
      memberThreadId,
      thread(
        memberThreadId,
        memberProjectId,
        projectLeadThreadId,
        RunId.make("run:member"),
        MessageId.make("message:member"),
        options.taskUntrusted === true
          ? { creationSource: "mcp", untrusted: true }
          : { creationSource: "mcp" },
      ),
    ],
  ]);
  const layer = TeamHandoffService.layer.pipe(
    Layer.provide(TeamService.layer.pipe(Layer.provide(UsageAwareness.layer))),
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(RunAdmission.RunAdmission)({
          check: ({ modelSelection, role }) =>
            options.blockCodex === true && modelSelection.instanceId === "codex"
              ? Effect.fail(
                  new RunAdmission.RunAdmissionBlocked({
                    reason: "provider-cap",
                    providerInstanceId: modelSelection.instanceId,
                    role,
                    maxRuns: 0,
                  }),
                )
              : Effect.void,
        }),
        ServerSettings.ServerSettingsService.layerTest({
          team: {
            threadId: teamThreadId,
            members: members.map((member) =>
              options.pcStatus !== undefined && member.id === "builder"
                ? { ...member, chain: options.pcOnly ? [pcTarget] : [pcTarget, ...member.chain] }
                : member,
            ),
          },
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
            provider("claudeAgent"),
            provider("codex", options.codexUsedPercent),
            provider("antigravity"),
          ]),
        }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({
          guardsLaunches: () => Effect.succeed(options.pcUnguarded !== true),
          handoff: (_scope, input) =>
            Effect.sync(() => {
              handoffs.push(input);
              const id = IdAllocator.derive.delegatedTaskNode(input);
              const task = handedOff.get(id) ?? {
                id,
                providerInstanceId: input.modelSelection.instanceId,
                modelSelection: input.modelSelection,
                model: input.modelSelection.model,
                prompt: input.task,
                remoteChild: { environmentId: input.environmentId, label: input.label },
                team: input.team,
                status: options.pcRefuses === true ? "failed" : "running",
                result: options.pcRefuses === true ? "PC did not start the task: offline." : null,
              };
              handedOff.set(id, task);
              return task as never;
            }),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId, _fields, filter) =>
            Effect.succeed(
              (filter?.subagentIds !== undefined
                ? { subagents: filter.subagentIds.flatMap((id) => handedOff.get(id) ?? []) }
                : filter?.subagentReassignedFrom !== undefined
                  ? {
                      subagents: dispatched.flatMap((command) =>
                        command.type === "delegated_task.request" &&
                        command.parentThreadId === threadId &&
                        command.team?.reassignedFrom === filter.subagentReassignedFrom
                          ? [
                              {
                                id: NodeId.make(`task:${command.commandId}`),
                                childThreadId: ThreadId.make(`child:${command.commandId}`),
                                team: command.team,
                                providerInstanceId: command.modelSelection.instanceId,
                                modelSelection: command.modelSelection,
                              },
                            ]
                          : [],
                      ),
                    }
                  : (records.get(threadId) ??
                    thread(
                      threadId,
                      leadProjectId,
                      null,
                      RunId.make("run:other"),
                      MessageId.make("message:other"),
                      { creationSource: "web" },
                    ))) as never,
            ),
          hasReceipt: (commandId) =>
            Effect.succeed(handedOff.has(IdAllocator.derive.delegatedTaskNode({ commandId }))),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              calls.push(command.type);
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
        Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
          getThreadShell: (threadId) =>
            Effect.succeed((records.get(threadId)?.thread ?? null) as never),
          getSubagent: (id) =>
            Effect.succeed(
              id === memberTaskId
                ? ({
                    id,
                    threadId: projectLeadThreadId,
                    childThreadId: memberThreadId,
                    origin: "app_owned",
                    team: { memberId: "builder" },
                    prompt: "Write the code and run the tests.\n\nFix login.",
                    title: "Login bug",
                    projectId: options.taskProjectId,
                    completedAt: DateTime.makeUnsafe(checkedAt),
                    result: "Login fixed.",
                  } as never)
                : undefined,
            ),
        }),
        Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
          cancelTask: (caller, input) =>
            Effect.sync(() => {
              calls.push(
                `cancel:${caller.thread?.threadId}:${input.taskParentThreadId}:${input.taskId}`,
              );
              return { taskId: input.taskId, status: "cancel_requested" };
            }),
          sendToThread: (caller, input, owner) =>
            Effect.sync(() => {
              calls.push(
                `send:${caller.thread?.threadId}:${owner?.parentThreadId}:${input.threadId}:${input.mode}:${input.message}`,
              );
              followUps.push(owner);
              return {
                threadId: input.threadId,
                link: "thread-link",
                messageId: userMessageId,
                runId: RunId.make("run:follow-up"),
                taskId: NodeId.make("task:follow-up"),
                status: "queued",
                delivery: "queued",
              };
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
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(home),
        }),
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(options.pcStatus !== undefined),
          list: Effect.sync(() =>
            state.pcStatus === undefined
              ? []
              : [
                  {
                    environmentId: pc,
                    label: "PC",
                    access: "approval-required",
                    urls: [],
                    linkedAt: DateTime.makeUnsafe(checkedAt),
                    expiresAt: DateTime.makeUnsafe("2026-10-03T11:00:00.000Z"),
                    lastReachedAt: null,
                    lastError: null,
                    status: state.pcStatus,
                  },
                ],
          ),
        }),
      ),
    ),
  );
  return { calls, dispatched, followUps, handoffs, layer, state };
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
          role: "builder",
          assignmentOffset: "Write the code and run the tests.\n\n".length,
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
          role: "builder",
          assignmentOffset: "Write the code and run the tests.\n\n".length,
          fallbackFrom: target("codex", "gpt-6.1-sol"),
        });
        assert.deepEqual(
          request?.type === "delegated_task.request" && request.modelSelection,
          target("antigravity", "gemini-4-neon"),
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each(["unreachable", "expired"] as const)(
    "falls back to the first usable model here with a %s linked PC",
    (pcStatus) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
        const { dispatched, handoffs, layer } = harness({ pcStatus, codexUsedPercent: 90 });
        yield* Effect.gen(function* () {
          const service = yield* TeamHandoffService.TeamHandoffService;
          const result = yield* service.assign(scope(), {
            assignments: [{ member: "builder", task: "Run the checks." }],
          });
          assert.equal(result.tasks[0]?.model, "gemini-4-neon");
          assert.deepEqual(result.tasks[0]?.fellBackFrom, {
            providerInstanceId: pcTarget.instanceId,
            model: pcTarget.model,
            environmentId: pc,
          });
          assert.deepEqual(requests(dispatched)[0]?.team?.fallbackFrom, pcTarget);
          assert.isEmpty(handoffs);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("hands work to a reachable linked PC, and a retry resumes it after the PC drops", () =>
    Effect.gen(function* () {
      const { dispatched, handoffs, layer, state } = harness({ pcStatus: "reachable" });
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const input = {
          assignments: [{ member: "builder", task: "Run the checks." }],
          clientRequestId: "checks-1",
        } as const;
        const first = yield* service.assign(scope(), input);
        assert.deepInclude(first.tasks[0], {
          member: "builder",
          childThreadId: null,
          providerInstanceId: pcTarget.instanceId,
          model: pcTarget.model,
          environmentId: pc,
        });
        assert.notProperty(first.tasks[0], "error");
        assert.deepInclude(handoffs[0], {
          commandId: CommandId.make("command:mcp:provider-session%3Alead:team-assign:checks-1:0"),
          environmentId: pc,
          label: "PC",
          projectId: leadProjectId,
          modelSelection: target("opencode", "ollama/qwen3:8b"),
          task: "Write the code and run the tests.\n\nRun the checks.",
          team: {
            memberId: "builder",
            role: "builder",
            assignmentOffset: "Write the code and run the tests.\n\n".length,
          },
        });

        // The PC drops before the Lead retries: the retry keeps the recorded destination.
        state.pcStatus = "unreachable";
        const retry = yield* service.assign(scope(), input);
        assert.deepEqual(retry, first);
        assert.deepEqual(handoffs[1], handoffs[0]);
        assert.isEmpty(dispatched);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("reports a handoff the PC did not start, so only a new request falls back", () =>
    Effect.gen(function* () {
      const { dispatched, layer } = harness({ pcStatus: "reachable", pcRefuses: true });
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const result = yield* service.assign(scope(), {
          assignments: [{ member: "builder", task: "Run the checks." }],
        });
        assert.equal(result.tasks[0]?.error, "PC did not start the task: offline.");
        assert.isEmpty(dispatched);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { name: "carries", pcUnguarded: false },
    { name: "refuses", pcUnguarded: true },
  ])("$name untrusted, unattended work for a linked PC", ({ pcUnguarded }) =>
    Effect.gen(function* () {
      const { dispatched, handoffs, layer } = harness({
        pcStatus: "reachable",
        pcOnly: true,
        pcUnguarded,
        scheduled: true,
        untrusted: true,
      });
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const assigned = yield* service
          .assign(scope(), {
            assignments: [{ member: "builder", task: "Triage the new issues." }],
          })
          .pipe(Effect.result);
        if (pcUnguarded) {
          assert.isTrue(assigned._tag === "Failure");
          if (assigned._tag === "Failure") {
            assert.equal(assigned.failure.code, "capability_denied");
            assert.include(assigned.failure.message, "untrusted");
          }
          assert.isEmpty(handoffs);
        } else {
          assert.deepInclude(handoffs[0]?.team, { untrusted: true, unattended: true });
        }
        assert.isEmpty(dispatched);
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
      name: "an @mentioned member running in the Team thread",
      caller: teamThreadId,
      instance: "codex",
      assignments: [{ member: "research", task: "Look it up." }],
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
    {
      name: "a project lead assigning outside its project",
      caller: projectLeadThreadId,
      assignments: [{ member: "builder", task: "Fix it.", projectId: leadProjectId }],
      scheduled: false,
      code: "capability_denied",
    },
    {
      name: "a project lead starting another project lead",
      caller: projectLeadThreadId,
      assignments: [
        { member: "lead", task: "Run it.", projectId: memberProjectId, asProjectLead: true },
      ],
      scheduled: false,
      code: "capability_denied",
    },
    {
      name: "a member below a project lead",
      caller: memberThreadId,
      assignments: [{ member: "builder", task: "Fix it." }],
      scheduled: false,
      code: "capability_denied",
    },
    {
      name: "a member the Lead started without a team",
      caller: helperThreadId,
      assignments: [{ member: "builder", task: "Fix it." }],
      scheduled: false,
      code: "capability_denied",
    },
    {
      name: "an attended member under a project lead a scheduled Lead turn started",
      caller: projectLeadThreadId,
      assignments: [{ member: "research", task: "Look it up." }],
      scheduled: true,
      code: "capability_denied",
    },
    {
      name: "an external member, which is reached by email",
      caller: teamThreadId,
      assignments: [{ member: "grok", task: "Look it up." }],
      scheduled: false,
      code: "invalid_request",
    },
    {
      name: "a project lead from a member that is not a lead",
      caller: teamThreadId,
      assignments: [
        { member: "builder", task: "Run it.", projectId: memberProjectId, asProjectLead: true },
      ],
      scheduled: false,
      code: "invalid_request",
    },
  ] as const)(
    "refuses $name and starts none of the work",
    ({ caller, assignments, scheduled, code, ...rest }) =>
      Effect.gen(function* () {
        const { dispatched, layer } = harness({ scheduled });
        yield* Effect.gen(function* () {
          const service = yield* TeamHandoffService.TeamHandoffService;
          const error = yield* service
            .assign(scope(caller, "instance" in rest ? rest.instance : undefined), {
              assignments: [assignments[0], ...assignments.slice(1)],
            })
            .pipe(Effect.flip);
          assert.equal(error.code, code);
          assert.deepEqual(dispatched, []);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("starts a project lead with its project, the roster, and a report-back brief", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
      const { dispatched, layer } = harness({});
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        yield* service.assign(scope(), {
          assignments: [
            {
              member: "lead",
              task: "Ship the export feature.",
              projectId: memberProjectId,
              asProjectLead: true,
            },
          ],
        });
        const [request] = requests(dispatched);
        assert.deepEqual(request?.type === "delegated_task.request" && request.team, {
          memberId: "lead",
          role: "lead",
          projectLead: true,
          assignmentOffset:
            request?.type === "delegated_task.request"
              ? request.task.indexOf("Ship the export feature.")
              : undefined,
        });
        const task = request?.type === "delegated_task.request" ? request.task : "";
        assert.include(task, 'You lead the team for project "App".');
        assert.include(task, "- builder (Builder, builder): codex gpt-6.1-sol.");
        assert.isTrue(task.endsWith("Ship the export feature."));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("inherits untrusted input and skips a capped provider in a project lead handoff", () =>
    Effect.gen(function* () {
      const { dispatched, layer } = harness({ scheduled: true, untrusted: true, blockCodex: true });
      const result = yield* TeamHandoffService.TeamHandoffService.use((service) =>
        service.assign(scope(projectLeadThreadId), {
          assignments: [{ member: "builder", task: "build" }],
        }),
      ).pipe(Effect.provide(layer));
      assert.equal(result.tasks[0]?.providerInstanceId, "antigravity");
      assert.equal(result.tasks[0]?.fellBackFrom?.providerInstanceId, "codex");
      assert.include(requests(dispatched)[0], { untrusted: true, unattended: true });
    }),
  );

  it.effect("lets a project lead assign members in its own project", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
      const { dispatched, layer } = harness({});
      yield* Effect.gen(function* () {
        const service = yield* TeamHandoffService.TeamHandoffService;
        const result = yield* service.assign(scope(projectLeadThreadId), {
          assignments: [
            { member: "builder", task: "Write the exporter." },
            { member: "research", task: "Check the file format.", projectId: memberProjectId },
          ],
        });
        assert.deepEqual(
          result.tasks.map((task) => task.projectId),
          [memberProjectId, memberProjectId],
        );
        for (const request of requests(dispatched)) {
          assert.include(request, {
            parentThreadId: projectLeadThreadId,
            parentRunId: RunId.make("run:project-lead"),
            completionWake: "always",
          });
          assert.notProperty(request, "projectId");
        }
      }).pipe(Effect.provide(layer));
    }),
  );
});

describe("team ledger actions", () => {
  it.effect("reassigns the original brief after checking the replacement", () => {
    const { calls, dispatched, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const invalid = yield* service
        .updateTask(scope(), {
          action: "reassign",
          taskId: memberTaskId,
          member: "unknown",
        })
        .pipe(Effect.flip);
      assert.equal(invalid.code, "invalid_request");
      assert.deepEqual(calls, []);
      const [result, retry] = yield* Effect.all(
        [
          service.updateTask(scope(), {
            action: "reassign",
            taskId: memberTaskId,
            member: "research",
          }),
          service.updateTask(scope(), {
            action: "reassign",
            taskId: memberTaskId,
            member: "research",
          }),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(result.action === "reassign" && result.task.member, "research");
      assert.deepEqual(retry, result);
      assert.deepEqual(calls, [
        `cancel:${teamThreadId}:${projectLeadThreadId}:${memberTaskId}`,
        "delegated_task.request",
      ]);
      assert.include(requests(dispatched)[0], {
        task: "Fix login.",
        title: "Login bug",
        projectId: memberProjectId,
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("reopens in the same child thread and reports its follow-up task", () => {
    const { calls, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const result = yield* service.updateTask(scope(), {
        action: "reopen",
        taskId: memberTaskId,
        text: "Add a regression test.",
      });
      assert.equal(
        result.action === "reopen" && result.followUp.taskId,
        NodeId.make("task:follow-up"),
      );
      assert.deepEqual(calls, [
        `send:${teamThreadId}:${projectLeadThreadId}:${memberThreadId}:queue:Add a regression test.`,
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a task's untrusted input flags when it is reopened", () => {
    const { followUps, layer } = harness({ taskUntrusted: true });
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      yield* service.updateTask(scope(), { action: "reopen", taskId: memberTaskId });
      assert.deepEqual(followUps, [
        { parentThreadId: projectLeadThreadId, unattended: true, untrusted: true },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses to reassign untrusted work to a member that is not unattended", () => {
    const { calls, layer } = harness({ taskUntrusted: true });
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const refused = yield* service
        .updateTask(scope(), { action: "reassign", taskId: memberTaskId, member: "research" })
        .pipe(Effect.flip);
      assert.equal(refused.code, "capability_denied");
      assert.isEmpty(calls);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses to reassign to an external member and cancels nothing", () => {
    const { calls, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const refused = yield* service
        .updateTask(scope(), { action: "reassign", taskId: memberTaskId, member: "grok" })
        .pipe(Effect.flip);
      assert.equal(refused.code, "invalid_request");
      assert.isEmpty(calls);
    }).pipe(Effect.provide(layer));
  });

  it.effect("lets a project lead cancel its task through task_cancel", () => {
    const { calls, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const result = yield* service.updateTask(scope(projectLeadThreadId), {
        action: "cancel",
        taskId: memberTaskId,
      });
      assert.deepEqual(result, {
        action: "cancel",
        task: { taskId: memberTaskId, status: "cancel_requested" },
      });
      assert.deepEqual(calls, [
        `cancel:${projectLeadThreadId}:${projectLeadThreadId}:${memberTaskId}`,
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses a project lead's task outside its project", () => {
    const { calls, layer } = harness({ taskProjectId: leadProjectId });
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const refused = yield* service
        .updateTask(scope(projectLeadThreadId), {
          action: "cancel",
          taskId: memberTaskId,
        })
        .pipe(Effect.flip);
      assert.equal(refused.code, "task_not_found");
      assert.isEmpty(calls);
    }).pipe(Effect.provide(layer));
  });

  it.effect("posts decisions as retryable notes in the Team thread", () => {
    const { dispatched, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const input = {
        action: "decision" as const,
        text: "Keep the login timeout at 30 seconds.",
        clientRequestId: "decision-1",
      };
      const first = yield* service.updateTask(scope(projectLeadThreadId), input);
      const retry = yield* service.updateTask(scope(projectLeadThreadId), input);
      assert.deepEqual(first, retry);
      assert.deepEqual(dispatched[0], dispatched[1]);
      assert.include(dispatched[0], {
        type: "message.post",
        threadId: teamThreadId,
        text: input.text,
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { caller: scope(helperThreadId), code: "capability_denied" },
    { caller: scope(memberThreadId), code: "capability_denied" },
    { caller: { ...scope(), thread: undefined }, code: "thread_credential_required" },
    { caller: { ...scope(), capabilities: new Set<never>() }, code: "capability_denied" },
    {
      caller: {
        ...scope(),
        thread: { ...scope().thread!, providerInstanceId: ProviderInstanceId.make("codex") },
      },
      code: "capability_denied",
    },
  ])("refuses team actions without Lead authority ($code)", ({ caller, code }) => {
    const { calls, layer } = harness({});
    return Effect.gen(function* () {
      const service = yield* TeamHandoffService.TeamHandoffService;
      const refused = yield* service
        .updateTask(caller, {
          action: "cancel",
          taskId: memberTaskId,
        })
        .pipe(Effect.flip);
      assert.equal(refused.code, code);
      assert.deepEqual(calls, []);
    }).pipe(Effect.provide(layer));
  });
});
