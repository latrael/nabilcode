import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

import FileBrowserPanel from "~/components/files/FileBrowserPanel";
import { boardKey } from "../board/board.logic";
import { useBoardStore } from "../board/boardStore";

export interface RepoTreeTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly projectName: string;
}

/**
 * A file tree: the project's, or with `hostFolder` any folder on the environment's machine.
 * Markdown, PDF, and HTML files open as cards on the active project's board; other files do
 * nothing here, since the board has no viewer for them.
 */
export function RepoTree(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectName: string;
  readonly hostFolder?: boolean;
  /** The board files open on; null when no project is active. */
  readonly boardProjectId: ProjectId | null;
}) {
  const { environmentId, cwd, boardProjectId } = props;
  return (
    <FileBrowserPanel
      key={`${environmentId}:${cwd}`}
      environmentId={environmentId}
      cwd={cwd}
      projectName={props.projectName}
      hostFolder={props.hostFolder ?? false}
      selectedPath={null}
      selectedPathRevealId={0}
      workspaceMutationId={null}
      onOpenFile={(path) => {
        // A host folder hands over absolute paths, which board cards read from their own folder.
        if (boardProjectId === null) return;
        useBoardStore.getState().openFile(boardKey(environmentId, boardProjectId), path);
      }}
    />
  );
}
