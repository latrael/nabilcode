import type {
  AutonomyAskFirst,
  OrchestrationV2AppThreadLineage,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";

/**
 * Claude Code `permissions.ask` patterns for the shell commands behind each "ask first" action.
 * Claude Code asks for these even under bypassPermissions. Prefix rules cannot see which branch
 * a push targets, so every push asks.
 */
export function claudeShellAskRules(askFirst: AutonomyAskFirst): ReadonlyArray<string> {
  return [
    ...(askFirst.merge ? ["Bash(gh pr merge:*)", "Bash(glab mr merge:*)"] : []),
    ...(askFirst.pushDefaultBranch ? ["Bash(git push:*)"] : []),
    ...(askFirst.delete ? ["Bash(rm -rf:*)", "Bash(rm -fr:*)", "Bash(gh repo delete:*)"] : []),
  ];
}

/** The Team thread and everything it handed out, which run with no one at the app. */
export function inTeamTree(
  teamThreadId: string,
  threadId: ThreadId,
  thread: Option.Option<{ readonly lineage: OrchestrationV2AppThreadLineage }>,
): boolean {
  if (teamThreadId === "") return false;
  return (
    threadId === teamThreadId ||
    (Option.isSome(thread) && thread.value.lineage.rootThreadId === teamThreadId)
  );
}
