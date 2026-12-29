import type {
  MessageId,
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts";

/**
 * Tells the agent, once, that its thread moved to another project since its last turn. Its session
 * resumes with the old folder all through its history, so it needs the new one spelled out.
 */
export function threadMovedNote(input: {
  readonly movedFrom: OrchestrationV2AppThread["movedFrom"];
  readonly cwd: string | null;
  readonly run: Pick<OrchestrationV2Run, "ordinal">;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "ordinal" | "status" | "userMessageId">>;
  /** Compactions and native goals, which carry no notes. */
  readonly commandMessageIds: ReadonlySet<MessageId>;
}): string {
  const { movedFrom, cwd, run } = input;
  if (movedFrom == null || cwd === null || run.ordinal <= movedFrom.afterRunOrdinal) return "";
  const told = input.runs.some(
    (earlier) =>
      earlier.ordinal > movedFrom.afterRunOrdinal &&
      earlier.ordinal < run.ordinal &&
      (earlier.status === "completed" || earlier.status === "interrupted") &&
      !input.commandMessageIds.has(earlier.userMessageId),
  );
  if (told) return "";
  return movedFrom.folderMoved
    ? `Note: the user turned this thread into a project, so its folder moved from ${movedFrom.folder} to ${cwd}. Everything that was in the old folder is at the same relative path in the new one, and the old path no longer exists. Work in ${cwd} from now on.`
    : `Note: the user moved this thread into the project at ${cwd}. You now work there. The files this thread made before are still in ${movedFrom.folder}. When this project needs one of them, move it into the project where it belongs. Leave the rest where they are.`;
}

/** Whether the agent's own conversation started in the folder the thread has since left. */
export function conversationPredatesMove(input: {
  readonly movedFrom: OrchestrationV2AppThread["movedFrom"];
  readonly nativeThreadId: string | null;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>;
  readonly attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "runId" | "nativeThreadId">>;
}): boolean {
  const { movedFrom } = input;
  if (movedFrom == null) return false;
  const runsSinceMove = new Set(
    input.runs.filter((run) => run.ordinal > movedFrom.afterRunOrdinal).map((run) => run.id),
  );
  return !input.attempts.some(
    (attempt) =>
      attempt.nativeThreadId === input.nativeThreadId && runsSinceMove.has(attempt.runId),
  );
}
