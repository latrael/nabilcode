import {
  type AutonomyActionKind,
  AutonomyAuditEntry,
  AutonomyAuditError,
  type AutonomyAuditStatus,
  type AutonomyQuietHours,
  type AutonomyResolvedBy,
  type AutonomySnapshot,
  type RunAttemptId,
  type RunId,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderShellApproval } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { activeRun, runProvenanceWith } from "./runProvenance.ts";
import { shellActions } from "./shellActions.ts";

/** Under the 65-minute budget T3 gives its own MCP tools, so the caller hears the answer. */
const APPROVAL_TIMEOUT = Duration.minutes(60);
const RETENTION = Duration.days(90);
const SNAPSHOT_SIZE = 200;

export interface GatedAction {
  readonly kind: AutonomyActionKind;
  /** One line the owner reads before answering, such as `Delete project "acme"`. */
  readonly summary: string;
  /** What it acts on: a project id, an address, a pull request URL. */
  readonly target: string;
  /** The calling thread; null for an outside MCP client, which always asks. */
  readonly threadId: ThreadId | null;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly providerSessionId?: string;
  readonly runId?: RunId;
  readonly attemptId?: RunAttemptId;
}

type Caller = Pick<
  GatedAction,
  "threadId" | "providerInstanceId" | "providerSessionId" | "runId" | "attemptId"
>;

interface ShellCaller {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly instanceId: ProviderInstanceId;
  readonly workspace: string | null;
}

interface ActionTrace {
  readonly threadId: ThreadId | null;
  readonly runId: RunId | null;
  readonly untrusted: boolean;
  readonly unattended: boolean;
}

export class AutonomyCallerInactive extends Schema.TaggedError<AutonomyCallerInactive>()(
  "AutonomyCallerInactive",
  {},
) {
  override get message(): string {
    return "The requesting run or provider session has ended.";
  }
}

export class AutonomyApprovalDenied extends Schema.TaggedError<AutonomyApprovalDenied>()(
  "AutonomyApprovalDenied",
  {
    summary: Schema.String,
    outcome: Schema.Literals(["denied", "expired"]),
  },
) {
  override get message(): string {
    return this.outcome === "denied"
      ? `The owner declined: ${this.summary}. Do not retry it another way.`
      : `No answer from the owner within an hour: ${this.summary}. It did not happen.`;
  }
}

/** Minutes since local midnight, inside the window; a start after the end spans midnight. */
export function isWithinQuietHours(quietHours: AutonomyQuietHours, minutes: number): boolean {
  if (!quietHours.enabled) return false;
  const toMinutes = (clock: string) => {
    const [hours, mins] = clock.split(":").map(Number);
    return (hours ?? 0) * 60 + (mins ?? 0);
  };
  const start = toMinutes(quietHours.start);
  const end = toMinutes(quietHours.end);
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

const AuditRow = Schema.Struct({
  id: Schema.String,
  created_at: Schema.String,
  type: Schema.Literals(["approval", "action"]),
  kind: Schema.NullOr(Schema.String),
  tool: Schema.NullOr(Schema.String),
  summary: Schema.String,
  target: Schema.String,
  thread_id: Schema.NullOr(Schema.String),
  run_id: Schema.NullOr(Schema.String),
  untrusted: Schema.Number,
  status: Schema.String,
  resolved_by: Schema.NullOr(Schema.String),
  resolved_at: Schema.NullOr(Schema.String),
});
const decodeEntry = Schema.decodeUnknownEffect(AutonomyAuditEntry);
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(AuditRow));

