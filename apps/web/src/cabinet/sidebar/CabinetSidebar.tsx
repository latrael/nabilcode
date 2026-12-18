import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useParams, useRouter, type AnyRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { usePowerFeatures } from "~/powerFeatures";
import { useCanShareWithGuest } from "~/components/chat/guestShareAvailability";
import { SidebarChromeFooter, SidebarChromeHeader } from "~/components/sidebar/SidebarChrome";
import { SidebarFolderDrop } from "~/components/sidebar/SidebarFolderDrop";
import { useActiveRowReveal, type SidebarRouteReveal } from "~/components/sidebar/routeReveal";
import {
  folderTerminalRouteParams,
  useFolderTerminalActions,
  type FolderTerminalStatus,
} from "~/components/terminal/folderTerminals";
import { Button } from "~/components/ui/button";
import { SidebarContent, useSidebar } from "~/components/ui/sidebar";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useFolderTerminalStore } from "~/folderTerminalStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useProjectGroupUpdate, useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useClientSettings } from "~/hooks/useSettings";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { useThreadActions } from "~/hooks/useThreadActions";
import { shortcutLabelForCommand } from "~/keybindings";
import { startNewThreadFromContext } from "~/lib/chatThreadActions";
import { attachSidebarTree } from "~/lib/sidebarTree";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { registerSettleAndAdvance } from "~/settleAndAdvance";
import { getSidebarProjectSettingsKey } from "~/sidebarProjectGrouping";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { useProjects, useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { liveShellEnvironmentIdsAtom } from "~/state/shell";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "~/threadRoutes";
import { boardKey } from "../board/board.logic";
import { useBoardStore } from "../board/boardStore";
import { useActiveProjectRef } from "../board/useActiveProjectRef";
import { CabinetPinnedCard } from "./CabinetPinnedCard";
import { CabinetProjectRow } from "./CabinetProjectRow";
import { CabinetSidebarHeader } from "./CabinetSidebarHeader";
import { CabinetTerminalRow } from "./CabinetTerminalRow";
import { CabinetThreadRow } from "./CabinetThreadRow";
import { FilesDrawer } from "./FilesDrawer";
import { SidebarArtifactsRow } from "./SidebarArtifactsRow";
import {
  folderTerminalKey,
  folderTerminalMembers,
  folderTerminalMenu,
  type FolderTerminalEntry,
  type FolderTerminalTarget,
} from "./folderTerminals.logic";
import type { RepoTreeTarget } from "./RepoTree";
import { cabinetThreadKey, useCabinetSidebarModel } from "./useCabinetSidebarModel";
import { useThreadNavigationShortcuts } from "./useThreadNavigationShortcuts";

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

const PARKED_ROW_KEY = "parked";
const PINNED_ROW_KEY = "pinned";
const HIDE_PROJECT_MENU_ID = "hide-project";

interface ThreadMenuRequest {
  readonly id: number;
  readonly threadRef: ScopedThreadRef;
  readonly projectCwd: string | null;
  readonly position: { readonly x: number; readonly y: number };
}

// One menu hook for the whole list: it carries every thread action, which is too heavy per row.
// Keyed per right-click, so each request mounts fresh and shows its menu once.
function ThreadMenuLauncher(props: {
  request: ThreadMenuRequest;
  onStartRename: (threadRef: ScopedThreadRef) => void;
}) {
  const { request } = props;
  const canShareWithGuest = useCanShareWithGuest(request.threadRef.environmentId);
  // Only a thread of the board's own project, and not the one the board's primary card shows.
  const board = useActiveProjectRef();
  const shell = useQuietThreadShell(request.threadRef);
  const threadKey = scopedThreadKey(request.threadRef);
  const primaryThreadKey = board === null ? null : scopedThreadKey(board.threadRef);
  // Chats from other projects open as cards too; the card shows which project it belongs to.
  const canOpenInCard =
    usePowerFeatures() && board !== null && shell !== null && threadKey !== primaryThreadKey;
  const { openMenu } = useThreadActionMenu({
    threadRef: request.threadRef,
    projectCwd: request.projectCwd,
    onStartRename: () => props.onStartRename(request.threadRef),
    ...(canOpenInCard
      ? {
          onOpenInCard: () =>
            useBoardStore
              .getState()
              .openThread(
                boardKey(board.environmentId, board.projectId),
                threadKey,
                primaryThreadKey,
              ),
        }
      : {}),
    canShareWithGuest,
  });
  const showMenu = useEffectEvent(() => openMenu(request.position));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the native context menu, an external system, once per right-click
  useEffect(() => {
    showMenu();
  }, []);
  return null;
}

function SidebarGroupLabel(props: {
  label: string;
  addLabel: string;
  addDisabled?: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="mx-1.5 flex h-7 items-center justify-between pt-2 pr-1.5 pl-2">
      <span className="text-xs font-semibold text-sidebar-muted-foreground">{props.label}</span>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={props.addLabel}
              disabled={props.addDisabled}
              onClick={props.onAdd}
            />
          }
        >
          <PlusIcon />
        </TooltipTrigger>
        <TooltipPopup>{props.addLabel}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

function ShowMoreRow(props: {
  parentKey: string;
  showingAll: boolean;
  hidden: number;
  onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <li>
      <button
        type="button"
        data-sidebar-row={`${props.parentKey}:more`}
        data-sidebar-parent={props.parentKey}
        className="mx-1.5 flex h-7 w-[calc(100%-0.75rem)] items-center rounded-lg pl-2.5 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
        onClick={props.onToggle}
      >
        {props.showingAll ? gt("Show less") : gt("Show more ({count})", { count: props.hidden })}
      </button>
    </li>
  );
}

function GeneralSectionHeader(props: {
  rowKey: string;
  expanded: boolean;
  threadCount: number;
  containsActiveThread: boolean;
  newChannelDisabled: boolean;
  showCount: boolean;
  label: string;
  newChannelLabel: string;
  onToggle: () => void;
  onNewChannel: () => void;
}) {
  return (
    <div className="group/general mx-1.5 flex h-8 items-center rounded-lg hover:bg-sidebar-row-hover">
      <button
        type="button"
        data-sidebar-row={props.rowKey}
        aria-expanded={props.expanded}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg pl-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
        onClick={props.onToggle}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform motion-reduce:transition-none",
            props.expanded && "rotate-90",
          )}
        />
        <span
          className={cn(
            "min-w-0 truncate text-13 font-semibold",
            props.containsActiveThread
              ? "text-sidebar-foreground"
              : "text-sidebar-muted-foreground",
          )}
        >
          {props.label}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1 pr-1.5">
        {props.showCount && props.threadCount > 0 ? (
          <span className="min-w-4 text-right text-2xs tabular-nums text-sidebar-muted-foreground">
            {props.threadCount}
          </span>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={props.newChannelLabel}
                disabled={props.newChannelDisabled}
                onClick={props.onNewChannel}
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipPopup>{props.newChannelLabel}</TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );
}

function ParkedGroupHeader(props: {
  expanded: boolean;
  count: number;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-sidebar-row={PARKED_ROW_KEY}
      aria-expanded={props.expanded}
      className="mx-1.5 mt-2 flex h-7 w-[calc(100%-0.75rem)] items-center gap-1.5 rounded-lg pl-2 text-left text-xs font-semibold text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
      onClick={props.onToggle}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          props.expanded && "rotate-90",
        )}
      />
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <span className="pr-2.5 text-2xs font-normal tabular-nums">{props.count}</span>
    </button>
  );
}

