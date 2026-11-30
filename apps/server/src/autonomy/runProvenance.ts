import type { OrchestrationV2Run, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** A turn may follow wakes back this far to find who started it. */
const MAX_WAKE_HOPS = 16;

export interface RunProvenance {
  /** Started with no one there: a schedule, a webhook, or a server message. */
  readonly unattended: boolean;
  /** Took input from outside the owner's control: a webhook, email, issue or external agent. */
  readonly untrusted: boolean;
}

/**
 * Who started a run. Wakes carry no source of their own, so a wake turn answers for the turn
 * it woke from. A message steered into a run counts as the run's input too.
 */
export const runProvenance = Effect.fn("runProvenance")(function* (
  threadId: ThreadId,
  run: OrchestrationV2Run,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  let current = run;
  let untrusted = false;
  for (let hop = 0; hop < MAX_WAKE_HOPS; hop++) {
    const { messages: runMessages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [current.id],
    });
    if (runMessages.some((message) => message.untrusted === true)) untrusted = true;
    const message =
      runMessages.find((candidate) => candidate.id === current.userMessageId) ??
      (yield* threads.getThreadRecords(threadId, ["messages"], {
        messageIds: [current.userMessageId],
      })).messages[0];
    if (message === undefined) return { unattended: false, untrusted } satisfies RunProvenance;
    if (message.untrusted === true) untrusted = true;
    if (message.scheduledTaskId !== undefined) {
      return { unattended: true, untrusted } satisfies RunProvenance;
    }
    const wokeFrom = message.delegatedCompletion?.parentRunId;
    if (wokeFrom === undefined) {
      return { unattended: message.creationSource === "server", untrusted } satisfies RunProvenance;
    }
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [wokeFrom] });
    if (runs[0] === undefined) return { unattended: false, untrusted } satisfies RunProvenance;
    current = runs[0];
  }
  return { unattended: false, untrusted } satisfies RunProvenance;
});

/** The newest active run in a thread, the one an MCP caller acts for. */
export const activeRun = Effect.fn("activeRun")(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
  });
  return runs
    .filter(ThreadManagementService.isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
});
