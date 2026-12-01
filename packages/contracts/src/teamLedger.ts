import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, MessageId, NodeId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { OrchestrationV2RuntimeRequest } from "./orchestrationV2.ts";

export const TeamLedgerOutcome = Schema.Literals(["completed", "failed", "cancelled"]);
export type TeamLedgerOutcome = typeof TeamLedgerOutcome.Type;

/** A question or approval waiting on the user, in the Team thread or a task under it. */
export const TeamLedgerNeedsYou = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  kind: OrchestrationV2RuntimeRequest.fields.kind,
  since: IsoDateTime,
});
export type TeamLedgerNeedsYou = typeof TeamLedgerNeedsYou.Type;

export const TeamLedgerInFlight = Schema.Struct({
  taskId: NodeId,
  threadId: Schema.NullOr(ThreadId),
  title: Schema.String,
  memberId: Schema.String,
  memberLabel: Schema.String,
  /** The linked environment the task runs on; absent for one here. */
  environment: Schema.optionalKey(Schema.String),
  model: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  startedAt: Schema.NullOr(IsoDateTime),
  status: Schema.Literals(["running", "queued"]),
});
export type TeamLedgerInFlight = typeof TeamLedgerInFlight.Type;

export const TeamLedgerDone = Schema.Struct({
  taskId: NodeId,
  threadId: Schema.NullOr(ThreadId),
  title: Schema.String,
  memberId: Schema.String,
  memberLabel: Schema.String,
  environment: Schema.optionalKey(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  outcome: TeamLedgerOutcome,
  finishedAt: IsoDateTime,
  /** The start of the task's result; null when it left none. */
  preview: Schema.NullOr(Schema.String),
});
export type TeamLedgerDone = typeof TeamLedgerDone.Type;

export const TeamLedgerSnapshot = Schema.Struct({
  /** Null until a Team thread exists. */
  teamThreadId: Schema.NullOr(ThreadId),
  needsYou: Schema.Array(TeamLedgerNeedsYou),
  inFlight: Schema.Array(TeamLedgerInFlight),
  /** Finished in the last 24 hours, newest first. */
  recentlyDone: Schema.Array(TeamLedgerDone),
  recentDecisions: Schema.Array(
    Schema.Struct({ messageId: MessageId, text: Schema.String, recordedAt: IsoDateTime }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type TeamLedgerSnapshot = typeof TeamLedgerSnapshot.Type;

export class TeamLedgerError extends Schema.TaggedError<TeamLedgerError>()("TeamLedgerError", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return "Unable to read the team ledger.";
  }
}