export class AutonomyPolicy extends Context.Service<
  AutonomyPolicy,
  {
    /** Waits for one owner decision before the action may run. */
    readonly requireApproval: (
      action: GatedAction,
    ) => Effect.Effect<void, AutonomyApprovalDenied | AutonomyCallerInactive | AutonomyAuditError>;
    readonly approveShellCommand: (
      caller: ShellCaller,
      command: Parameters<ProviderShellApproval>[0],
    ) => ReturnType<ProviderShellApproval>;
    /** Answers a pending approval once; false when it was already answered or has expired. */
    readonly respond: (input: {
      readonly id: string;
      readonly decision: "allow" | "deny";
      readonly via: "app" | "telegram";
    }) => Effect.Effect<boolean, AutonomyAuditError>;
    readonly trace: (caller: Caller) => Effect.Effect<ActionTrace, AutonomyAuditError>;
    readonly recordToolAction: (
      action: { readonly tool: string; readonly target: string; readonly succeeded: boolean },
      trace: ActionTrace,
    ) => Effect.Effect<void, AutonomyAuditError>;
    readonly snapshot: Effect.Effect<AutonomySnapshot, AutonomyAuditError>;
    /** The snapshot now and after every change. */
    readonly subscribe: Stream.Stream<AutonomySnapshot, AutonomyAuditError>;
    /** Approvals as they open, for Telegram's buttons. */
    readonly opened: Stream.Stream<AutonomyAuditEntry>;
    /** Whether proactive messages are held back right now. */
    readonly quietHoursActive: Effect.Effect<boolean>;
  }
