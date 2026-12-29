import {
  getAddProjectInitialQuery,
  getNewProjectPathPreview,
} from "@t3tools/client-runtime/operations/projects";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { commonProjectParent } from "@t3tools/shared/path";

/** Where new projects usually go: the add-project folder setting, else beside the existing ones. */
export function defaultProjectBase(input: {
  readonly baseDirectorySetting: string | null | undefined;
  readonly projectRoots: ReadonlyArray<string>;
}): string {
  if ((input.baseDirectorySetting?.trim() ?? "").length > 0) {
    return getAddProjectInitialQuery(input.baseDirectorySetting);
  }
  const common = commonProjectParent(input.projectRoots);
  return common === null ? "~/" : getAddProjectInitialQuery(common);
}

/** The folder a new project gets: a readable slug of its name below the base. */
export function newProjectFolderPath(base: string, name: string): string {
  return getNewProjectPathPreview(base, name);
}

interface MoveTargetCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly workspaceRoot: string;
  readonly isScratch?: true;
}

/** Projects of the thread's environment it can move into: not General, not where it already is. */
export function moveTargetProjects<T extends MoveTargetCandidate>(input: {
  readonly projects: ReadonlyArray<T>;
  readonly environmentId: EnvironmentId;
  readonly currentProjectId: ProjectId;
  readonly scratchWorkspaceRoot: string | null | undefined;
}): T[] {
  return input.projects.filter(
    (project) =>
      project.environmentId === input.environmentId &&
      project.id !== input.currentProjectId &&
      !isScratchProject(project, input.scratchWorkspaceRoot),
  );
}
