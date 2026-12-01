import type { OrchestrationV2Run, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "../orchestration-v2/ProjectionStore.ts";
import {
  delegatedTaskResultRun,
  delegatedTaskRuns,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const MAX_SOURCE_RUNS = 64;
const unknownSource = { unattended: true, untrusted: true } as const;

export interface RunProvenance {
  readonly unattended: boolean;
  readonly untrusted: boolean;
}

type RecordReader<E> = <K extends ProjectionRecordField>(
  threadId: ThreadId,
  fields: ReadonlyArray<K>,
  filter?: ProjectionRecordFilter,
) => Effect.Effect<ProjectionRecords<K>, E>;

export const runProvenanceWith = Effect.fn("runProvenanceWith")(function* <E>(
  getRecords: RecordReader<E>,
  threadId: ThreadId,
  run: OrchestrationV2Run,
) {
  const pending: Array<{
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly run?: OrchestrationV2Run;
  }> = [{ threadId, runId: run.id, run }];
  const visited = new Set<RunId>();
  let unattended = false;
  let untrusted = false;

  for (const source of pending) {
    if (visited.has(source.runId)) continue;
    if (visited.size >= MAX_SOURCE_RUNS) return unknownSource;
    visited.add(source.runId);

    const current =
      source.run ??
      (yield* getRecords(source.threadId, ["runs"], {
        runIds: [source.runId],
      })).runs.find((candidate) => candidate.id === source.runId);
    if (current === undefined) return unknownSource;
    const { messages } = yield* getRecords(source.threadId, ["messages"], {
      messageRunIds: [source.runId],
    });
    const initial =
      messages.find((message) => message.id === current.userMessageId) ??
      (yield* getRecords(source.threadId, ["messages"], {
        messageIds: [current.userMessageId],
      })).messages.find((message) => message.id === current.userMessageId);
    if (initial === undefined) return unknownSource;

    const input = messages.includes(initial) ? messages : [...messages, initial];
    for (const message of input) {
      if (message.untrusted === true || message.context?.guest !== undefined) {
        untrusted = true;
        unattended = true;
      }
      if (message.unattended === true || message.scheduledTaskId !== undefined) unattended = true;
      if (
        message.id === initial.id &&
        message.creationSource === "server" &&
        message.delegatedCompletion === undefined &&
        current.restartContinuationOfRunId === undefined
      )
        unattended = true;

      const delivery = message.delegatedCompletion;
      if (delivery === undefined) continue;
      pending.push({ threadId: source.threadId, runId: delivery.parentRunId });
      const { subagents } = yield* getRecords(source.threadId, ["subagents"], {
        subagentIds: delivery.taskIds,
      });
      for (const id of delivery.taskIds) {
        const child = subagents.find((candidate) => candidate.id === id);
        if (child?.childThreadId == null) return unknownSource;
        const records = yield* getRecords(child.childThreadId, ["runs", "messages"], {
          messageRoles: ["user"],
        });
        const result = delegatedTaskResultRun(delegatedTaskRuns(records, child.id));
        if (result === undefined) return unknownSource;
        pending.push({ threadId: child.childThreadId, runId: result.id, run: result });
      }
    }
    if (current.restartContinuationOfRunId !== undefined) {
      pending.push({ threadId: source.threadId, runId: current.restartContinuationOfRunId });
    }
    if (untrusted && unattended) return unknownSource;
  }
  return { unattended, untrusted } satisfies RunProvenance;
});

export const runProvenance = Effect.fn("runProvenance")(function* (
  threadId: ThreadId,
  run: OrchestrationV2Run,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  return yield* runProvenanceWith(threads.getThreadRecords, threadId, run);
});

export const activeRun = Effect.fn("activeRun")(function* (
  threadId: ThreadId,
  providerInstanceId?: ProviderInstanceId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
  });
  return runs
    .filter(
      (run) =>
        ThreadManagementService.isActiveRun(run) &&
        (providerInstanceId === undefined || run.providerInstanceId === providerInstanceId),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
});
