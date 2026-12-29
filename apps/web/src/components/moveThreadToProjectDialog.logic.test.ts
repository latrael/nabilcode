import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultProjectBase,
  moveTargetProjects,
  newProjectFolderPath,
} from "./moveThreadToProjectDialog.logic";

describe("defaultProjectBase", () => {
  it.each([
    ["the add-project setting wins", "/Users/me/Code", ["/srv/a/x"], "/Users/me/Code/"],
    ["the most common parent", "", ["/srv/a/x", "/srv/b/y", "/srv/b/z"], "/srv/b/"],
    ["the first parent on a tie", "  ", ["/srv/a/x", "/srv/b/y"], "/srv/a/"],
    ["trailing separators", "", ["/srv/a/x/", "/srv/a/y"], "/srv/a/"],
    ["Windows separators", "", ["C:\\code\\x", "C:\\code\\y"], "C:\\code\\"],
    ["home without projects", "", [], "~/"],
    ["home when every project sits at a root", "", ["/x", "C:\\y"], "~/"],
  ])("%s", (_name, baseDirectorySetting, projectRoots, expected) => {
    expect(defaultProjectBase({ baseDirectorySetting, projectRoots })).toBe(expected);
  });
});

describe("newProjectFolderPath", () => {
  it.each([
    ["~/", "My Notes: Q3!", "~/my-notes-q3"],
    ["/srv/a/", "Café déjà vu", "/srv/a/cafe-deja-vu"],
    ["C:\\code\\", "Site Redesign", "C:\\code\\site-redesign"],
    ["/srv/a", "   ", "/srv/a/project"],
    ["/srv/a/", "../../etc", "/srv/a/etc"],
  ])("%s + %s", (base, name, expected) => {
    expect(newProjectFolderPath(base, name)).toBe(expected);
  });
});

describe("moveTargetProjects", () => {
  const env = "env-1" as EnvironmentId;
  const project = (id: string, workspaceRoot: string, environmentId = env) => ({
    id: id as ProjectId,
    environmentId,
    workspaceRoot,
  });

  it("keeps the thread's environment, drops General and the thread's own project", () => {
    const projects = [
      project("current", "/code/current"),
      project("a", "/code/a"),
      project("other-env", "/code/b", "env-2" as EnvironmentId),
      project("scratch", "/data/scratch"),
      { ...project("flagged", "/code/flagged"), isScratch: true as const },
    ];
    expect(
      moveTargetProjects({
        projects,
        environmentId: env,
        currentProjectId: "current" as ProjectId,
        scratchWorkspaceRoot: "/data/scratch",
      }).map((candidate) => candidate.id),
    ).toEqual(["a"]);
  });
});
