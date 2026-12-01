import {
  CommandId,
  EnvironmentId,
  NodeId,
  OrchestrationDispatchCommandError,
  OrchestratorMcpFailure,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type TeamSettings,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { selectTeamTarget } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RunAdmission from "../autonomy/RunAdmission.ts";
import { runProvenance } from "../autonomy/runProvenance.ts";
import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import { type McpInvocationScope, requireThreadScope } from "../mcp/McpInvocationContext.ts";
import { dispatchFailure, unavailable } from "../mcp/threadAccess.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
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

export const TeamAssignedTask = Schema.Struct({
  member: Schema.String,
  taskId: NodeId,
  childThreadId: Schema.NullOr(ThreadId),
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  fellBackFrom: Schema.optionalKey(
    Schema.Struct({
      providerInstanceId: ProviderInstanceId,
      model: Schema.String,
      environmentId: Schema.optionalKey(EnvironmentId),
    }),
  ),
});
export type TeamAssignedTask = typeof TeamAssignedTask.Type;

export const TeamAssignResult = Schema.Struct({ tasks: Schema.Array(TeamAssignedTask) });
export type TeamAssignResult = typeof TeamAssignResult.Type;

export class TeamHandoffService extends Context.Service<
  TeamHandoffService,
  {
    /** One delegated task per assignment, from the Lead's active run in the Team thread. */
    readonly assign: (
      scope: McpInvocationScope,
      input: TeamAssignInput,
    ) => Effect.Effect<TeamAssignResult, OrchestratorMcpFailure>;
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

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  const admission = yield* RunAdmission.RunAdmission;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const teamService = yield* TeamService.TeamService;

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
    thread: OrchestrationV2AppThread,
    instanceId: ProviderInstanceId,
  ) {
    const teamThreadId = team.threadId;
    const refused = failure(
      "capability_denied",
      "Only the Lead in the Team thread, or a project lead it started, can assign work to the team.",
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

  const assign: TeamHandoffService["Service"]["assign"] = Effect.fn("TeamHandoffService.assign")(
    function* (callerScope, input) {
      if (!callerScope.capabilities.has("orchestration")) {
        return yield* failure(
          "capability_denied",
          "This MCP credential does not grant orchestration capabilities.",
        );
      }
      const scope = yield* requireThreadScope(callerScope, "t3_team_assign");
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
          "Assigning work requires an active run owned by this MCP provider session.",
        );
      }
      const parentNodeId = parentRun.rootNodeId;
      const provenance = yield* runProvenance(scope.thread.threadId, parentRun).pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Effect.mapError(unavailable),
      );
      const leadProvenance =
        caller.kind === "project-lead"
          ? yield* runProvenance(ThreadId.make(team.threadId), caller.leadRun).pipe(
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.mapError(unavailable),
            )
          : undefined;
      const unattended = provenance.unattended || leadProvenance?.unattended === true;
      const untrusted = provenance.untrusted || leadProvenance?.untrusted === true;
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
          if (selected.type === "linked") {
            return yield* failure(
              "provider_unavailable",
              `Team handoffs to linked environment "${selected.label}" are not yet supported. Add an available model on this environment to ${member.label}'s chain.`,
            );
          }
          if (selected.type !== "selected") {
            if (blocked.size === localTargets.length && admissionMessage !== undefined) {
              return yield* failure("provider_unavailable", admissionMessage);
            }
            return yield* failure(
              "provider_unavailable",
              `${member.label} has no model with usage left${selected.nextResetAt === undefined ? "" : ` until ${selected.nextResetAt}`}.`,
            );
          }
          const target = providers.find(
            (provider) => provider.instanceId === selected.selection.instanceId,
          );
          const runtimeMode = yield* resolveRuntimeMode(parent.thread.runtimeMode, undefined, {
            modelSelection: selected.selection,
            supportedRuntimeModes: target?.supportedRuntimeModes,
          });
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
          const workspaceStrategy =
            assignment.isolation === "worktree" && !(yield* threads.hasReceipt(commandId))
              ? yield* worktreeBase({
                  projectId,
                  parentProjectId: parent.thread.projectId,
                  parentWorktreePath: parent.thread.worktreePath,
                })
              : undefined;
          const instructions = [
            member.instructions.trim(),
            assignment.asProjectLead === true
              ? TeamService.buildProjectLeadBrief(yield* readRoster, project?.title ?? projectId)
              : "",
          ]
            .filter((part) => part !== "")
            .join("\n\n");
          return {
            member,
            projectId,
            selected,
            command: {
              type: "delegated_task.request" as const,
              createdBy: "agent" as const,
              creationSource: "mcp" as const,
              commandId,
              parentThreadId: scope.thread.threadId,
              parentRunId: parentRun.id,
              parentNodeId,
              task:
                instructions.length === 0
                  ? assignment.task
                  : `${instructions}\n\n${assignment.task}`,
              ...(assignment.title === undefined ? {} : { title: assignment.title }),
              modelSelection: selected.selection,
              runtimeMode,
              interactionMode: parent.thread.interactionMode,
              ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
              completionWake: "always" as const,
              ...(untrusted ? { untrusted: true as const } : {}),
              ...(unattended ? { unattended: true as const } : {}),
              ...(projectId === parent.thread.projectId ? {} : { projectId }),
              team: {
                memberId: member.id,
                role: member.role,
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
              },
            },
          };
        }),
      );

      const tasks = yield* Effect.forEach(planned, ({ member, projectId, selected, command }) =>
        ThreadLaunchService.requestDelegatedTask(command).pipe(
          Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          Effect.provideService(ThreadLaunchService.ThreadLaunchService, threadLaunch),
          Effect.mapError((error) =>
            error._tag === "DelegatedTaskNotProjectedError"
              ? failure("orchestration_error", error.message)
              : dispatchFailure(error),
          ),
          Effect.map(({ taskId, childThreadId }): TeamAssignedTask => ({
            member: member.id,
            taskId,
            childThreadId,
            projectId,
            providerInstanceId: selected.selection.instanceId,
            model: selected.selection.model,
            ...(selected.fellBackFrom === undefined
              ? {}
              : {
                  fellBackFrom: {
                    providerInstanceId: selected.fellBackFrom.instanceId,
                    model: selected.fellBackFrom.model,
                    ...(selected.fellBackFrom.environmentId === undefined
                      ? {}
                      : { environmentId: selected.fellBackFrom.environmentId }),
                  },
                }),
          })),
        ),
      );
      return { tasks };
    },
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

  return TeamHandoffService.of({ assign, createTeamThread });
});

export const layer = Layer.effect(TeamHandoffService, make);
