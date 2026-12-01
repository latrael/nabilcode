import * as Schema from "effect/Schema";

import { IsoDateTime, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What an agent asks to do that waits for the owner. */
export const AutonomyActionKind = Schema.Literals([
  "send-message",
  "merge",
  "push-default-branch",
  "delete",
  "spend",
  "irreversible",
]);
export type AutonomyActionKind = typeof AutonomyActionKind.Type;

export const AutonomyAuditStatus = Schema.Literals([
  "pending",
  "allowed",
  "denied",
  "expired",
  "succeeded",
  "failed",
]);
export type AutonomyAuditStatus = typeof AutonomyAuditStatus.Type;

export const AutonomyResolvedBy = Schema.Literals([
  "app",
  "telegram",
  "setting",
  "timeout",
  "restart",
]);
export type AutonomyResolvedBy = typeof AutonomyResolvedBy.Type;

/**
 * One audit row: an approval an agent asked for (`kind`), or a change an unattended run made
 * through a T3 tool (`tool`).
 */
export const AutonomyAuditEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  type: Schema.Literals(["approval", "action"]),
  kind: Schema.NullOr(AutonomyActionKind),
  tool: Schema.NullOr(Schema.String),
  summary: Schema.String,
  target: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  untrusted: Schema.Boolean,
  status: AutonomyAuditStatus,
  resolvedBy: Schema.NullOr(AutonomyResolvedBy),
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type AutonomyAuditEntry = typeof AutonomyAuditEntry.Type;

/** Newest first; pending approvals are the entries still `pending`. */
export const AutonomySnapshot = Schema.Struct({
  entries: Schema.Array(AutonomyAuditEntry),
});
export type AutonomySnapshot = typeof AutonomySnapshot.Type;

export const AutonomyRespondInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  decision: Schema.Literals(["allow", "deny"]),
});
export type AutonomyRespondInput = typeof AutonomyRespondInput.Type;

export const AutonomyRespondResult = Schema.Struct({
  /** False when the approval was already answered or has expired. */
  answered: Schema.Boolean,
});
export type AutonomyRespondResult = typeof AutonomyRespondResult.Type;

export class AutonomyAuditError extends Schema.TaggedError<AutonomyAuditError>()(
  "AutonomyAuditError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} the autonomy audit log.`;
  }
}