>()("t3/autonomy/AutonomyPolicy") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const sessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  const { getThreadRecords } = yield* ProjectionStore.ProjectionStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.sliding<void>(1);
  const openedHub = yield* PubSub.unbounded<AutonomyAuditEntry>();
  const waiting = new Map<string, Deferred.Deferred<"allow" | "deny">>();

  const auditError = (operation: string) => (cause: unknown) =>
    new AutonomyAuditError({ operation, cause });
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const toEntry = (row: typeof AuditRow.Type) =>
    decodeEntry({
      id: row.id,
      createdAt: row.created_at,
      type: row.type,
      kind: row.kind,
      tool: row.tool,
      summary: row.summary,
      target: row.target,
      threadId: row.thread_id,
      runId: row.run_id,
      untrusted: row.untrusted !== 0,
      status: row.status,
      resolvedBy: row.resolved_by,
      resolvedAt: row.resolved_at,
    });

  const insert = Effect.fn("AutonomyPolicy.insert")(function* (entry: AutonomyAuditEntry) {
    yield* sql`
      INSERT INTO autonomy_audit (
        id, created_at, type, kind, tool, summary, target, thread_id, run_id, untrusted, status,
        resolved_by, resolved_at
      ) VALUES (
        ${entry.id}, ${entry.createdAt}, ${entry.type}, ${entry.kind}, ${entry.tool},
        ${entry.summary}, ${entry.target}, ${entry.threadId}, ${entry.runId},
        ${entry.untrusted ? 1 : 0}, ${entry.status}, ${entry.resolvedBy}, ${entry.resolvedAt}
      )
    `.pipe(Effect.mapError(auditError("write")));
    yield* PubSub.publish(changes, undefined);
  });

  /** Moves a pending approval to its outcome; false when something else already did. */
  const resolve = Effect.fn("AutonomyPolicy.resolve")(function* (
    id: string,
    status: Extract<AutonomyAuditStatus, "allowed" | "denied" | "expired">,
    resolvedBy: AutonomyResolvedBy,
  ) {
    const resolvedAt = yield* nowIso;
    const rows = yield* sql<{ readonly id: string }>`
      UPDATE autonomy_audit
      SET status = ${status}, resolved_by = ${resolvedBy}, resolved_at = ${resolvedAt}
      WHERE id = ${id} AND status = 'pending'
      RETURNING id
    `.pipe(Effect.mapError(auditError("update")));
    if (rows.length === 0) return false;
    yield* PubSub.publish(changes, undefined);
    return true;
  });

  const currentRun = Effect.fn("AutonomyPolicy.currentRun")(function* (caller: Caller) {
    if (caller.threadId === null) return undefined;
    if (caller.providerSessionId !== undefined) {
      if (Option.isNone(sessions)) return undefined;
      const session = yield* sessions.value.read(caller.threadId);
      if (session?.providerSessionId !== caller.providerSessionId) return undefined;
    }
    const run = yield* activeRun(getThreadRecords, caller.threadId, caller.providerInstanceId);
    if (caller.runId !== undefined && run?.id !== caller.runId) return undefined;
    if (caller.attemptId !== undefined && run?.activeAttemptId !== caller.attemptId)
      return undefined;
    return run;
  });

  const trace: AutonomyPolicy["Service"]["trace"] = Effect.fn("AutonomyPolicy.trace")(
    function* (caller) {
      const { threadId } = caller;
      const run = yield* currentRun(caller);
      if (threadId === null || run === undefined) {
        return { threadId, runId: null, untrusted: true, unattended: true };
      }
      const provenance = yield* runProvenanceWith(getThreadRecords, threadId, run);
      return { threadId, runId: run.id, ...provenance };
    },
    Effect.mapError(auditError("read")),
  );

  const requireApproval: AutonomyPolicy["Service"]["requireApproval"] = Effect.fn(
    "AutonomyPolicy.requireApproval",
  )(function* (action) {
    const traced = yield* trace(action);
    if (action.threadId !== null && traced.runId === null)
      return yield* new AutonomyCallerInactive();
    const id = yield* random.uuidV4();
    const createdAt = yield* nowIso;
    const base = {
      id,
      createdAt,
      type: "approval" as const,
      kind: action.kind,
      tool: null,
      summary: action.summary,
      target: action.target,
      threadId: action.threadId,
      runId: traced.runId,
      untrusted: traced.untrusted,
    };
    const decision = yield* Deferred.make<"allow" | "deny">();
    waiting.set(id, decision);
    const entry: AutonomyAuditEntry = {
      ...base,
      status: "pending",
      resolvedBy: null,
      resolvedAt: null,
    };
    const answer = yield* Effect.gen(function* () {
      yield* insert(entry);
      yield* PubSub.publish(openedHub, entry);
      const timely = yield* Deferred.await(decision).pipe(Effect.timeoutOption(APPROVAL_TIMEOUT));
      if (timely._tag === "Some") return timely.value;
      if (yield* resolve(id, "expired", "timeout")) return "expired" as const;
      // Answered as the time ran out; the waiter is about to hear it.
      return yield* Deferred.await(decision);
    }).pipe(
      // A caller that gives up leaves nothing to approve.
      Effect.onInterrupt(() => resolve(id, "expired", "timeout").pipe(Effect.ignore)),
      Effect.ensuring(Effect.sync(() => waiting.delete(id))),
    );
    if (answer !== "allow") {
      return yield* new AutonomyApprovalDenied({
        summary: action.summary,
        outcome: answer === "deny" ? "denied" : "expired",
      });
    }
    if (action.threadId !== null) {
      const current = yield* currentRun(action).pipe(Effect.mapError(auditError("read")));
      if (current?.id !== traced.runId) return yield* new AutonomyCallerInactive();
    }
  });

  const approveShellCommand: AutonomyPolicy["Service"]["approveShellCommand"] = Effect.fn(
    "AutonomyPolicy.approveShellCommand",
  )(
    function* (
      caller,
      command,
    ): Effect.fn.Return<"unmatched" | "approved", { readonly denied: string }> {
      const policy = yield* settings.getSettings.pipe(
        Effect.mapError(() => ({ denied: "T3 could not read its shell approval settings." })),
      );
      const actions = yield* shellActions({
        command,
        workspace: caller.workspace,
        settings: policy.autonomy.shellApprovals,
        path,
        fileSystem,
        git,
      });
      for (const action of actions) {
        yield* requireApproval({
          ...action,
          threadId: caller.threadId,
          providerInstanceId: caller.instanceId,
          runId: caller.runId,
          attemptId: caller.attemptId,
        }).pipe(Effect.mapError((error) => ({ denied: error.message })));
      }
      return actions.length === 0 ? "unmatched" : "approved";
    },
    (effect) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause) && Cause.hasDies(cause),
          () => Effect.fail({ denied: "T3 could not check this shell command for approval." }),
        ),
      ),
  );

  const respond: AutonomyPolicy["Service"]["respond"] = Effect.fn("AutonomyPolicy.respond")(
    function* (input) {
      const waiter = waiting.get(input.id);
      if (waiter === undefined) return false;
      const answered = yield* resolve(
        input.id,
        input.decision === "allow" ? "allowed" : "denied",
        input.via,
      );
      if (answered) yield* Deferred.succeed(waiter, input.decision);
      return answered;
    },
    Effect.uninterruptible,
  );

  const recordToolAction: AutonomyPolicy["Service"]["recordToolAction"] = Effect.fn(
    "AutonomyPolicy.recordToolAction",
  )(function* (action, traced) {
    if (!traced.unattended && !traced.untrusted) return;
    const createdAt = yield* nowIso;
    yield* insert({
      id: yield* random.uuidV4(),
      createdAt,
      type: "action",
      kind: null,
      tool: action.tool,
      summary: action.tool,
      target: action.target,
      threadId: traced.threadId,
      runId: traced.runId,
      untrusted: traced.untrusted,
      status: action.succeeded ? "succeeded" : "failed",
      resolvedBy: null,
      resolvedAt: null,
    });
  });

  const snapshot: AutonomyPolicy["Service"]["snapshot"] = Effect.gen(function* () {
    const rows = yield* sql`
      SELECT * FROM (
        SELECT * FROM autonomy_audit WHERE status = 'pending'
        UNION ALL
        SELECT * FROM (
          SELECT * FROM autonomy_audit WHERE status <> 'pending'
          ORDER BY created_at DESC, id DESC LIMIT ${SNAPSHOT_SIZE}
        )
      ) ORDER BY created_at DESC, id DESC
    `.pipe(Effect.mapError(auditError("read")));
    const decoded = yield* decodeRows(rows).pipe(Effect.mapError(auditError("read")));
    const entries = yield* Effect.forEach(decoded, (row) =>
      toEntry(row).pipe(Effect.mapError(auditError("read"))),
    );
    return { entries };
  }).pipe(Effect.withSpan("AutonomyPolicy.snapshot"));

  const subscribe: AutonomyPolicy["Service"]["subscribe"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so a change between them is not lost.
      const subscription = yield* PubSub.subscribe(changes);
      return Stream.concat(
        Stream.fromEffect(snapshot),
        Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
      );
    }),
  );

  const opened: AutonomyPolicy["Service"]["opened"] = Stream.fromPubSub(openedHub);

  const quietHoursActive: AutonomyPolicy["Service"]["quietHoursActive"] = Effect.gen(function* () {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (current._tag === "None") return true;
    const local = yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
    return isWithinQuietHours(
      current.value.autonomy.quietHours,
      DateTime.getPart(local, "hour") * 60 + DateTime.getPart(local, "minute"),
    );
  });

  // Nothing waits on an approval from before this start, and old history ages out.
  const startedAt = yield* nowIso;
  const cutoff = DateTime.formatIso(DateTime.subtractDuration(yield* DateTime.now, RETENTION));
  yield* sql`
    UPDATE autonomy_audit
    SET status = 'expired', resolved_by = 'restart', resolved_at = ${startedAt}
    WHERE status = 'pending'
  `.pipe(
    Effect.andThen(sql`DELETE FROM autonomy_audit WHERE created_at < ${cutoff}`),
    Effect.catchCause((cause) => Effect.logWarning("Autonomy audit cleanup failed", { cause })),
  );

  return AutonomyPolicy.of({
    requireApproval,
    approveShellCommand,
    respond,
    trace,
    recordToolAction,
    snapshot,
    subscribe,
    opened,
    quietHoursActive,
  });
});

export const layer = Layer.effect(AutonomyPolicy, make);
