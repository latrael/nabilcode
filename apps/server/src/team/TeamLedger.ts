import {
  TeamLedgerError,
  type TeamLedgerDone,
  type TeamLedgerInFlight,
  type TeamLedgerNeedsYou,
  type TeamLedgerSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";

const DONE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Tasks can nest under project leads; this reaches them without walking a whole tree. */
const MAX_DEPTH = 3;
const MAX_THREADS = 40;
const PREVIEW_LENGTH = 160;
const TITLE_LENGTH = 60;
const NOTE_LENGTH = 600;
const NOTE_IN_FLIGHT_ITEMS = 5;
const STATUS_ITEMS = 8;
export const TEAM_DECISION_MESSAGE_PREFIX = "message:team-decision:";

const oneLine = (text: string, limit: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 3)}...` : flat;
};

const isEmpty = (ledger: TeamLedgerSnapshot) =>
  ledger.needsYou.length === 0 &&
  ledger.inFlight.length === 0 &&
  ledger.recentlyDone.length === 0 &&
  ledger.recentDecisions.length === 0;

const counts = (ledger: TeamLedgerSnapshot) =>
  [
    ledger.needsYou.length > 0 ? `${ledger.needsYou.length} need you` : null,
    ledger.inFlight.length > 0 ? `${ledger.inFlight.length} in flight` : null,
    ledger.recentlyDone.length > 0 ? `${ledger.recentlyDone.length} done today` : null,
    ledger.recentDecisions.length > 0
      ? `${ledger.recentDecisions.length} recent decision${ledger.recentDecisions.length === 1 ? "" : "s"}`
      : null,
  ].filter((part) => part !== null);

const age = (startedAt: string | null, now: number) => {
  const started = startedAt === null ? Number.NaN : Date.parse(startedAt);
  return Number.isFinite(started) ? formatDuration(now - started) : "queued";
};

/** The Lead's per-turn line: counts and the first in-flight tasks, within a fixed size. */
export function formatLedgerNote(ledger: TeamLedgerSnapshot, now: number): string | undefined {
  if (isEmpty(ledger)) return undefined;
  const items = ledger.inFlight.slice(0, NOTE_IN_FLIGHT_ITEMS).map((task) => {
    const detail = [
      task.model,
      task.environment === undefined ? null : `on ${task.environment}`,
      age(task.startedAt, now),
    ].filter((part) => part !== null);
    return `- ${task.memberId}: ${oneLine(task.title, TITLE_LENGTH)} (${detail.join(", ")})`;
  });
  const more = ledger.inFlight.length - items.length;
  const lines = [
    `Team ledger (nabilcode): ${counts(ledger).join(", ")}.`,
    ...ledger.recentDecisions
      .slice(0, 2)
      .map((decision) => `- Decision: ${oneLine(decision.text, 100)}`),
    ...items,
    ...(more > 0 ? [`- ${more} more in flight`] : []),
  ];
  while (lines.join("\n").length > NOTE_LENGTH && lines.length > 1) lines.pop();
  return lines.join("\n").slice(0, NOTE_LENGTH);
}

const OUTCOME_WORD = { completed: "done", failed: "failed", cancelled: "cancelled" } as const;

/** The Telegram `/status` reply for the Team thread. */
export function formatLedgerStatus(ledger: TeamLedgerSnapshot, now: number): string {
  if (isEmpty(ledger)) return "Team\nNothing in flight, nothing waiting on you.";
  const section = (heading: string, total: number, lines: ReadonlyArray<string>) =>
    total === 0
      ? []
      : [
          `${heading} (${total})`,
          ...lines.slice(0, STATUS_ITEMS),
          ...(total > STATUS_ITEMS ? [`+${total - STATUS_ITEMS} more`] : []),
        ];
  return [
    "Team",
    ...section(
      "Needs you",
      ledger.needsYou.length,
      ledger.needsYou.map((entry) => `- ${oneLine(entry.title, TITLE_LENGTH)}`),
    ),
    ...section(
      "In flight",
      ledger.inFlight.length,
      ledger.inFlight.map(
        (task) =>
          `- ${task.memberLabel}${task.environment === undefined ? "" : ` on ${task.environment}`}: ${oneLine(task.title, TITLE_LENGTH)} (${age(task.startedAt, now)})`,
      ),
    ),
    ...section(
      "Done today",
      ledger.recentlyDone.length,
      ledger.recentlyDone.map(
        (task) =>
          `- ${task.memberLabel}: ${oneLine(task.title, TITLE_LENGTH)} (${OUTCOME_WORD[task.outcome]})`,
      ),
    ),
    ...section(
      "Recent decisions",
      ledger.recentDecisions.length,
      ledger.recentDecisions.map((decision) => `- ${oneLine(decision.text, PREVIEW_LENGTH)}`),
    ),
  ].join("\n");
}

export class TeamLedger extends Context.Service<
  TeamLedger,
  {
    /** Team tasks and what waits on the user, derived from the stored thread projections. */
    readonly ledger: Effect.Effect<TeamLedgerSnapshot, TeamLedgerError>;
    /** The Lead's per-turn summary when `threadId` is the Team thread and the ledger is not empty. */
    readonly turnNote: (threadId: ThreadId) => Effect.Effect<string | undefined>;
  }
>()("t3/team/TeamLedger") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const store = yield* ProjectionStoreV2.ProjectionStoreV2;

  const ledger = Effect.gen(function* () {
    const { team } = yield* settings.getSettings;
    if (team.threadId === "") {
      return {
        teamThreadId: null,
        needsYou: [],
        inFlight: [],
        recentlyDone: [],
        recentDecisions: [],
      };
    }
    const teamThreadId = ThreadId.make(team.threadId);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const labels = new Map(team.members.map((member) => [member.id, member.label]));

    const needsYou: Array<TeamLedgerNeedsYou> = [];
    const inFlight: Array<TeamLedgerInFlight> = [];
    const recentlyDone: Array<TeamLedgerDone> = [];
    const seenThreads = new Set<ThreadId>();
    const seenTasks = new Set<string>();
    let level: ReadonlyArray<ThreadId> = [teamThreadId];

    for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
      const next: Array<ThreadId> = [];
      for (const threadId of level) {
        if (seenThreads.has(threadId) || seenThreads.size >= MAX_THREADS) continue;
        seenThreads.add(threadId);
        const shell = yield* store.getThreadShell(threadId);
        if (shell === null || shell.deletedAt !== null) continue;
        if (shell.pendingRuntimeRequest !== null) {
          needsYou.push({
            threadId,
            title: shell.title,
            kind: shell.pendingRuntimeRequest.kind,
            since: DateTime.formatIso(shell.pendingRuntimeRequest.createdAt),
          });
        }
        const { subagents } = yield* store.getThreadRecords(threadId, ["subagents"]);
        for (const subagent of subagents) {
          if (subagent.childThreadId !== null) next.push(subagent.childThreadId);
          if (subagent.team === undefined || seenTasks.has(subagent.id)) continue;
          seenTasks.add(subagent.id);
          const common = {
            taskId: subagent.id,
            threadId: subagent.childThreadId,
            title: oneLine(subagent.title ?? subagent.prompt, 120) || "Task",
            memberId: subagent.team.memberId,
            memberLabel: labels.get(subagent.team.memberId) ?? subagent.team.memberId,
            ...(subagent.remoteChild === undefined
              ? {}
              : { environment: subagent.remoteChild.label }),
            projectId: subagent.projectId ?? shell.projectId,
          };
          if (
            subagent.status === "pending" ||
            subagent.status === "idle" ||
            subagent.status === "running" ||
            subagent.status === "waiting"
          ) {
            inFlight.push({
              ...common,
              model:
                subagent.executedModel ?? subagent.modelSelection?.model ?? subagent.model ?? null,
              startedAt:
                subagent.startedAt === null ? null : DateTime.formatIso(subagent.startedAt),
              status:
                subagent.status === "pending" || subagent.status === "idle" ? "queued" : "running",
            });
            continue;
          }
          const outcome =
            subagent.status === "completed"
              ? "completed"
              : subagent.status === "failed"
                ? "failed"
                : subagent.status === "cancelled" || subagent.status === "interrupted"
                  ? "cancelled"
                  : null;
          if (outcome === null) continue;
          const finishedAt = subagent.completedAt ?? subagent.updatedAt;
          if (now - DateTime.toEpochMillis(finishedAt) > DONE_WINDOW_MS) continue;
          recentlyDone.push({
            ...common,
            outcome,
            finishedAt: DateTime.formatIso(finishedAt),
            preview:
              subagent.result === null || subagent.result.trim() === ""
                ? null
                : oneLine(subagent.result, PREVIEW_LENGTH),
          });
        }
      }
      level = next;
    }
    return {
      teamThreadId,
      needsYou,
      // Longest-running first; queued tasks last.
      inFlight: inFlight.toSorted((left, right) =>
        (left.startedAt ?? "\uffff").localeCompare(right.startedAt ?? "\uffff"),
      ),
      recentlyDone: recentlyDone.toSorted((left, right) =>
        right.finishedAt.localeCompare(left.finishedAt),
      ),
      recentDecisions: (yield* store.getRecentNotes(teamThreadId, {
        messageIdPrefix: TEAM_DECISION_MESSAGE_PREFIX,
        since: DateTime.makeUnsafe(now - DONE_WINDOW_MS),
        limit: STATUS_ITEMS,
      })).map((message) => ({
        messageId: message.id,
        text: message.text,
        recordedAt: DateTime.formatIso(message.createdAt),
      })),
    };
  }).pipe(
    Effect.mapError((cause) => new TeamLedgerError({ cause })),
    Effect.withSpan("TeamLedger.ledger"),
  );

  // Runs before every Lead turn: it only reads when the thread is the Team thread.
  const turnNote = Effect.fnUntraced(function* (threadId: ThreadId) {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (current._tag === "None" || current.value.team.threadId !== threadId) return undefined;
    const snapshot = yield* ledger.pipe(Effect.option);
    if (snapshot._tag === "None") return undefined;
    return formatLedgerNote(snapshot.value, DateTime.toEpochMillis(yield* DateTime.now));
  });

  return TeamLedger.of({ ledger, turnNote });
});

export const layer = Layer.effect(TeamLedger, make);

/** Turns read it to tell the Team Lead what the team is doing. Runtimes without a team get no note. */
export class TeamLedgerTurnNote extends Context.Reference<{
  readonly read: TeamLedger["Service"]["turnNote"];
}>("t3/team/TeamLedgerTurnNote", { defaultValue: () => ({ read: () => Effect.undefined }) }) {}

export const layerTurnNote = Layer.effect(
  TeamLedgerTurnNote,
  Effect.gen(function* () {
    const team = yield* TeamLedger;
    return { read: team.turnNote };
  }),
);
