import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const ACTIVE_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

/** Claude can reuse resumed agent ids. Active agents supersede outcomes; settled agents must start after notification. */
export function subagentResumedSince(
  agent: Pick<OrchestrationV2Subagent, "status" | "startedAt">,
  notifiedAt: string,
): boolean {
  if (ACTIVE_SUBAGENT_STATUSES.has(agent.status)) return true;
  if (agent.startedAt === null) return false;
  const notifiedAtMillis = Date.parse(notifiedAt);
  return (
    !Number.isNaN(notifiedAtMillis) && DateTime.toEpochMillis(agent.startedAt) > notifiedAtMillis
  );
}

/** What a team handoff's card says about who took it, or null for an ordinary task. */
export function teamTaskCaption(input: {
  readonly team: OrchestrationV2Subagent["team"];
  /** The member's current label; the handle stands in once the member leaves the roster. */
  readonly memberLabel: string | null;
  /** The first-choice model's display name, when this task stood in for it. */
  readonly fallbackModelName: string | null;
}): string | null {
  if (input.team === undefined) return null;
  const who = input.memberLabel ?? `@${input.team.memberId}`;
  return input.team.fallbackFrom === undefined
    ? who
    : `${who} · fell back from ${input.fallbackModelName ?? input.team.fallbackFrom.model}`;
}
