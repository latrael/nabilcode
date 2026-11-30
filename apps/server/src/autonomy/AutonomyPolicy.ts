import {
  type AutonomyActionKind,
  AutonomyAuditEntry,
  AutonomyAuditError,
  type AutonomyAuditStatus,
  type AutonomyAskFirst,
  type AutonomyQuietHours,
  type AutonomyResolvedBy,
  type AutonomySnapshot,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { activeRun, runProvenance } from "./runProvenance.ts";

/** Under the 65-minute budget T3 gives its own MCP tools, so the caller hears the answer. */
export const APPROVAL_TIMEOUT = Duration.minutes(60);
const RETENTION = Duration.days(90);
const SNAPSHOT_SIZE = 200;

const ASK_FIRST_KEY = {
  "send-message": "sendMessage",
  merge: "merge",
  "push-default-branch": "pushDefaultBranch",
  delete: "delete",
  spend: "spend",
  irreversible: "irreversible",
} as const satisfies Record<AutonomyActionKind, keyof AutonomyAskFirst>;

export interface GatedAction {
  readonly kind: AutonomyActionKind;
  /** One line the owner reads before answering, such as `Delete project "acme"`. */
  readonly summary: string;
  /** What it acts on: a project id, an address, a pull request URL. */
  readonly target: string;
  /** The calling thread; null for an outside MCP client, which always asks. */
  readonly threadId: ThreadId | null;
  /** The run asking; the thread's newest active run when omitted. */
  readonly runId?: RunId | undefined;
}

export interface ToolAction {
  readonly tool: string;
  readonly target: string;
  readonly threadId: ThreadId | null;
  readonly succeeded: boolean;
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

export class AutonomyPolicy extends Context.Service<
  AutonomyPolicy,
  {
    /**
     * Waits for the owner unless the action's "ask first" setting is off and the run is trusted.
     * Fails with `AutonomyApprovalDenied` when the owner declines or does not answer in time.
     */
    readonly requireApproval: (
      action: GatedAction,
    ) => Effect.Effect<void, AutonomyApprovalDenied | AutonomyAuditError>;
    /** Answers a pending approval once; false when it was already answered or has expired. */
    readonly respond: (input: {
      readonly id: string;
      readonly decision: "allow" | "deny";
      readonly via: "app" | "telegram";
    }) => Effect.Effect<boolean, AutonomyAuditError>;
    /** Records a change made through a T3 tool when no one was there to make it. */
    readonly recordToolAction: (action: ToolAction) => Effect.Effect<void, AutonomyAuditError>;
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
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<void>();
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

  // Untrusted when nothing vouches for the caller: no thread, or no live run to trace.
  const provenance = Effect.fn("AutonomyPolicy.provenance")(
    function* (threadId: ThreadId | null, runId: RunId | undefined) {
      if (threadId === null) return { runId: null, untrusted: true };
      const run =
        runId === undefined
          ? yield* activeRun(threadId)
          : (yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] })).runs[0];
      if (run === undefined) return { runId: runId ?? null, untrusted: true };
      const { untrusted } = yield* runProvenance(threadId, run);
      return { runId: run.id, untrusted };
    },
    Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
  );

  const requireApproval: AutonomyPolicy["Service"]["requireApproval"] = Effect.fn(
    "AutonomyPolicy.requireApproval",
  )(function* (action) {
    const traced = yield* provenance(action.threadId, action.runId).pipe(
      Effect.mapError(auditError("read")),
    );
    const { autonomy } = yield* settings.getSettings.pipe(Effect.mapError(auditError("read")));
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
    if (!traced.untrusted && !autonomy.askFirst[ASK_FIRST_KEY[action.kind]]) {
      return yield* insert({
        ...base,
        status: "allowed",
        resolvedBy: "setting",
        resolvedAt: createdAt,
      });
    }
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
  });

  const respond: AutonomyPolicy["Service"]["respond"] = Effect.fn("AutonomyPolicy.respond")(
    function* (input) {
      const answered = yield* resolve(
        input.id,
        input.decision === "allow" ? "allowed" : "denied",
        input.via,
      );
      if (!answered) return false;
      const waiter = waiting.get(input.id);
      if (waiter !== undefined) yield* Deferred.succeed(waiter, input.decision);
      return true;
    },
  );

  const recordToolAction: AutonomyPolicy["Service"]["recordToolAction"] = Effect.fn(
    "AutonomyPolicy.recordToolAction",
  )(function* (action) {
    let runId: RunId | null = null;
    let untrusted = true;
    if (action.threadId !== null) {
      const run = yield* activeRun(action.threadId).pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Effect.mapError(auditError("read")),
      );
      // A thread with no live run has no one to answer for; the call itself is refused upstream.
      if (run === undefined) return;
      const traced = yield* runProvenance(action.threadId, run).pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Effect.mapError(auditError("read")),
      );
      if (!traced.unattended && !traced.untrusted) return;
      runId = run.id;
      untrusted = traced.untrusted;
    }
    const createdAt = yield* nowIso;
    yield* insert({
      id: yield* random.uuidV4(),
      createdAt,
      type: "action",
      kind: null,
      tool: action.tool,
      summary: action.tool,
      target: action.target,
      threadId: action.threadId,
      runId,
      untrusted,
      status: action.succeeded ? "succeeded" : "failed",
      resolvedBy: null,
      resolvedAt: null,
    });
  });

  const snapshot: AutonomyPolicy["Service"]["snapshot"] = Effect.gen(function* () {
    const rows = yield* sql`
      SELECT * FROM autonomy_audit ORDER BY created_at DESC, id DESC LIMIT ${SNAPSHOT_SIZE}
    `.pipe(Effect.mapError(auditError("read")));
    const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(AuditRow))(rows).pipe(
      Effect.mapError(auditError("read")),
    );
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
    if (current._tag === "None") return false;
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
    respond,
    recordToolAction,
    snapshot,
    subscribe,
    opened,
    quietHoursActive,
  });
});

export const layer = Layer.effect(AutonomyPolicy, make);
