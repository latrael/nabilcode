import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  artifactsFromFileChanges,
  shouldAutoOpenArtifact,
  threadArtifacts,
} from "./artifacts.logic";
import {
  useArtifactContext,
  useLoadedThreadArtifactsStore,
  useThreadRunFileChanges,
} from "./runArtifacts";

/**
 * Opens the first artifact of a run this view watched finish, and lists the thread's loaded
 * artifacts in the library.
 */
export function useArtifactAutoOpen(input: {
  /** Null for drafts and where the panel cannot show beside the chat. */
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  readonly cwd: string | null;
  readonly runningRunId: RunId | null;
  readonly latestRun: { readonly runId: RunId; readonly status: string } | null;
  readonly latestRunSettled: boolean;
}) {
  const { threadRef, enabled, runningRunId, latestRun, latestRunSettled } = input;
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const runs = useThreadRunFileChanges(threadRef);
  const context = useArtifactContext(threadRef, input.cwd);
  const watched = useRef<{ threadKey: string | null; runId: RunId | null }>({
    threadKey: null,
    runId: null,
  });

  const settledRunId = latestRunSettled ? (latestRun?.runId ?? null) : null;
  const settledRun = settledRunId === null ? undefined : runs.get(settledRunId);
  const settledArtifacts =
    settledRun === undefined || settledRunId === null
      ? []
      : artifactsFromFileChanges(settledRun.files, settledRunId, context);
  const firstArtifactPath = settledArtifacts[0]?.path ?? null;
  const artifactCount = settledArtifacts.length;
  const runCompleted = latestRun?.status === "completed";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a file surface in the right panel store once a run this view watched settles with artifacts
  useEffect(() => {
    if (watched.current.threadKey !== threadKey) {
      watched.current = { threadKey, runId: null };
    }
    if (runningRunId !== null) {
      watched.current.runId = runningRunId;
      return;
    }
    if (threadRef === null || !enabled || firstArtifactPath === null) return;
    const closedByHand =
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
        .closedByHand === true;
    if (
      !shouldAutoOpenArtifact({
        watchedRunId: watched.current.runId,
        settledRunId,
        runCompleted,
        artifactCount,
        closedByHand,
      })
    ) {
      return;
    }
    watched.current.runId = null;
    useRightPanelStore.getState().autoOpenFile(threadRef, firstArtifactPath);
  }, [
    artifactCount,
    enabled,
    firstArtifactPath,
    runCompleted,
    runningRunId,
    settledRunId,
    threadKey,
    threadRef,
  ]);

  const { cwd, isChat } = context;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors this thread's artifacts into the session store the library page reads
  useEffect(() => {
    if (threadRef === null) return;
    useLoadedThreadArtifactsStore
      .getState()
      .record(threadRef, threadArtifacts(runs, { cwd, isChat }));
  }, [cwd, isChat, runs, threadRef]);
}
