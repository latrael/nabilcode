import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  OrchestrationDispatchCommandError,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
  OrchestratorMcpTaskCancelResult,
  OrchestratorMcpThreadSendResult,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type TeamSettings,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { selectTeamTarget } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RunAdmission from "../autonomy/RunAdmission.ts";
import { type RunProvenance, runProvenance } from "../autonomy/runProvenance.ts";
import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import { type McpInvocationScope, requireThreadScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import { dispatchFailure, unavailable } from "../mcp/threadAccess.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { TEAM_DECISION_MESSAGE_PREFIX } from "./TeamLedger.ts";
import { externalHandoff } from "../gmail/gmailMessages.ts";
import * as TeamService from "./TeamService.ts";

export const TeamAssignment = Schema.Struct({
  member: TrimmedNonEmptyString,
  task: TrimmedNonEmptyString,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  projectId: Schema.optionalKey(ProjectId),
  isolation: Schema.optionalKey(Schema.Literals(["shared", "worktree"])),
  asProjectLead: Schema.optionalKey(Schema.Boolean),
});
export type TeamAssignment = typeof TeamAssignment.Type;

export const TeamAssignInput = Schema.Struct({
  assignments: Schema.NonEmptyArray(TeamAssignment).check(Schema.isMaxLength(20)),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type TeamAssignInput = typeof TeamAssignInput.Type;

const TeamAssignedFallback = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  environmentId: Schema.optionalKey(EnvironmentId),
});

export const TeamAssignedTask = Schema.Struct({
  member: Schema.String,
  taskId: NodeId,
  /** Null for a task on a linked environment. */
  childThreadId: Schema.NullOr(ThreadId),
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  /** The linked environment the task runs on; absent for one here. */
  environmentId: Schema.optionalKey(EnvironmentId),
  /** Why a linked environment did not start the task. Assign again with a new request id to fall back. */
  error: Schema.optionalKey(Schema.String),
  fellBackFrom: Schema.optionalKey(TeamAssignedFallback),
});
export type TeamAssignedTask = typeof TeamAssignedTask.Type;

export const TeamAssignResult = Schema.Struct({ tasks: Schema.Array(TeamAssignedTask) });
export type TeamAssignResult = typeof TeamAssignResult.Type;

export const TeamTaskInput = Schema.Struct({
  action: Schema.Literals(["reassign", "reopen", "cancel", "decision"]),
  taskId: Schema.optionalKey(NodeId),
  member: Schema.optionalKey(TrimmedNonEmptyString),
  text: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
  clientRequestId: Schema.optionalKey(OrchestratorMcpClientRequestId),
});

export const TeamTaskResult = Schema.Union([
  Schema.Struct({ action: Schema.Literal("decision"), messageId: MessageId }),
  Schema.Struct({ action: Schema.Literal("reassign"), task: TeamAssignedTask }),
  Schema.Struct({ action: Schema.Literal("reopen"), followUp: OrchestratorMcpThreadSendResult }),
  Schema.Struct({ action: Schema.Literal("cancel"), task: OrchestratorMcpTaskCancelResult }),
]);

interface TeamReplacement {
  readonly taskId: NodeId;
  readonly provenance: RunProvenance;
  readonly cancel: Effect.Effect<unknown, OrchestratorMcpFailure>;
}

export class TeamHandoffService extends Context.Service<
  TeamHandoffService,
  {
    /** One delegated task per assignment, from the Lead's active run in the Team thread. */
    readonly assign: (
      scope: McpInvocationScope,
      input: TeamAssignInput,
    ) => Effect.Effect<TeamAssignResult, OrchestratorMcpFailure>;
    readonly updateTask: (
      scope: McpInvocationScope,
      input: typeof TeamTaskInput.Type,
    ) => Effect.Effect<
      typeof TeamTaskResult.Type,
      OrchestratorMcpFailure,
      OrchestratorMcpService.OrchestratorMcpService | ProjectionStoreV2.ProjectionStoreV2
    >;
    /** A General channel running the Lead in full access, stored as the Team thread. */
    readonly createTeamThread: Effect.Effect<
      { readonly threadId: ThreadId },
      OrchestrationDispatchCommandError
    >;
  }
>()("t3/team/TeamHandoffService") {}

const failure = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

const stablePart = (value: string) => encodeURIComponent(value);

const assignedFallback = (
  fallback:
    | {
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
        readonly environmentId?: EnvironmentId;
      }
    | undefined,
): Pick<TeamAssignedTask, "fellBackFrom"> =>
  fallback === undefined
    ? {}
    : {
        fellBackFrom: {
          providerInstanceId: fallback.instanceId,
          model: fallback.model,
          ...(fallback.environmentId === undefined
            ? {}
            : { environmentId: fallback.environmentId }),
        },
      };

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  const admission = yield* RunAdmission.RunAdmission;
  const taskActions = yield* KeyedLock.make<NodeId>();
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const teamService = yield* TeamService.TeamService;
  const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;

  const readSettings = settings.getSettings.pipe(Effect.mapError(unavailable));
  const records = threads.getThreadRecords;

  const readRoster = teamService.roster.pipe(Effect.mapError(unavailable));

  /**
   * The Team thread's Lead, or a project lead it started. The chain is read from the task
   * rows, so a member two levels down can never assign, whatever its prompt says. In the Team
   * thread only a run on one of the Lead's models counts, so an @mentioned member cannot assign.
   */
  const resolveCaller = Effect.fn("TeamHandoffService.resolveCaller")(function* (
    team: TeamSettings,
    thread: Pick<OrchestrationV2AppThread, "id" | "lineage">,
    instanceId: ProviderInstanceId,
  ) {
    const teamThreadId = team.threadId;
    const refused = failure(
      "capability_denied",
      "Only the Lead in the Team thread, or a project lead it started, can manage team work.",
    );
    if (teamThreadId !== "" && thread.id === teamThreadId) {
      const lead = team.members.find((member) => member.role === "lead");
      return lead?.chain.some((target) => target.instanceId === instanceId) === true
        ? ({ kind: "lead" } as const)
        : yield* refused;
    }
    if (
      teamThreadId === "" ||
      thread.lineage.relationshipToParent !== "subagent" ||
      thread.lineage.parentThreadId !== teamThreadId
    ) {
      return yield* refused;
    }
    const leadThreadId = ThreadId.make(teamThreadId);
    const { subagents } = yield* records(leadThreadId, ["subagents"], {
      subagentChildThreadIds: [thread.id],
    }).pipe(Effect.mapError(unavailable));
    const task = subagents.find((candidate) => candidate.childThreadId === thread.id);
    if (task?.team?.projectLead !== true || task.runId === null) return yield* refused;
    const { runs } = yield* records(leadThreadId, ["runs"], { runIds: [task.runId] }).pipe(
      Effect.mapError(unavailable),
    );
    const leadRun = runs[0];
    if (leadRun === undefined) return yield* refused;
    return { kind: "project-lead", leadRun } as const;
  });

  const worktreeBase = Effect.fn("TeamHandoffService.worktreeBase")(function* (input: {
    readonly projectId: ProjectId;
    readonly parentProjectId: ProjectId;
    readonly parentWorktreePath: string | null;
  }) {
    if (yield* threadLaunch.isNonGitProject(input.projectId)) return undefined;
    const project = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) {
      return yield* failure("invalid_request", `Project ${input.projectId} was not found.`);
    }
    const workspaceRoot = project.value.workspaceRoot;
    // A member in the Lead's own project starts from the Lead's checkout.
    const cwd =
      input.projectId === input.parentProjectId && input.parentWorktreePath !== null
        ? input.parentWorktreePath
        : workspaceRoot;
    const base = yield* git
      .resolveCommit({ cwd, revision: "HEAD" })
      .pipe(
        Effect.mapError(() =>
          failure("invalid_request", `Unable to resolve HEAD in ${cwd} for a worktree.`),
        ),
      );
    if (cwd !== workspaceRoot) {
      yield* git
        .resolveCommit({ cwd: workspaceRoot, revision: base.commitSha })
        .pipe(
          Effect.mapError(() =>
            failure(
              "invalid_request",
              `Project "${project.value.title}" does not contain the Lead's checkout commit. Use isolation "shared".`,
            ),
          ),
        );
    }
    return { type: "worktree" as const, baseRef: base.commitSha, startFromOrigin: false };
  });

  const authorize = Effect.fn("TeamHandoffService.authorize")(function* (
    callerScope: McpInvocationScope,
    operation: string,
  ) {
    if (!callerScope.capabilities.has("orchestration")) {
      return yield* failure(
        "capability_denied",
        "This MCP credential does not grant orchestration capabilities.",
      );
    }
    const scope = yield* requireThreadScope(callerScope, operation);
    const current = yield* readSettings;
    const { team } = current;
    const parent = yield* records(scope.thread.threadId, ["runs"], {
      runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
    }).pipe(Effect.mapError(unavailable));
    const caller = yield* resolveCaller(team, parent.thread, scope.thread.providerInstanceId);
    const parentRun = parent.runs
      .filter(ThreadManagementService.isActiveRun)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    if (
      parentRun === undefined ||
      parentRun.rootNodeId === null ||
      parentRun.providerInstanceId !== scope.thread.providerInstanceId
    ) {
      return yield* failure(
        "parent_not_active",
        "Managing team work requires an active run owned by this MCP provider session.",
      );
    }
    return { scope, current, parent, caller, parentRun, parentNodeId: parentRun.rootNodeId };
  });

  const provenanceFor = Effect.fn("TeamHandoffService.provenanceFor")(function* ({
    scope,
    current,
    caller,
    parentRun,
  }: Effect.Success<ReturnType<typeof authorize>>) {
    const provenance = yield* runProvenance(scope.thread.threadId, parentRun).pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
    );
    const leadProvenance =
      caller.kind === "project-lead"
        ? yield* runProvenance(ThreadId.make(current.team.threadId), caller.leadRun).pipe(
            Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          )
        : undefined;
    return {
      unattended: provenance.unattended || leadProvenance?.unattended === true,
      untrusted: provenance.untrusted || leadProvenance?.untrusted === true,
    };
  }, Effect.mapError(unavailable));

  /** What the task's own runs were started from, so a reopened or reassigned task stays as guarded. */
  const taskProvenance = Effect.fn("TeamHandoffService.taskProvenance")(function* (
    childThreadId: ThreadId,
  ) {
    const { runs } = yield* records(childThreadId, ["runs"]);
    let unattended = false;
    let untrusted = false;
    for (const run of runs) {
      const provenance = yield* runProvenance(childThreadId, run).pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      );
      unattended ||= provenance.unattended;
      untrusted ||= provenance.untrusted;
    }
    return runs.length === 0
      ? ({ unattended: true, untrusted: true } satisfies RunProvenance)
      : ({ unattended, untrusted } satisfies RunProvenance);
  }, Effect.mapError(unavailable));

  const assign: (
    scope: McpInvocationScope,
    input: TeamAssignInput,
    replacement?: TeamReplacement,
  ) => Effect.Effect<TeamAssignResult, OrchestratorMcpFailure> = Effect.fn(
    "TeamHandoffService.assign",
  )(function* (callerScope, input, replacement) {
    const authorization = yield* authorize(callerScope, "t3_team_assign");
    const { scope, current, parent, caller, parentRun, parentNodeId } = authorization;
    const { team } = current;
    const caught = yield* provenanceFor(authorization);
    const unattended = caught.unattended || replacement?.provenance.unattended === true;
    const untrusted = caught.untrusted || replacement?.provenance.untrusted === true;
    const providers = yield* registry.getProviders;
    const assignedMembers = new Set(input.assignments.map(({ member }) => member));
    const locationOptions = yield* teamService.locations(
      team.members.filter((member) => assignedMembers.has(member.id)),
    );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const requestKey = input.clientRequestId ?? (yield* random.uuidV4());

    // Check every assignment before any work starts, so a refusal starts none of it.
    const planned = yield* Effect.forEach(input.assignments, (assignment, index) =>
      Effect.gen(function* () {
        const member = team.members.find((candidate) => candidate.id === assignment.member);
        if (member === undefined) {
          return yield* failure(
            "invalid_request",
            `No team member "${assignment.member}". Members: ${team.members.map((entry) => entry.id).join(", ") || "none"}.`,
          );
        }
        if (member.role === "external") {
          return yield* failure(
            "invalid_request",
            `${member.label} runs outside T3. To hand it work, ${externalHandoff(member.id, current.gmail.account)}.`,
          );
        }
        if (caller.kind === "project-lead") {
          if (assignment.asProjectLead === true) {
            return yield* failure(
              "capability_denied",
              "A project lead's members cannot lead teams of their own.",
            );
          }
          if (
            assignment.projectId !== undefined &&
            assignment.projectId !== parent.thread.projectId
          ) {
            return yield* failure(
              "capability_denied",
              "A project lead assigns work only in its own project.",
            );
          }
        }
        if (assignment.asProjectLead === true) {
          if (assignment.projectId === undefined) {
            return yield* failure("invalid_request", "A project lead needs a projectId.");
          }
          if (member.role !== "lead") {
            return yield* failure(
              "invalid_request",
              `${member.label} is not a lead, so it cannot run a project team.`,
            );
          }
        }
        if (unattended && !member.unattended) {
          return yield* failure(
            "capability_denied",
            `${member.label} only takes work while you are there; this turn started on its own. Pick a member marked unattended.`,
          );
        }
        const projectId = assignment.projectId ?? parent.thread.projectId;
        const project =
          assignment.projectId === undefined || assignment.projectId === parent.thread.projectId
            ? undefined
            : yield* projects.getById(assignment.projectId).pipe(
                Effect.mapError(unavailable),
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.fail(
                        failure(
                          "invalid_request",
                          `Project ${assignment.projectId} was not found.`,
                        ),
                      ),
                    onSome: Effect.succeed,
                  }),
                ),
              );
        const commandId = CommandId.make(
          [
            "command",
            "mcp",
            stablePart(scope.requestNamespace),
            "team-assign",
            stablePart(requestKey),
            String(index),
          ].join(":"),
        );
        const replaying = yield* threads.hasReceipt(commandId);
        // A retry of a handoff to a linked environment resumes the destination it recorded,
        // whatever is reachable now, so it never starts a second copy on a fallback.
        if (replaying) {
          const { subagents } = yield* records(scope.thread.threadId, ["subagents"], {
            subagentIds: [IdAllocator.derive.delegatedTaskNode({ commandId })],
          }).pipe(Effect.mapError(unavailable));
          const recorded = subagents[0];
          if (recorded?.remoteChild !== undefined) {
            return {
              kind: "linked" as const,
              member,
              projectId,
              commandId,
              input: {
                commandId,
                parentRunId: parentRun.id,
                parentNodeId,
                projectId,
                task: recorded.prompt,
                environmentId: recorded.remoteChild.environmentId,
                label: recorded.remoteChild.label,
                modelSelection: recorded.modelSelection ?? {
                  instanceId: recorded.providerInstanceId,
                  model: recorded.model ?? "",
                },
                team: recorded.team ?? { memberId: member.id },
              } satisfies RemoteDelegation.RemoteHandoffInput,
            };
          }
        }
        const blocked = new Set<(typeof member.chain)[number]>();
        const localTargets = member.chain.filter(
          ({ environmentId }) =>
            environmentId === undefined || environmentId === locationOptions.environmentId,
        );
        let admissionMessage: string | undefined;
        if (unattended) {
          for (const modelSelection of localTargets) {
            const eligible = yield* admission
              .check({ modelSelection, role: member.role })
              .pipe(Effect.result);
            if (eligible._tag === "Failure") {
              if (eligible.failure._tag !== "RunAdmissionBlocked") {
                return yield* failure("orchestration_error", eligible.failure.message);
              }
              blocked.add(modelSelection);
              admissionMessage ??= eligible.failure.message;
            }
          }
        }
        const selected = selectTeamTarget(
          member,
          providers.map((provider) =>
            resolveProjectProviderInstanceEnabled(current, projectId, provider.instanceId)
              ? provider
              : { ...provider, enabled: false },
          ),
          now,
          {
            thresholdPercent: team.reservePercent,
            ...locationOptions,
            eligible: (selection) => !blocked.has(selection),
          },
        );
        if (selected.type === "unavailable") {
          if (blocked.size === localTargets.length && admissionMessage !== undefined) {
            return yield* failure("provider_unavailable", admissionMessage);
          }
          return yield* failure(
            "provider_unavailable",
            `${member.label} has no model with usage left${selected.nextResetAt === undefined ? "" : ` until ${selected.nextResetAt}`}.`,
          );
        }
        if (selected.type === "linked") {
          const where = `${member.label}'s next model is on ${selected.label}`;
          if (assignment.asProjectLead === true) {
            return yield* failure(
              "invalid_request",
              `${where}, and a project lead runs on this environment.`,
            );
          }
          if (assignment.isolation === "worktree") {
            return yield* failure(
              "invalid_request",
              `${where}, where a task runs in that project's checkout. Use isolation "shared".`,
            );
          }
          if (
            (untrusted || unattended) &&
            !(yield* remoteDelegation.guardsLaunches(scope, selected.selection.environmentId))
          ) {
            return yield* failure(
              "capability_denied",
              `${where}, which runs a nabilcode version that cannot keep this work marked ${untrusted ? "untrusted" : "unattended"}. Update nabilcode there, or assign a member with a model on this environment.`,
            );
          }
        }
        const instructions = [
          member.instructions.trim(),
          assignment.asProjectLead === true
            ? TeamService.buildProjectLeadBrief(yield* readRoster, project?.title ?? projectId)
            : "",
        ]
          .filter((part) => part !== "")
          .join("\n\n");
        const task =
          instructions.length === 0 ? assignment.task : `${instructions}\n\n${assignment.task}`;
        const teamTask = {
          memberId: member.id,
          role: member.role,
          assignmentOffset: instructions === "" ? 0 : instructions.length + 2,
          ...(assignment.isolation === undefined ? {} : { isolation: assignment.isolation }),
          ...(replacement === undefined ? {} : { reassignedFrom: replacement.taskId }),
          ...(assignment.asProjectLead === true ? { projectLead: true as const } : {}),
          ...(selected.fellBackFrom === undefined
            ? {}
            : {
                fallbackFrom: {
                  instanceId: selected.fellBackFrom.instanceId,
                  model: selected.fellBackFrom.model,
                  ...(selected.fellBackFrom.environmentId === undefined
                    ? {}
                    : { environmentId: selected.fellBackFrom.environmentId }),
                },
              }),
        };
        if (selected.type === "linked") {
          const { environmentId, ...modelSelection } = selected.selection;
          return {
            kind: "linked" as const,
            member,
            projectId,
            commandId,
            input: {
              commandId,
              parentRunId: parentRun.id,
              parentNodeId,
              projectId,
              task,
              ...(assignment.title === undefined ? {} : { title: assignment.title }),
              environmentId,
              label: selected.label,
              modelSelection,
              team: {
                ...teamTask,
                ...(untrusted ? { untrusted: true as const } : {}),
                ...(unattended ? { unattended: true as const } : {}),
              },
            } satisfies RemoteDelegation.RemoteHandoffInput,
          };
        }
        const target = providers.find(
          (provider) => provider.instanceId === selected.selection.instanceId,
        );
        const runtimeMode = yield* resolveRuntimeMode(parent.thread.runtimeMode, undefined, {
          modelSelection: selected.selection,
          supportedRuntimeModes: target?.supportedRuntimeModes,
        });
        const workspaceStrategy =
          assignment.isolation === "worktree" && !replaying
            ? yield* worktreeBase({
                projectId,
                parentProjectId: parent.thread.projectId,
                parentWorktreePath: parent.thread.worktreePath,
              })
            : undefined;
        return {
          kind: "local" as const,
          member,
          projectId,
          commandId,
          selected,
          command: {
            type: "delegated_task.request" as const,
            createdBy: "agent" as const,
            creationSource: "mcp" as const,
            commandId,
            parentThreadId: scope.thread.threadId,
            parentRunId: parentRun.id,
            parentNodeId,
            task,
            ...(assignment.title === undefined ? {} : { title: assignment.title }),
            modelSelection: selected.selection,
            runtimeMode,
            interactionMode: parent.thread.interactionMode,
            ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
            completionWake: "always" as const,
            ...(untrusted ? { untrusted: true as const } : {}),
            ...(unattended ? { unattended: true as const } : {}),
            ...(projectId === parent.thread.projectId ? {} : { projectId }),
            team: teamTask,
          },
        };
      }),
    );

    if (replacement !== undefined && !(yield* threads.hasReceipt(planned[0]!.commandId))) {
      yield* replacement.cancel;
    }
    const tasks = yield* Effect.forEach(
      planned,
      (plan): Effect.Effect<TeamAssignedTask, OrchestratorMcpFailure> =>
        plan.kind === "linked"
          ? remoteDelegation.handoff(scope, plan.input).pipe(
              Effect.map((task) => ({
                member: plan.member.id,
                taskId: task.id,
                childThreadId: null,
                projectId: plan.projectId,
                providerInstanceId: task.providerInstanceId,
                model: task.modelSelection?.model ?? task.model ?? plan.input.modelSelection.model,
                environmentId: plan.input.environmentId,
                ...(task.status === "failed" && task.result !== null ? { error: task.result } : {}),
                ...assignedFallback(task.team?.fallbackFrom),
              })),
            )
          : ThreadLaunchService.requestDelegatedTask(plan.command).pipe(
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.provideService(ThreadLaunchService.ThreadLaunchService, threadLaunch),
              Effect.mapError((error) =>
                error._tag === "DelegatedTaskNotProjectedError"
                  ? failure("orchestration_error", error.message)
                  : dispatchFailure(error),
              ),
              Effect.map(({ taskId, childThreadId }) => ({
                member: plan.member.id,
                taskId,
                childThreadId,
                projectId: plan.projectId,
                providerInstanceId: plan.selected.selection.instanceId,
                model: plan.selected.selection.model,
                ...assignedFallback(plan.selected.fellBackFrom),
              })),
            ),
    );
    return { tasks };
  });

  const updateTask: TeamHandoffService["Service"]["updateTask"] = Effect.fn(
    "TeamHandoffService.updateTask",
  )(
    function* (callerScope, input) {
      const authorization = yield* authorize(callerScope, "t3_team_task");
      const { scope, current, parent, caller } = authorization;
      const { team } = current;
      const requestId = input.clientRequestId ?? (yield* random.uuidV4());
      if (input.action === "decision") {
        if (input.text === undefined)
          return yield* failure("invalid_request", "Pass decision text.");
        const key = `${stablePart(scope.requestNamespace)}:${stablePart(requestId)}`;
        const messageId = MessageId.make(`${TEAM_DECISION_MESSAGE_PREFIX}${key}`);
        yield* threads
          .dispatch({
            type: "message.post",
            commandId: CommandId.make(`command:team-decision:${key}`),
            threadId: ThreadId.make(team.threadId),
            messageId,
            text: input.text,
            attachments: [],
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { action: input.action, messageId };
      }

      if (input.taskId === undefined) return yield* failure("invalid_request", "Pass a taskId.");
      const store = yield* ProjectionStoreV2.ProjectionStoreV2;
      const task = yield* store.getSubagent(input.taskId).pipe(Effect.mapError(unavailable));
      const notFound = failure("task_not_found", "That task is outside your team ledger.");
      if (
        task?.team === undefined ||
        task.origin !== "app_owned" ||
        (task.childThreadId === null && task.remoteChild === undefined)
      ) {
        return yield* notFound;
      }
      const { childThreadId } = task;
      /** A linked task's guards travel with its record; a local one's on its child's messages. */
      const originalProvenance =
        childThreadId === null
          ? Effect.succeed({
              unattended: task.team.unattended === true,
              untrusted: task.team.untrusted === true,
            } satisfies RunProvenance)
          : taskProvenance(childThreadId);
      const owner =
        task.threadId === parent.thread.id
          ? parent.thread
          : yield* store.getThreadShell(task.threadId).pipe(Effect.mapError(unavailable));
      if (owner === null || owner.deletedAt !== null) return yield* notFound;
      const projectId = task.projectId ?? owner.projectId;
      if (caller.kind === "project-lead") {
        if (task.threadId !== parent.thread.id || projectId !== parent.thread.projectId) {
          return yield* notFound;
        }
      } else if (owner.id !== scope.thread.threadId) {
        yield* resolveCaller(team, owner, scope.thread.providerInstanceId).pipe(
          Effect.catchTags({
            OrchestratorMcpFailure: (error) =>
              Effect.fail(error.code === "capability_denied" ? notFound : error),
          }),
        );
      }

      const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
      const actionKey = `team:${input.action}:${stablePart(task.id)}:${stablePart(requestId)}`;
      const member = team.members.find((entry) => entry.id === task.team?.memberId);
      const previousInstructions = member?.instructions.trim();
      const assignmentOffset =
        task.team.assignmentOffset ??
        (previousInstructions && task.prompt.startsWith(`${previousInstructions}\n\n`)
          ? previousInstructions.length + 2
          : 0);
      const assignmentText = task.prompt.slice(assignmentOffset);
      if (input.action === "reopen") {
        if (childThreadId === null) {
          return yield* failure(
            "invalid_request",
            `This task ran on ${task.remoteChild?.label ?? "a linked environment"}. Reassign it, or follow up in its thread there.`,
          );
        }
        if (task.result === null || task.completedAt === null) {
          return yield* failure(
            "invalid_request",
            "Wait for the task to finish before reopening it.",
          );
        }
        const caught = yield* provenanceFor(authorization);
        const original = yield* taskProvenance(childThreadId);
        const provenance = {
          unattended: caught.unattended || original.unattended,
          untrusted: caught.untrusted || original.untrusted,
        };
        if (provenance.unattended && member?.unattended !== true) {
          return yield* failure("capability_denied", "This member does not take unattended work.");
        }
        const followUp = yield* orchestrator.sendToThread(
          scope,
          {
            threadId: childThreadId,
            message: input.text ?? assignmentText,
            mode: "queue",
            clientRequestId: actionKey,
          },
          { parentThreadId: task.threadId, ...provenance },
        );
        return { action: input.action, followUp };
      }
      const cancel = orchestrator.cancelTask(scope, {
        taskId: task.id,
        taskParentThreadId: task.threadId,
        clientRequestId: actionKey,
        ...(input.action === "reassign" ? { reason: "Reassigned by the team lead" } : {}),
      });
      if (input.action === "cancel") return { action: input.action, task: yield* cancel };

      if (input.member === undefined || input.member === task.team.memberId) {
        return yield* failure("invalid_request", "Pass a different roster member to reassign to.");
      }
      const { member: replacementMember } = input;
      const sourceThreads = new Set([task.threadId, ThreadId.make(team.threadId)]);
      for (const threadId of sourceThreads) {
        const { subagents } = yield* records(threadId, ["subagents"], {
          subagentReassignedFrom: task.id,
        }).pipe(Effect.mapError(unavailable));
        const existing = subagents.find((entry) => entry.team?.reassignedFrom === task.id);
        if (existing?.team === undefined) continue;
        if (existing.team.memberId !== replacementMember) {
          return yield* failure(
            "invalid_request",
            `This task was reassigned to ${existing.team.memberId}. Use taskId ${existing.id}.`,
          );
        }
        return {
          action: input.action,
          task: {
            member: existing.team.memberId,
            taskId: existing.id,
            childThreadId: existing.childThreadId,
            projectId,
            providerInstanceId: existing.providerInstanceId,
            model: existing.modelSelection?.model ?? existing.model ?? "",
            ...(existing.remoteChild === undefined
              ? {}
              : { environmentId: existing.remoteChild.environmentId }),
            ...assignedFallback(existing.team.fallbackFrom),
          },
        };
      }
      const child =
        task.team.isolation === undefined && childThreadId !== null
          ? yield* store.getThreadShell(childThreadId).pipe(Effect.mapError(unavailable))
          : null;
      const { tasks } = yield* assign(
        scope,
        {
          clientRequestId: actionKey,
          assignments: [
            {
              member: replacementMember,
              task: assignmentText,
              projectId,
              ...(task.title === null ? {} : { title: task.title }),
              isolation: task.team.isolation ?? (child?.worktreePath ? "worktree" : "shared"),
            },
          ],
        },
        { taskId: task.id, cancel, provenance: yield* originalProvenance },
      );
      return { action: input.action, task: tasks[0]! };
    },
    (effect, _scope, input) =>
      input.taskId === undefined ? effect : taskActions.withLock(input.taskId, effect),
  );

  const createTeamThread: TeamHandoffService["Service"]["createTeamThread"] = Effect.gen(
    function* () {
      const fail = (message: string, cause?: unknown) =>
        new OrchestrationDispatchCommandError({
          message,
          ...(cause === undefined ? {} : { cause }),
        });
      const { team } = yield* settings.getSettings.pipe(
        Effect.mapError((cause) => fail("Unable to read settings.", cause)),
      );
      if (team.threadId !== "") {
        const threadId = ThreadId.make(team.threadId);
        const existing = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (existing !== null && existing.deletedAt === null) return { threadId };
      }
      const lead = team.members.find((member) => member.role === "lead");
      if (lead === undefined) return yield* fail("Add a Lead to the team first.");
      const { environmentId } = yield* teamService.locations([]);
      const leadTarget = lead.chain.find(
        (target) => target.environmentId === undefined || target.environmentId === environmentId,
      );
      if (leadTarget === undefined)
        return yield* fail("Add a model on this environment to the Lead.");
      const { projectId } = yield* managedFolders.ensureScratchProject.pipe(
        Effect.mapError((cause) => fail(cause.message, cause)),
      );
      const launched = yield* threadLaunch
        .launch({
          commandId: CommandId.make(`team-thread:${yield* random.uuidV4()}`),
          projectId,
          title: "team",
          modelSelection: leadTarget,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.mapError((cause) => fail(cause.message, cause)));
      yield* settings
        .updateSettings({ team: { threadId: launched.threadId } })
        .pipe(Effect.mapError((cause) => fail("Unable to save the Team thread.", cause)));
      return { threadId: launched.threadId };
    },
  ).pipe(Effect.withSpan("TeamHandoffService.createTeamThread"));

  return TeamHandoffService.of({ assign, updateTask, createTeamThread });
});

export const layer = Layer.effect(TeamHandoffService, make);
