import {
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProviderInstanceId,
  type RunId,
  TeamMemberRole,
  type TeamSettings,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinQuietHours } from "./AutonomyPolicy.ts";

export class RunAdmissionBlocked extends Schema.TaggedError<RunAdmissionBlocked>()(
  "RunAdmissionBlocked",
  {
    reason: Schema.Literals(["quiet-hours", "provider-cap", "role-cap"]),
    providerInstanceId: ProviderInstanceId,
    role: Schema.NullOr(TeamMemberRole),
    maxRuns: Schema.NullOr(Schema.Int),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "quiet-hours":
        return "Quiet hours allow unattended runs only on configured free or local models.";
      case "provider-cap":
        return `Provider ${this.providerInstanceId} reached its daily unattended run limit (${this.maxRuns}).`;
      case "role-cap":
        return `Team role ${this.role} reached its daily unattended run limit (${this.maxRuns}).`;
    }
  }
}

export class RunAdmissionUnavailable extends Schema.TaggedError<RunAdmissionUnavailable>()(
  "RunAdmissionUnavailable",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not verify the unattended run limits.";
  }
}

export const runTeamRole = Effect.fn("RunAdmission.runTeamRole")(function* (
  getRecords: ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
  thread: OrchestrationV2AppThread,
  team: TeamSettings,
) {
  const visited = new Set<string>();
  let current = thread;
  while (!visited.has(current.id)) {
    visited.add(current.id);
    if (current.id === team.threadId) return "lead" as const;
    const { parentThreadId, relationshipToParent } = current.lineage;
    if (parentThreadId === null || relationshipToParent !== "subagent") return null;
    const parent = yield* getRecords(parentThreadId, ["subagents"], {
      subagentChildThreadIds: [current.id],
    });
    const assignment = parent.subagents.find((task) => task.childThreadId === current.id)?.team;
    if (assignment !== undefined) {
      return (
        assignment.role ??
        team.members.find((member) => member.id === assignment.memberId)?.role ??
        null
      );
    }
    current = parent.thread;
  }
  return null;
});

interface RunTarget {
  readonly modelSelection: Pick<ModelSelection, "instanceId" | "model">;
  readonly role: TeamMemberRole | null;
}

export class RunAdmission extends Context.Service<
  RunAdmission,
  {
    readonly check: (
      target: RunTarget,
    ) => Effect.Effect<void, RunAdmissionBlocked | RunAdmissionUnavailable>;
    readonly reserve: (
      target: RunTarget & { readonly runId: RunId },
    ) => Effect.Effect<void, RunAdmissionBlocked | RunAdmissionUnavailable>;
  }
>()("t3/autonomy/RunAdmission") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;

  const policyFor = Effect.fn("RunAdmission.policyFor")(function* (target: RunTarget) {
    const { autonomy } = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new RunAdmissionUnavailable({ cause })),
    );
    const local = yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
    const { hour, minute } = DateTime.toParts(local);
    const { instanceId, model } = target.modelSelection;
    if (
      isWithinQuietHours(autonomy.quietHours, hour * 60 + minute) &&
      !autonomy.quietHoursModels.some(
        (entry) => entry.instanceId === instanceId && entry.model === model,
      )
    ) {
      return yield* new RunAdmissionBlocked({
        reason: "quiet-hours",
        providerInstanceId: instanceId,
        role: target.role,
        maxRuns: null,
      });
    }
    const providerCap = autonomy.dailyProviderRunCaps.reduce(
      (cap, entry) => (entry.instanceId === instanceId ? Math.min(cap, entry.maxRuns) : cap),
      Infinity,
    );
    const roleCap = autonomy.dailyRoleRunCaps.reduce(
      (cap, entry) => (entry.role === target.role ? Math.min(cap, entry.maxRuns) : cap),
      Infinity,
    );
    return { localDay: DateTime.formatIsoDate(local), providerCap, roleCap };
  });

  const enforceCaps = Effect.fn("RunAdmission.enforceCaps")(function* (
    target: RunTarget,
    policy: Effect.Success<ReturnType<typeof policyFor>>,
    runId: RunId | null,
  ) {
    const providerInstanceId = target.modelSelection.instanceId;
    if (Number.isFinite(policy.providerCap)) {
      const [usage] = yield* sql<{ readonly used: number }>`
        SELECT COUNT(*) AS used
        FROM autonomy_run_admissions
        WHERE provider_instance_id = ${providerInstanceId}
          AND local_day = ${policy.localDay}
      `;
      if ((usage?.used ?? 0) >= policy.providerCap) {
        return yield* new RunAdmissionBlocked({
          reason: "provider-cap",
          providerInstanceId,
          role: target.role,
          maxRuns: policy.providerCap,
        });
      }
    }
    if (Number.isFinite(policy.roleCap)) {
      const [usage] = yield* sql<{ readonly used: number; readonly already_counted: number }>`
        SELECT COUNT(DISTINCT run_id) AS used,
               COUNT(CASE WHEN run_id = ${runId} THEN 1 END) AS already_counted
        FROM autonomy_run_admissions
        WHERE role = ${target.role}
          AND local_day = ${policy.localDay}
      `;
      if ((usage?.already_counted ?? 0) === 0 && (usage?.used ?? 0) >= policy.roleCap) {
        return yield* new RunAdmissionBlocked({
          reason: "role-cap",
          providerInstanceId,
          role: target.role,
          maxRuns: policy.roleCap,
        });
      }
    }
  });

  const check: RunAdmission["Service"]["check"] = Effect.fn("RunAdmission.check")(
    function* (target) {
      const policy = yield* policyFor(target);
      yield* enforceCaps(target, policy, null).pipe(
        Effect.catchTags({ SqlError: (cause) => new RunAdmissionUnavailable({ cause }) }),
      );
    },
  );

  const reserve: RunAdmission["Service"]["reserve"] = Effect.fn("RunAdmission.reserve")(
    function* (target) {
      const policy = yield* policyFor(target);
      const { instanceId } = target.modelSelection;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const admission = yield* sql<{ readonly run_id: string }>`
          SELECT run_id FROM autonomy_run_admissions
          WHERE run_id = ${target.runId} AND provider_instance_id = ${instanceId}
        `;
            if (admission.length > 0) return;
            yield* enforceCaps(target, policy, target.runId);
            yield* sql`
          INSERT INTO autonomy_run_admissions (run_id, provider_instance_id, role, local_day)
          VALUES (${target.runId}, ${instanceId}, ${target.role}, ${policy.localDay})
        `;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: (cause) => new RunAdmissionUnavailable({ cause }) }));
    },
  );

  return RunAdmission.of({ check, reserve });
});

export const layer = Layer.effect(RunAdmission, make);
