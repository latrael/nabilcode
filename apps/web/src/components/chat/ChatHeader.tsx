import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CheckCircle2Icon, ChevronDownIcon, EraserIcon } from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useCanShareWithGuest } from "./guestShareAvailability";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { CabinetContextChip } from "../../cabinet/board/cards/ThreadHeaderChips";
import { useDiffPanelStore } from "../../diffPanelStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { resolveChangesTotals } from "../GitActionsControl.logic";
import { useEnvironmentQuerySelector } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { ProviderDot, useProviderModelPresentation } from "./TimelineRowParts";
import { usePowerFeatures } from "~/powerFeatures";
import { TeamStrip } from "./TeamStrip";
import { GuestShareIndicator } from "./GuestShareControls";
import { settleSuggestionLabel } from "./settleSuggestion.logic";
import { useThreadActions } from "../../hooks/useThreadActions";
import { settleAndAdvance } from "../../settleAndAdvance";

/** The thread's current model: the one its next turn runs on. */
function HeaderModelLabel(props: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
}) {
  const presentation = useProviderModelPresentation(
    props.environmentId,
    props.providerInstanceId,
    props.model,
  );
  return (
    <span
      data-thread-header-model=""
      className="inline-flex min-w-0 shrink items-center gap-1.5 text-12_5 text-ink-muted"
    >
      <ProviderDot driverKind={presentation.driverKind} handle={presentation.handle} />
      <span className="truncate">{presentation.modelLabel ?? presentation.displayName}</span>
    </span>
  );
}

const statusOrNull = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  AsyncResult.getOrElse(result, () => null);