export default function CabinetSidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { settleThread } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const { updateProjectGroup } = useProjectGroupUpdate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const newThreadContext = useHandleNewThread();
  const { handleNewThread } = newThreadContext;

  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );

  const power = usePowerFeatures();
  const model = useCabinetSidebarModel({ routeThreadRef });
  const { routeRowThreadKey } = model;
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRowThreadKey);

  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const renamingOriginalTitleRef = useRef("");
  const [menuRequest, setMenuRequest] = useState<ThreadMenuRequest | null>(null);
  const menuRequestCountRef = useRef(0);

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    if (isMobile) setOpenMobile(false);
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const threadRefByKey = new Map(
    model.orderedThreads.map((thread) => [
      cabinetThreadKey(thread),
      scopeThreadRef(thread.environmentId, thread.id),
    ]),
  );
  const orderedThreadKeys = model.orderedThreads.map(cabinetThreadKey);
  const { jumpLabelByKey } = useThreadNavigationShortcuts({
    orderedThreadKeys,
    threadRefByKey,
    routeRowThreadKey,
    routeThreadRef,
    navigateToThread,
  });

  const projectThreadKeys = [
    ...model.pinned.map((card) => cabinetThreadKey(card.thread)),
    ...model.generalSection.threads.map(cabinetThreadKey),
    ...model.sections.flatMap((section) => section.threads.map(cabinetThreadKey)),
  ];
  const settleAndAdvanceThread = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      const index = projectThreadKeys.indexOf(threadKey);
      const nextKey =
        index === -1
          ? null
          : ([...projectThreadKeys.slice(index + 1), ...projectThreadKeys.slice(0, index)][0] ??
            null);
      const next = nextKey === null || nextKey === threadKey ? null : threadRefByKey.get(nextKey);
      const result = await settleThread(threadRef);
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Failed to settle thread"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            }),
          );
        }
        return;
      }
      if (readRouteThreadKey(router) !== threadKey) return;
      if (next) void navigateToThread(next);
      else void router.navigate({ to: "/" });
    })();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(settleAndAdvanceThread), [settleAndAdvanceThread]);

  const handleThreadContextMenu = (
    thread: EnvironmentThreadShell,
    position: { x: number; y: number },
  ) => {
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
    );
    menuRequestCountRef.current += 1;
    setMenuRequest({
      id: menuRequestCountRef.current,
      threadRef: scopeThreadRef(thread.environmentId, thread.id),
      projectCwd: project?.workspaceRoot ?? null,
      position,
    });
  };
  const startThreadRename = (threadRef: ScopedThreadRef) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    const thread = model.threads.find(
      (candidate) =>
        candidate.environmentId === threadRef.environmentId && candidate.id === threadRef.threadId,
    );
    renamingOriginalTitleRef.current = thread?.title ?? "";
    setRenamingKey(scopedThreadKey(threadRef));
  };
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingKey(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt("Thread title cannot be empty") });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to rename thread"),
            description: error instanceof Error ? error.message : gt("An error occurred."),
          }),
        );
      }
    })();
  };

  const folderTerminals = useFolderTerminalStore((store) => store.entries);
  const liveEnvironmentIds = useAtomValue(liveShellEnvironmentIdsAtom);
  const pruneFolderTerminals = useFolderTerminalStore((store) => store.prune);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops browser-stored entries of projects a live environment deleted
  useEffect(
    () => pruneFolderTerminals(liveEnvironmentIds, projects),
    [liveEnvironmentIds, projects, pruneFolderTerminals],
  );
  const routeTerminalKey = useParams({
    strict: false,
    select: (params) =>
      params.environmentId && params.projectId && params.terminalId
        ? folderTerminalKey({
            environmentId: params.environmentId as EnvironmentId,
            projectId: params.projectId as ProjectId,
            terminalId: params.terminalId,
          })
        : null,
  });
  const folderTerminalActions = useFolderTerminalActions();
  const navigateToFolderTerminal = (entry: FolderTerminalEntry) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({
      to: "/terminal/$environmentId/$projectId/$terminalId",
      params: folderTerminalRouteParams(entry),
    });
  };
  const createFolderTerminal = (target: FolderTerminalTarget) => {
    if (!readEnvironmentScope(target.environmentId, AuthTerminalOperateScope)) return;
    navigateToFolderTerminal(useFolderTerminalStore.getState().create(target));
  };
  // Archives like Settings > Projects, which stays the way back.
  const hideProject = (group: SidebarProjectSnapshot) => {
    void updateProjectGroup(
      group.memberProjects,
      { archived: true },
      gt("Failed to hide project"),
    ).then((result) => {
      if (result._tag === "Failure") return;
      toastManager.add({
        type: "success",
        title: gt("Project hidden"),
        description: gt("Unarchive it in Settings > Projects."),
        actionProps: {
          children: gt("Undo"),
          onClick: () =>
            void updateProjectGroup(
              group.memberProjects,
              { archived: false },
              gt("Failed to unarchive project"),
            ),
        },
      });
    });
  };
  /** `direct` starts the only terminal without a menu; the right-click menu also offers Hide project. */
  const openProjectMenu = (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    direct: boolean,
  ) => {
    const members = folderTerminalMembers(
      group.memberProjects.filter(
        (member) => power && readEnvironmentScope(member.environmentId, AuthTerminalOperateScope),
      ),
      model.threads,
    );
    const menu = folderTerminalMenu(members, {
      newTerminal: gt("New terminal"),
      inWorktree: gt("New terminal in worktree"),
      projectRoot: gt("Project root"),
      onMember: (label) => gt("New terminal on {label}", { label }),
    });
    const [onlyTarget] = menu.targets.values();
    if (direct && menu.targets.size === 1 && onlyTarget) {
      createFolderTerminal(onlyTarget);
      return;
    }
    const items =
      !direct && canPinProjectGroup(group)
        ? [
            ...menu.items,
            {
              id: HIDE_PROJECT_MENU_ID,
              label: gt("Hide project"),
              separatorBefore: menu.items.length > 0,
            },
          ]
        : menu.items;
    if (items.length === 0) return;
    void readLocalApi()
      ?.contextMenu.show(items, position)
      .then((clicked) => {
        if (clicked === HIDE_PROJECT_MENU_ID) {
          hideProject(group);
          return;
        }
        const target = clicked === null ? undefined : menu.targets.get(clicked);
        if (target) createFolderTerminal(target);
      });
  };
  const handleTerminalContextMenu = (
    entry: FolderTerminalEntry,
    status: FolderTerminalStatus | null,
    position: { x: number; y: number },
  ) => {
    const canOperate = readEnvironmentScope(entry.environmentId, AuthTerminalOperateScope);
    void readLocalApi()
      ?.contextMenu.show(
        [
          { id: "rename", label: gt("Rename") },
          ...(status !== null && status !== "running"
            ? [{ id: "restart", label: gt("Restart"), disabled: !canOperate }]
            : []),
          {
            id: "close",
            label: gt("Close terminal"),
            destructive: true,
            disabled: !canOperate,
            separatorBefore: true,
          },
        ],
        position,
      )
      .then((clicked) => {
        if (clicked === "rename") setRenamingKey(folderTerminalKey(entry));
        else if (clicked === "restart") folderTerminalActions.restart(entry);
        else if (clicked === "close") folderTerminalActions.close(entry);
      });
  };
  const commitTerminalRename = (entry: FolderTerminalEntry, name: string) => {
    setRenamingKey(null);
    const trimmed = name.trim();
    if (trimmed.length > 0 && trimmed !== entry.name) {
      useFolderTerminalStore.getState().rename(folderTerminalKey(entry), trimmed);
    }
  };

  const startThreadInProject = (group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    void handleNewThread(scopeProjectRef(group.environmentId, group.id));
  };
  const generalTargetEnvironmentId =
    scratchEnvironmentId(primaryEnvironmentId) ??
    primaryEnvironmentId ??
    liveEnvironmentIds.values().next().value ??
    null;
  const startGeneralChannel = () => {
    if (isMobile) setOpenMobile(false);
    if (model.generalSection.group) {
      void handleNewThread(
        scopeProjectRef(model.generalSection.group.environmentId, model.generalSection.group.id),
      );
      return;
    }
    if (generalTargetEnvironmentId !== null) {
      void startScratchThread(generalTargetEnvironmentId);
    }
  };
  const openProjectSettings = (group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({
      to: "/projects/$projectKey",
      params: {
        projectKey: getSidebarProjectSettingsKey(group, projectGroupingSettings, projects),
      },
    });
  };
  const handleNewThreadClick = () => {
    if (isMobile) setOpenMobile(false);
    // With no current or open project, such as when every project is archived, pick one.
    void startNewThreadFromContext({
      activeDraftThread: newThreadContext.activeDraftThread,
      activeThread: newThreadContext.activeThread ?? undefined,
      defaultProjectRef: newThreadContext.defaultProjectRef,
      handleNewThread,
    }).then((started) => {
      if (!started) openCommandPalette({ open: "new-thread-in" });
    });
  };

  // The drawer follows the open thread's project, else the first open project.
  const drawerTarget = ((): RepoTreeTarget | null => {
    const activeProjectRef = routeDraftThread
      ? { environmentId: routeDraftThread.environmentId, projectId: routeDraftThread.projectId }
      : routeRowThreadKey === null
        ? null
        : (() => {
            const thread = model.threads.find(
              (candidate) => cabinetThreadKey(candidate) === routeRowThreadKey,
            );
            return thread
              ? { environmentId: thread.environmentId, projectId: thread.projectId }
              : null;
          })();
    const activeProject = activeProjectRef
      ? projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        )
      : undefined;
    if (activeProject) {
      return {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        cwd: activeProject.workspaceRoot,
        projectName: activeProject.title,
      };
    }
    const group = model.sections.find((section) => section.expanded)?.group;
    return group
      ? {
          environmentId: group.environmentId,
          projectId: group.id,
          cwd: group.workspaceRoot,
          projectName: group.displayName,
        }
      : null;
  })();

  const renderThreadRow = (thread: EnvironmentThreadShell, parentKey: string) => {
    const threadKey = cabinetThreadKey(thread);
    return (
      <CabinetThreadRow
        key={threadKey}
        thread={thread}
        selected={routeRowThreadKey === threadKey}
        jumpLabel={jumpLabelByKey.get(threadKey) ?? null}
        parentKey={parentKey}
        renaming={renamingKey === threadKey}
        renameLabel={gt("Thread title")}
        showMemory={power}
        revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
        onNavigate={navigateToThread}
        onContextMenu={handleThreadContextMenu}
        onCommitRename={commitThreadRename}
        onCancelRename={() => setRenamingKey(null)}
      />
    );
  };

  // A closed folder still shows the open terminal, like the open thread.
  const sectionTerminals = (group: SidebarProjectSnapshot, expanded: boolean) =>
    power
      ? folderTerminals.filter(
          (entry) =>
            group.memberProjectRefs.some(
              (ref) =>
                ref.environmentId === entry.environmentId && ref.projectId === entry.projectId,
            ) &&
            (expanded || folderTerminalKey(entry) === routeTerminalKey),
        )
      : [];

  const searchShortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };

  // Browsers reserve mod+n, so only the desktop app prefers it.
  const newThreadOptions = isElectron ? { preferredKey: "n" } : undefined;
  const keybindingLabel =
    shortcutLabelForCommand(keybindings, "chat.new", newThreadOptions) ??
    shortcutLabelForCommand(keybindings, "chat.newLocal", newThreadOptions);

  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        fixedHeader={
          <CabinetSidebarHeader
            showBrand={!power}
            isElectron={isElectron}
            ingestTarget={power ? drawerTarget : null}
            newThreadDisabled={projects.length === 0}
            newThreadShortcut={keybindingLabel}
            searchShortcut={searchShortcut}
            onNewThread={handleNewThreadClick}
            onSearch={() => {
              closeMobileSidebar();
              openCommandPalette();
            }}
          />
        }
      >
        <div ref={attachSidebarTree} className="flex flex-col gap-0.5 pb-2" role="presentation">
          {model.pinned.length > 0 && power ? (
            <section
              data-testid="cabinet-pinned"
              aria-label={gt("Pinned")}
              className="mx-1.5 mb-1.5 rounded-lg p-1.5 ring-1 ring-sidebar-border ring-inset"
            >
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1.5">
                {model.pinned.map(({ thread, group }) => {
                  const threadKey = cabinetThreadKey(thread);
                  return (
                    <CabinetPinnedCard
                      key={threadKey}
                      thread={thread}
                      projectName={group.isScratch ? gt("Chats") : group.displayName}
                      selected={routeRowThreadKey === threadKey}
                      jumpLabel={jumpLabelByKey.get(threadKey) ?? null}
                      parentKey={PINNED_ROW_KEY}
                      renaming={renamingKey === threadKey}
                      renameLabel={gt("Thread title")}
                      revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
                      onNavigate={navigateToThread}
                      onContextMenu={handleThreadContextMenu}
                      onCommitRename={commitThreadRename}
                      onCancelRename={() => setRenamingKey(null)}
                    />
                  );
                })}
              </ul>
            </section>
          ) : null}
          {model.pinned.length > 0 && !power ? (
            <div data-testid="cabinet-pinned" className="pb-1">
              <div className="mx-1.5 flex h-7 items-center pt-2 pl-2 text-xs font-semibold text-sidebar-muted-foreground">
                {gt("Pinned")}
              </div>
              <ul className="flex flex-col gap-px">
                {model.pinned.map(({ thread }) => renderThreadRow(thread, PINNED_ROW_KEY))}
              </ul>
            </div>
          ) : null}
          <div data-testid="cabinet-general-section" className="pb-1">
            <GeneralSectionHeader
              rowKey={model.generalSection.key}
              expanded={model.generalSection.expanded}
              threadCount={model.generalSection.threadCount}
              showCount={power}
              containsActiveThread={model.generalSection.threads.some(
                (thread) => cabinetThreadKey(thread) === routeRowThreadKey,
              )}
              newChannelDisabled={
                model.generalSection.group === null && generalTargetEnvironmentId === null
              }
              label={gt("Chats")}
              newChannelLabel={gt("New chat")}
              onToggle={model.toggleGeneral}
              onNewChannel={startGeneralChannel}
            />
            {model.generalSection.threads.length > 0 ? (
              <ul className="flex flex-col gap-px">
                {model.generalSection.threads.map((thread) =>
                  renderThreadRow(thread, model.generalSection.key),
                )}
                {model.generalSection.more ? (
                  <ShowMoreRow
                    parentKey={model.generalSection.key}
                    showingAll={model.generalSection.more.showingAll}
                    hidden={model.generalSection.more.hidden}
                    onToggle={() => model.toggleShowAll(model.generalSection.key)}
                  />
                ) : null}
              </ul>
            ) : null}
          </div>
          <SidebarGroupLabel
            label={gt("Projects")}
            addLabel={gt("Add project")}
            onAdd={() => {
              closeMobileSidebar();
              openCommandPalette({ open: "add-project" });
            }}
          />
          {model.sections.map((section) => {
            const terminals = sectionTerminals(section.group, section.expanded);
            return (
              <div key={section.group.projectKey} data-testid="cabinet-project">
                <CabinetProjectRow
                  group={section.group}
                  expanded={section.expanded}
                  threadCount={section.threadCount}
                  containsActiveThread={
                    section.threads.some(
                      (thread) => cabinetThreadKey(thread) === routeRowThreadKey,
                    ) || terminals.some((entry) => folderTerminalKey(entry) === routeTerminalKey)
                  }
                  canPin={canPinProjectGroup(section.group)}
                  power={power}
                  onToggle={model.toggleProject}
                  onNewThread={startThreadInProject}
                  onOpenMenu={openProjectMenu}
                  onOpenSettings={openProjectSettings}
                  onTogglePin={toggleProjectGroupPin}
                />
                {terminals.length > 0 || section.threads.length > 0 ? (
                  <ul className="flex flex-col gap-px pl-3">
                    {section.threads.map((thread) =>
                      renderThreadRow(thread, section.group.projectKey),
                    )}
                    {section.more ? (
                      <ShowMoreRow
                        parentKey={section.group.projectKey}
                        showingAll={section.more.showingAll}
                        hidden={section.more.hidden}
                        onToggle={() => model.toggleShowAll(section.group.projectKey)}
                      />
                    ) : null}
                    {terminals.map((entry) => {
                      const terminalKey = folderTerminalKey(entry);
                      return (
                        <CabinetTerminalRow
                          key={terminalKey}
                          entry={entry}
                          selected={routeTerminalKey === terminalKey}
                          parentKey={section.group.projectKey}
                          renaming={renamingKey === terminalKey}
                          onNavigate={navigateToFolderTerminal}
                          onContextMenu={handleTerminalContextMenu}
                          onCommitRename={commitTerminalRename}
                          onCancelRename={() => setRenamingKey(null)}
                        />
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            );
          })}
          {model.sections.length === 0 ? (
            <p className="px-4 py-3 text-xs text-sidebar-muted-foreground">
              {gt("No projects yet.")}
            </p>
          ) : null}
          <SidebarArtifactsRow onNavigate={closeMobileSidebar} />
          {model.parkedCount > 0 ? (
            <div data-testid="cabinet-parked">
              <ParkedGroupHeader
                expanded={model.parkedExpanded}
                count={model.parkedCount}
                label={gt("Settled & snoozed")}
                onToggle={model.toggleParked}
              />
              <ul className="flex flex-col gap-px">
                {model.snoozed.map((thread) => renderThreadRow(thread, PARKED_ROW_KEY))}
                {model.settled.map((thread) => renderThreadRow(thread, PARKED_ROW_KEY))}
              </ul>
              {model.hiddenSettledCount > 0 ? (
                <button
                  type="button"
                  className="mx-1.5 mt-0.5 flex h-7 w-[calc(100%-0.75rem)] items-center rounded-lg pl-2.5 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
                  onClick={model.showMoreSettled}
                >
                  {model.settledLoading ? gt("Loading") : gt("Show more")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </SidebarContent>
      {power ? <FilesDrawer target={drawerTarget} /> : null}
      <SidebarChromeFooter />
      {menuRequest ? (
        <ThreadMenuLauncher
          key={menuRequest.id}
          request={menuRequest}
          onStartRename={startThreadRename}
        />
      ) : null}
    </SidebarFolderDrop>
  );
}
