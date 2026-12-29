import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  type ProjectGroupingSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { isAbsolutePath, resolvePastedPath } from "@t3tools/shared/path";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { readLocalApi } from "../localApi";
import {
  readProjects,
  useProjects,
  useQuietThreadShell,
  useServerConfigs,
  waitForProject,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiStateStore } from "../uiStateStore";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import {
  defaultProjectBase,
  moveTargetProjects,
  newProjectFolderPath,
} from "./moveThreadToProjectDialog.logic";
import {
  closeMoveThreadToProject,
  useMoveThreadToProjectRequest,
} from "./moveThreadToProjectDialogState";
import { sidebarFolderExpansionKeys } from "./Sidebar.logic";
import { ProjectFavicon } from "./ProjectFavicon";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "./ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

type Choice = "new" | "existing";

export function MoveThreadToProjectDialogHost() {
  const request = useMoveThreadToProjectRequest((state) => state.request);
  return request ? (
    <MoveThreadToProjectDialog key={request.session} threadRef={request.threadRef} />
  ) : null;
}

function failureMessage(
  result: { readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"] },
  fallback: string,
) {
  const cause = squashAtomCommandFailure(result);
  return cause instanceof Error && cause.message.length > 0 ? cause.message : fallback;
}

async function expandProjectInSidebar(
  ref: ScopedProjectRef,
  settings: ProjectGroupingSettings,
  primaryEnvironmentId: EnvironmentId | null,
) {
  // A project made a moment ago may not have reached this client yet.
  const project = await waitForProject(ref).catch(() => null);
  if (!project) return;
  const projects = readProjects();
  const physicalProjectKey = derivePhysicalProjectKey(project);
  const projectKey =
    buildPhysicalToLogicalProjectKeyMap({ projects, settings, primaryEnvironmentId }).get(
      physicalProjectKey,
    ) ?? deriveLogicalProjectKeyFromSettings(project, settings);
  useUiStateStore.getState().setProjectExpanded(
    sidebarFolderExpansionKeys({
      projectKey,
      memberProjects: [{ physicalProjectKey, workspaceRoot: project.workspaceRoot }],
    }),
    true,
  );
}

function MoveThreadToProjectDialog({ threadRef }: { threadRef: ScopedThreadRef }) {
  const id = useId();
  const thread = useQuietThreadShell(threadRef);
  const projects = useProjects();
  const serverConfig = useServerConfigs().get(threadRef.environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const createFromThread = useAtomCommand(projectEnvironment.createFromThread, {
    reportFailure: false,
  });
  const moveThread = useAtomCommand(projectEnvironment.moveThread, { reportFailure: false });
  const undoMoveThread = useAtomCommand(projectEnvironment.undoMoveThread, {
    reportFailure: false,
  });

  const targets = thread
    ? moveTargetProjects({
        projects,
        environmentId: threadRef.environmentId,
        currentProjectId: thread.projectId,
        scratchWorkspaceRoot: serverConfig?.scratchWorkspaceRoot,
      })
    : [];
  const [choice, setChoice] = useState<Choice>("new");
  const [name, setName] = useState(thread?.title ?? "");
  const [baseOverride, setBaseOverride] = useState<string | null>(null);
  const [pathOverride, setPathOverride] = useState<string | null>(null);
  const [initializeGit, setInitializeGit] = useState(true);
  const [targetId, setTargetId] = useState<ProjectId | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const base =
    baseOverride ??
    defaultProjectBase({
      baseDirectorySetting: serverConfig?.settings.addProjectBaseDirectory,
      projectRoots: targets.map((project) => project.workspaceRoot),
    });
  const folderPath = pathOverride ?? newProjectFolderPath(base, name);
  const target = targets.find((project) => project.id === targetId) ?? null;
  const canBrowse =
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined &&
    threadRef.environmentId === primaryEnvironmentId;
  const valid =
    thread !== null &&
    (choice === "new" ? name.trim().length > 0 && folderPath.trim().length > 0 : target !== null);

  const browse = async () => {
    const picked = await readLocalApi()?.dialogs.pickFolder(
      isAbsolutePath(base) ? { initialPath: base } : undefined,
    );
    if (!picked) return;
    setBaseOverride(picked);
    setPathOverride(null);
  };

  const fail = (message: string) => {
    setError(message);
    setSubmitting(false);
  };

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    setError(null);
    const { environmentId } = threadRef;
    if (choice === "new") {
      const title = name.trim();
      const result = await createFromThread({
        environmentId,
        input: {
          threadId: threadRef.threadId,
          title,
          workspaceRoot: folderPath.trim(),
          initializeGit,
        },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) setSubmitting(false);
        else fail(failureMessage(result, "Could not create the project."));
        return;
      }
      closeMoveThreadToProject();
      const { projectId, gitError } = result.value;
      toastManager.add(
        stackedThreadToast({
          type: gitError ? "warning" : "success",
          title: `Moved to ${title}`,
          ...(gitError ? { description: gitError } : {}),
        }),
      );
      void expandProjectInSidebar(
        scopeProjectRef(environmentId, projectId),
        groupingSettings,
        primaryEnvironmentId,
      );
      return;
    }
    if (target === null) return;
    const result: AtomCommandResult<{ readonly projectId: ProjectId }, unknown> = await moveThread({
      environmentId,
      input: { threadId: threadRef.threadId, projectId: target.id },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) setSubmitting(false);
      else fail(failureMessage(result, "Could not move the thread."));
      return;
    }
    closeMoveThreadToProject();
    toastManager.add({
      type: "success",
      title: `Moved to ${target.title}`,
      actionProps: {
        children: "Undo",
        onClick: () =>
          void undoMoveThread({ environmentId, input: { threadId: threadRef.threadId } }).then(
            (undone) => {
              if (undone._tag === "Success" || isAtomCommandInterrupted(undone)) return;
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Could not undo the move",
                  description: failureMessage(undone, "An error occurred."),
                }),
              );
            },
          ),
      },
    });
    void expandProjectInSidebar(
      scopeProjectRef(environmentId, target.id),
      groupingSettings,
      primaryEnvironmentId,
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeMoveThreadToProject();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Move to project</DialogTitle>
            <DialogDescription>Choose where this thread works from now on.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ToggleGroup
              aria-label="Where to move the thread"
              value={[choice]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "new" || value === "existing") {
                  setChoice(value);
                  setError(null);
                }
              }}
            >
              <Toggle value="new">New project</Toggle>
              <Toggle value="existing" disabled={targets.length === 0}>
                Existing project
              </Toggle>
            </ToggleGroup>

            {choice === "new" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${id}-name`}>Name</Label>
                  <Input
                    id={`${id}-name`}
                    autoFocus
                    value={name}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setName(event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${id}-path`}>Location</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id={`${id}-path`}
                      value={folderPath}
                      onChange={(event) =>
                        setPathOverride(resolvePastedPath(folderPath, event.target.value))
                      }
                      spellCheck={false}
                      autoComplete="off"
                    />
                    {canBrowse ? (
                      <Button type="button" variant="outline" onClick={() => void browse()}>
                        Browse
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-muted-foreground text-xs">
                    The thread&apos;s folder moves here and becomes the project.
                  </p>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={initializeGit}
                    onCheckedChange={(checked) => setInitializeGit(checked === true)}
                  />
                  Set up git
                </label>
              </>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label>Project</Label>
                <Combobox
                  items={targets}
                  autoHighlight
                  itemToStringLabel={(project) => project.title}
                  isItemEqualToValue={(a, b) => a.id === b.id}
                  value={target}
                  onValueChange={(project) => {
                    setTargetId(project?.id ?? null);
                    setError(null);
                  }}
                >
                  <ComboboxTrigger render={<Button type="button" variant="outline" />}>
                    {target ? <ProjectFavicon project={target} className="size-4" /> : null}
                    <span className="min-w-0 flex-1 truncate text-start">
                      {target?.title ?? "Choose a project"}
                    </span>
                    <ChevronsUpDownIcon className="opacity-60" />
                  </ComboboxTrigger>
                  <ComboboxPopup align="start">
                    <ComboboxSearchInput
                      aria-label="Search projects"
                      placeholder="Search projects"
                    />
                    <ComboboxEmpty>No matching projects.</ComboboxEmpty>
                    <ComboboxList>
                      {(project: (typeof targets)[number]) => (
                        <ComboboxItem key={project.id} value={project}>
                          <ProjectFavicon project={project} className="size-4" />
                          <span className="min-w-0 flex-1 truncate">{project.title}</span>
                          {project.id === targetId ? <CheckIcon className="ms-auto" /> : null}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxPopup>
                </Combobox>
                <p className="text-muted-foreground text-xs">
                  The thread&apos;s files stay in their old folder. The agent is told where they are
                  and moves over what the project needs.
                </p>
              </div>
            )}
            {error ? (
              <p className="break-words text-destructive-foreground text-sm">{error}</p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeMoveThreadToProject}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || submitting}>
              {choice === "new"
                ? submitting
                  ? "Creating…"
                  : "Create project"
                : submitting
                  ? "Moving…"
                  : "Move thread"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