/** Branch and working changes, shown only for threads in a git workspace. */
function HeaderGitChips(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly branch: string | null;
  readonly onOpenDiff: () => void;
}) {
  const status = useEnvironmentQuerySelector(
    vcsEnvironment.status({ environmentId: props.environmentId, input: { cwd: props.cwd } }),
    statusOrNull,
  );
  if (status === null || !status.isRepo) return null;
  const branch = props.branch ?? status.refName;
  const totals = resolveChangesTotals(status);
  const stat = totals ? { additions: totals.insertions, deletions: totals.deletions } : null;
  return (
    <span className="flex min-w-0 shrink-[2] items-center gap-1.5">
      {branch ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex h-6 min-w-0 items-center rounded-full border border-line bg-surface px-2.5 font-mono text-2xs text-ink-muted" />
            }
          >
            <span className="truncate">⎇ {branch}</span>
          </TooltipTrigger>
          <TooltipPopup side="bottom">{branch}</TooltipPopup>
        </Tooltip>
      ) : null}
      {stat && hasNonZeroStat(stat) ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label="Open changes"
                onClick={props.onOpenDiff}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-line bg-surface px-2.5 text-2xs hover:border-ink-faint focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <DiffStatLabel additions={stat.additions} deletions={stat.deletions} layout="inline" />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Open changes</TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );
}

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  onNewThreadInProject: () => void;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
}: ChatHeaderProps) {
  const activeProjectName =
    activeProject && !activeProject.isScratch ? activeProject.title : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const showPowerFeatures = usePowerFeatures();
  const canShareWithGuest = useCanShareWithGuest(activeThreadEnvironmentId);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const cleanOutThread = useOrchestrationCommand(threadEnvironment.cleanOut, {
    reportFailure: false,
  });
  const threadShell = useQuietThreadShell(isServerThread ? activeThreadRef : null);
  const threadProjection = useQuietThreadProjection(isServerThread ? activeThreadRef : null);
  const [cleaningOutThreadKey, setCleaningOutThreadKey] = useState<string | null>(null);
  const activeThreadKey = `${activeThreadEnvironmentId}:${activeThreadId}`;
  const cleaningOut = cleaningOutThreadKey === activeThreadKey;
  const hasThreadHistory =
    (threadProjection?.projection.messages.length ?? 0) > 0 ||
    (threadProjection?.projection.visibleTurnItems.length ?? 0) > 0 ||
    (threadShell?.visibleItemCount ?? 0) > 0 ||
    (threadShell?.itemCount ?? 0) > 0;
  const hasActiveRun =
    threadRuntimeIsActive(threadShell?.runtime) ||
    (threadProjection?.projection.runs.some(
      (run) =>
        run.status === "preparing" ||
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    ) ??
      false);
  const canShowCleanOut = isServerThread && canOperateThread && hasThreadHistory;
  const gitCwd =
    activeProjectName === undefined ? null : (threadShell?.worktreePath ?? activeProjectCwd);
  const openWorkingDiff = () => {
    useDiffPanelStore.getState().selectGitScope(activeThreadRef, "branch");
    useRightPanelStore.getState().open(activeThreadRef, "diff");
  };
  const { settleThread } = useThreadActions();
  const settleLabel =
    isServerThread && canOperateThread && threadShell
      ? settleSuggestionLabel({
          settledOverride: threadShell.settledOverride,
          archivedAt: threadShell.archivedAt,
          runActive: hasActiveRun,
          needsAttention:
            threadShell.hasPendingApprovals ||
            threadShell.hasPendingUserInput ||
            threadShell.pendingSubagentRequest != null,
          latestRunStatus: threadShell.latestRun?.status ?? null,
          pullRequests: threadShell.pullRequests,
        })
      : null;
  const handleSettle = () => {
    if (settleAndAdvance(activeThreadRef)) return;
    void settleThread(activeThreadRef).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to settle thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const handleCleanOut = () => {
    if (
      cleaningOut ||
      hasActiveRun ||
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setCleaningOutThreadKey(activeThreadKey);
    void cleanOutThread({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId },
    }).then((result) => {
      setCleaningOutThreadKey((current) => (current === activeThreadKey ? null : current));
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to clean out thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    parentThreadLink,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to rename thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show([{ id: "project-settings", label: "Project settings", icon: "settings" }], {
          x: event.clientX,
          y: event.clientY,
        })
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY });
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      setRenaming(null);
    }
  };
  return (
    <div
      ref={breadcrumbContainerRef}
      className={cn(
        "flex h-11 min-w-0 flex-1 items-center gap-2.5",
        rightPanelOpen ? "pr-10" : "pr-24",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      <WorkspaceBreadcrumb
        ariaLabel="Thread breadcrumb"
        className="shrink overflow-clip [overflow-clip-margin:2px]"
      >
        {parentThreadLink ? (
          <>
            <WorkspaceBreadcrumbItem>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Open parent thread: ${parentThreadLink.title}`}
                      onClick={() => onOpenThread(parentThreadLink.threadId)}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {parentThreadLink.title}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}
                </TooltipTrigger>
                <TooltipPopup side="top">{parentThreadLink.title}</TooltipPopup>
              </Tooltip>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        <WorkspaceBreadcrumbItem current className="min-w-10 shrink">
          {renamingTitle !== null ? (
            <input
              autoFocus
              dir="auto"
              aria-label="Thread title"
              className="min-w-0 flex-1 rounded-sm bg-transparent text-14_5 font-semibold text-ink outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
              defaultValue={renamingTitle}
              onBlur={(event) => {
                if (renameCommittedRef.current) return;
                if (
                  event.relatedTarget instanceof HTMLElement &&
                  event.relatedTarget.closest("button")
                ) {
                  setRenaming(null);
                  return;
                }
                commitRename(event.currentTarget.value);
              }}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={handleRenameKeyDown}
            />
          ) : isServerThread ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={`Thread actions for ${activeThreadTitle}`}
                    aria-haspopup="menu"
                    onClick={openMenuFromTitle}
                    onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                    className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                  <span
                    data-slot="workspace-breadcrumb-text"
                    className="block truncate text-14_5 font-semibold text-ink"
                  >
                    {activeThreadTitle}
                  </span>
                </h2>
                <ChevronDownIcon
                  aria-hidden
                  data-thread-title-chevron
                  className="size-3.5 shrink-0 text-ink-faint opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100"
                />
              </TooltipTrigger>
              <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <h2
                    aria-label={activeThreadTitle}
                    className="min-w-0 flex-1"
                    dir={textDirection(activeThreadTitle)}
                  />
                }
              >
                <span
                  data-slot="workspace-breadcrumb-text"
                  className="block truncate text-14_5 font-semibold text-ink"
                >
                  {activeThreadTitle}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
            </Tooltip>
          )}
          {renamingTitle === null && activeThreadLinkOrigin ? (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="info" size="sm" />}>
                From {activeThreadLinkOrigin}
              </TooltipTrigger>
              <TooltipPopup side="top">
                Started by an agent on {activeThreadLinkOrigin} through a linked environment.
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbItem className="shrink font-normal text-ink-muted">
          <span aria-hidden className="me-1.5">
            ·
          </span>
          {activeProjectName !== undefined ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={`New thread in ${activeProjectName}`}
                    onClick={onNewThreadInProject}
                    className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm hover:text-ink focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                <MiddleTruncate
                  data-slot="workspace-breadcrumb-text"
                  value={activeProjectName}
                  showTitle={false}
                  variant="cap-aligned"
                />
              </TooltipTrigger>
              <TooltipPopup side="top">New thread in {activeProjectName}</TooltipPopup>
            </Tooltip>
          ) : (
            <span data-slot="workspace-breadcrumb-text">Chat</span>
          )}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {isServerThread && threadShell ? (
        <HeaderModelLabel
          environmentId={activeThreadEnvironmentId}
          providerInstanceId={threadShell.modelSelection.instanceId}
          model={threadShell.modelSelection.model}
        />
      ) : null}
      {isServerThread && gitCwd !== null ? (
        <HeaderGitChips
          environmentId={activeThreadEnvironmentId}
          cwd={gitCwd}
          branch={threadShell?.branch ?? null}
          onOpenDiff={openWorkingDiff}
        />
      ) : null}
      <span aria-hidden className="flex-1" />
      {settleLabel !== null ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Settle thread"
                onClick={handleSettle}
              />
            }
          >
            <CheckCircle2Icon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{settleLabel}</TooltipPopup>
        </Tooltip>
      ) : null}
      {canShowCleanOut ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Clean out thread"
                disabled={hasActiveRun || cleaningOut}
                onClick={handleCleanOut}
              />
            }
          >
            <EraserIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            Clear this thread's history and reset agent context
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {isServerThread ? <CabinetContextChip threadRef={activeThreadRef} /> : null}
      {isServerThread && showPowerFeatures ? (
        <TeamStrip environmentId={activeThreadEnvironmentId} threadId={activeThreadId} />
      ) : null}
      {isServerThread && showPowerFeatures ? (
        <GuestShareIndicator threadRef={activeThreadRef} />
      ) : null}
    </div>
  );
});
