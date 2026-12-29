import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { create } from "zustand";

import { movedFolderOf } from "~/lib/movedFolderPaths";
import { useProject, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import {
  type Artifact,
  type ArtifactContext,
  collectRunFileChanges,
  type RunFileChanges,
} from "./artifacts.logic";

const EMPTY_RUNS: ReadonlyMap<RunId, RunFileChanges> = new Map();
const EMPTY_RUNS_ATOM = Atom.make(EMPTY_RUNS).pipe(Atom.withLabel("thread-run-file-changes:empty"));

const runFileChangesAtomFamily = Atom.family((key: string) => {
  let previous: ReadonlyMap<RunId, RunFileChanges> | null = null;
  return Atom.make((get) => {
    const items = get(environmentThreadDetails.quietVisibleTurnItemsAtom(parseThreadKey(key)));
    previous = collectRunFileChanges(items, previous);
    return previous;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`thread-run-file-changes:${key}`));
});

function runFileChangesAtom(ref: ScopedThreadRef | null) {
  return ref === null ? EMPTY_RUNS_ATOM : runFileChangesAtomFamily(threadKey(ref));
}

/** Every run's file changes; changes only when the thread's structure does. */
export function useThreadRunFileChanges(ref: ScopedThreadRef | null) {
  return useAtomValue(runFileChangesAtom(ref));
}

/** One run's entry; a stable object while that run's items are unchanged. */
export function useRunFileChanges(ref: ScopedThreadRef | null, runId: RunId | null) {
  return useAtomValue(runFileChangesAtom(runId === null ? null : ref), (runs) =>
    runId === null ? undefined : runs.get(runId),
  );
}

export function useArtifactContext(
  ref: ScopedThreadRef | null,
  cwd: string | null,
): ArtifactContext {
  const thread = useQuietThreadShell(ref);
  const project = useProject(
    thread ? { environmentId: thread.environmentId, projectId: thread.projectId } : null,
  );
  const serverConfigs = useServerConfigs();
  const scratchRoot = thread
    ? serverConfigs.get(thread.environmentId)?.scratchWorkspaceRoot
    : undefined;
  return {
    cwd: cwd ?? thread?.worktreePath ?? project?.workspaceRoot ?? null,
    isChat: project !== null && isScratchProject(project, scratchRoot),
    movedFolder: movedFolderOf(thread?.source.movedFrom, project?.workspaceRoot),
    chatFolder: thread?.source.movedFrom?.folder ?? null,
  };
}

interface ThreadArtifactsEntry {
  readonly threadRef: ScopedThreadRef;
  readonly artifacts: ReadonlyArray<Artifact>;
}

/** Artifacts of threads opened this session, for the library; never fetched for it. */
export const useLoadedThreadArtifactsStore = create<{
  readonly byThreadKey: Readonly<Record<string, ThreadArtifactsEntry>>;
  readonly record: (threadRef: ScopedThreadRef, artifacts: ReadonlyArray<Artifact>) => void;
}>()((set) => ({
  byThreadKey: {},
  record: (threadRef, artifacts) =>
    set((state) => {
      const key = threadKey(threadRef);
      const current = state.byThreadKey[key];
      if (
        current !== undefined &&
        current.artifacts.length === artifacts.length &&
        current.artifacts.every(
          (artifact, index) =>
            artifact.path === artifacts[index]?.path &&
            artifact.runId === artifacts[index]?.runId &&
            artifact.change === artifacts[index]?.change,
        )
      ) {
        return state;
      }
      if (artifacts.length === 0 && current === undefined) return state;
      return { byThreadKey: { ...state.byThreadKey, [key]: { threadRef, artifacts } } };
    }),
}));
