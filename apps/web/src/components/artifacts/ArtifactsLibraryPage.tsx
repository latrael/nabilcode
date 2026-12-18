import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { Toggle } from "~/components/ui/toggle";
import { useFileContextMenu } from "~/fileContextMenu";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadShells, useServerConfigs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ArtifactCard } from "./ArtifactCard";
import {
  ARTIFACT_FILTERS,
  ARTIFACT_TYPE_LABELS,
  type Artifact,
  type ArtifactFilterId,
  artifactChangeLabel,
  artifactFileName,
  artifactMatchesFilter,
  artifactTypeOf,
  chatFolderLabel,
} from "./artifacts.logic";
import { useLoadedThreadArtifactsStore } from "./runArtifacts";

/** Chat folders listed, newest first; each costs one directory read. */
const MAX_CHAT_FOLDERS = 40;

type OpenArtifact = (path: string, threadRef: ScopedThreadRef | null) => void;

function joinPath(root: string, relative: string) {
  return `${root.replace(/[\\/]+$/, "")}/${relative}`;
}

function shellUpdatedAt(shell: EnvironmentThreadShell | undefined) {
  return shell === undefined ? 0 : Date.parse(shell.updatedAt) || 0;
}

export function ArtifactsLibraryPage() {
  const router = useRouter();
  const environmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const scratchRoot =
    (environmentId === null ? undefined : serverConfigs.get(environmentId))?.scratchWorkspaceRoot ??
    null;
  const access = useFilesystemReadAccess(environmentId);
  const shells = useThreadShells();
  const loaded = useLoadedThreadArtifactsStore((state) => state.byThreadKey);
  const fileMenu = useFileContextMenu(environmentId);
  const [filter, setFilter] = useState<ArtifactFilterId | null>(null);

  const rootQuery = useEnvironmentQuery(
    environmentId !== null && scratchRoot !== null && access.canReadFiles
      ? projectEnvironment.listEntries({
          environmentId,
          input: { cwd: scratchRoot, directoryPath: "" },
        })
      : null,
  );
  const rootEntries = rootQuery.data?.entries ?? [];
  const chatFolders = rootEntries
    .filter((entry) => entry.kind === "directory" && !entry.path.includes("/"))
    .map((entry) => entry.path)
    .toSorted((left, right) => right.localeCompare(left))
    .slice(0, MAX_CHAT_FOLDERS);
  const looseFiles = rootEntries.filter(
    (entry) =>
      entry.kind === "file" && !entry.path.includes("/") && artifactTypeOf(entry.path) !== null,
  );

  const shellByFolder = new Map(
    shells.flatMap((shell) =>
      shell.worktreePath === null ? [] : [[shell.worktreePath.replace(/[\\/]+$/, ""), shell]],
    ),
  );
  const inScratchRoot = (path: string) =>
    scratchRoot !== null && path.startsWith(`${scratchRoot.replace(/[\\/]+$/, "")}/`);
  const shellByKey = new Map(
    shells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
  );
  const projectGroups = Object.values(loaded)
    .map((entry) => ({
      ...entry,
      shell: shellByKey.get(`${entry.threadRef.environmentId}:${entry.threadRef.threadId}`),
      artifacts: dedupeByPath(entry.artifacts.filter((artifact) => !inScratchRoot(artifact.path))),
    }))
    .filter((group) => group.artifacts.length > 0)
    .toSorted((left, right) => shellUpdatedAt(right.shell) - shellUpdatedAt(left.shell));

  const openArtifact: OpenArtifact = (path, threadRef) => {
    if (threadRef === null) {
      if (environmentId !== null && fileMenu.capabilities.canOpenDefault) {
        void fileMenu.activate("open", { environmentId, filePath: path, workspaceRoot: undefined });
      }
      return;
    }
    useRightPanelStore.getState().openFile(threadRef, path);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const nothingYet =
    !rootQuery.isPending &&
    chatFolders.length === 0 &&
    looseFiles.length === 0 &&
    projectGroups.length === 0;

  return (
    <SidebarInset
      {...workspaceAreaProps("artifacts", 1, "Artifacts")}
      role="main"
      className="min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto bg-paper">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 pt-6 pb-12 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-lg font-semibold text-ink">Artifacts</h1>
              {scratchRoot !== null ? (
                <p className="truncate text-xs text-ink-muted">{scratchRoot}</p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Type">
              <Toggle
                variant="pill"
                size="sm"
                pressed={filter === null}
                onPressedChange={() => setFilter(null)}
              >
                All
              </Toggle>
              {ARTIFACT_FILTERS.map((entry) => (
                <Toggle
                  key={entry.id}
                  variant="pill"
                  size="sm"
                  pressed={filter === entry.id}
                  onPressedChange={(pressed) => setFilter(pressed ? entry.id : null)}
                >
                  {entry.label}
                </Toggle>
              ))}
            </div>
          </div>

          {nothingYet ? (
            <p className="py-24 text-center text-sm text-ink-muted">
              Files your chats make will show up here.
            </p>
          ) : null}
          {rootQuery.error !== null && scratchRoot !== null ? (
            <p className="text-sm text-ink-muted">Could not read {scratchRoot}.</p>
          ) : null}

          {environmentId !== null && scratchRoot !== null
            ? chatFolders.map((folder) => {
                const shell = shellByFolder.get(joinPath(scratchRoot, folder));
                return (
                  <ChatFolderSection
                    key={folder}
                    environmentId={environmentId}
                    root={scratchRoot}
                    folder={folder}
                    title={shell?.title || chatFolderLabel(folder)}
                    threadRef={
                      shell === undefined
                        ? null
                        : { environmentId: shell.environmentId, threadId: shell.id }
                    }
                    filter={filter}
                    onOpen={openArtifact}
                  />
                );
              })
            : null}

          {scratchRoot !== null ? (
            <ArtifactSection
              title="General folder"
              artifacts={looseFiles.map((entry) =>
                folderArtifact(joinPath(scratchRoot, entry.path)),
              )}
              filter={filter}
              onOpen={(artifact) => openArtifact(artifact.path, null)}
            />
          ) : null}

          {projectGroups.map((group) => (
            <ArtifactSection
              key={`${group.threadRef.environmentId}:${group.threadRef.threadId}`}
              title={group.shell?.title || "Project thread"}
              artifacts={group.artifacts}
              filter={filter}
              onOpen={(artifact) => openArtifact(artifact.path, group.threadRef)}
            />
          ))}
        </div>
      </div>
    </SidebarInset>
  );
}

function dedupeByPath(artifacts: ReadonlyArray<Artifact>): ReadonlyArray<Artifact> {
  const byPath = new Map<string, Artifact>();
  for (const artifact of artifacts) {
    byPath.delete(artifact.path);
    byPath.set(artifact.path, artifact);
  }
  return [...byPath.values()].toReversed();
}

function folderArtifact(path: string): Artifact {
  return {
    path,
    name: artifactFileName(path),
    type: artifactTypeOf(path) ?? "md",
    change: "saved",
    runId: null,
  };
}

function ChatFolderSection(props: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly folder: string;
  readonly title: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly filter: ArtifactFilterId | null;
  readonly onOpen: OpenArtifact;
}) {
  const query = useEnvironmentQuery(
    projectEnvironment.listEntries({
      environmentId: props.environmentId,
      input: { cwd: props.root, directoryPath: props.folder },
    }),
  );
  const prefix = `${props.folder}/`;
  const artifacts = (query.data?.entries ?? [])
    .filter(
      (entry) =>
        entry.kind === "file" &&
        entry.path.startsWith(prefix) &&
        !entry.path.slice(prefix.length).includes("/") &&
        artifactTypeOf(entry.path) !== null,
    )
    .map((entry) => folderArtifact(joinPath(props.root, entry.path)));
  return (
    <ArtifactSection
      title={props.title}
      artifacts={artifacts}
      filter={props.filter}
      onOpen={(artifact) => props.onOpen(artifact.path, props.threadRef)}
    />
  );
}

function ArtifactSection(props: {
  readonly title: string;
  readonly artifacts: ReadonlyArray<Artifact>;
  readonly filter: ArtifactFilterId | null;
  readonly onOpen: (artifact: Artifact) => void;
}) {
  const visible = props.artifacts.filter((artifact) =>
    artifactMatchesFilter(artifact.type, props.filter),
  );
  if (visible.length === 0) return null;
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="truncate text-xs font-semibold text-ink-muted">{props.title}</h2>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((artifact) => (
          <ArtifactCard
            key={artifact.path}
            name={artifact.name}
            type={artifact.type}
            meta={
              artifact.runId === null
                ? ARTIFACT_TYPE_LABELS[artifact.type]
                : `${artifactChangeLabel(artifact.change)} · ${ARTIFACT_TYPE_LABELS[artifact.type]}`
            }
            onOpen={() => props.onOpen(artifact)}
          />
        ))}
      </div>
    </section>
  );
}
