import { type EnvironmentId, FilesystemBrowseError } from "@t3tools/contracts";
import { getFilesystemBrowsePath } from "@t3tools/client-runtime/state/filesystem";
import { resolvePastedPath } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import { XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useCabinetState } from "../data/useCabinet";
import { CabinetTree } from "./CabinetTree";
import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentPresentation } from "~/state/presentation";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { folderBrowseInput, folderSuggestions } from "./filesDrawer.logic";
import { RepoTree, type RepoTreeTarget } from "./RepoTree";

const FILES_DRAWER_OPEN_KEY = "nabilinc:sidebar:files-open";
const filesFolderKey = (environmentId: EnvironmentId) =>
  `nabilinc:sidebar:files-folder:${environmentId}`;
const COLLAPSED_HEIGHT_PX = 33;
const isFilesystemBrowseError = Schema.is(FilesystemBrowseError);

type FilesMode = "repo" | "cabinet";

/** Bottom third of the sidebar: the active project's files, collapsible to its header. */
export function FilesDrawer({ target }: { target: RepoTreeTarget | null }) {
  const gt = useGT();
  const [open, setOpen] = useLocalStorage(FILES_DRAWER_OPEN_KEY, true, Schema.Boolean);
  const [mode, setMode] = useState<FilesMode>("repo");
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = target?.environmentId ?? primaryEnvironmentId;
  const cabinetState = useCabinetState(target?.environmentId ?? null);
  const cabinetReady = cabinetState === "connected";
  const cabinetHint =
    target === null
      ? gt("Open a project to browse Cabinet.")
      : cabinetState === "disabled"
        ? gt("Turn Cabinet on in Settings")
        : cabinetState === "unauthorized"
          ? gt("Cabinet refused the token")
          : gt("Cabinet is disconnected");
  return (
    <section
      aria-label={gt("Files")}
      data-testid="files-drawer"
      className={cn(
        "flex shrink-0 flex-col border-t border-sidebar-border",
        open && "max-h-1/2 min-h-36",
      )}
      style={open ? { flexBasis: "30%" } : { height: COLLAPSED_HEIGHT_PX }}
    >
      <div className="flex h-[33px] shrink-0 items-center justify-between pr-2.5 pl-2.5">
        <button
          type="button"
          aria-expanded={open}
          className="flex h-full items-center gap-1 rounded-md px-1.5 text-10_5 font-semibold tracking-label text-sidebar-muted-foreground uppercase outline-none hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
          onClick={() => setOpen((value) => !value)}
        >
          <span aria-hidden className="w-2.5 text-4xs">
            {open ? "▾" : "▸"}
          </span>
          {gt("Files")}
        </button>
        <ToggleGroup
          aria-label={gt("File source")}
          value={[mode]}
          onValueChange={(next) => {
            if (next[0] === "repo") setMode("repo");
            if (next[0] === "cabinet") setMode("cabinet");
          }}
        >
          <Toggle value="repo">{gt("Repo")}</Toggle>
          {cabinetReady || mode === "cabinet" ? (
            <Toggle value="cabinet">{gt("Cabinet")}</Toggle>
          ) : (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Toggle value="cabinet" disabled>
                  {gt("Cabinet")}
                </Toggle>
              </TooltipTrigger>
              <TooltipPopup>{cabinetHint}</TooltipPopup>
            </Tooltip>
          )}
        </ToggleGroup>
      </div>
      {open ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {target && mode === "cabinet" ? (
            cabinetReady ? (
              <CabinetTree target={target} />
            ) : (
              <DrawerHint>{cabinetHint}</DrawerHint>
            )
          ) : environmentId !== null ? (
            <RepoFiles key={environmentId} environmentId={environmentId} target={target} />
          ) : (
            <DrawerHint>{gt("Open a project to browse its files.")}</DrawerHint>
          )}
        </div>
      ) : null}
    </section>
  );
}

function DrawerHint(props: { readonly children: string }) {
  return <p className="px-3 py-2 text-xs text-sidebar-muted-foreground">{props.children}</p>;
}

/** The active project's files, or any folder typed into the path box, until it is cleared. */
function RepoFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly target: RepoTreeTarget | null;
}) {
  const { environmentId, target } = props;
  const gt = useGT();
  const suggestionsId = useId();
  const [folder, setFolder] = useLocalStorage(filesFolderKey(environmentId), "", Schema.String);
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const access = useFilesystemReadAccess(environmentId);
  const { presentation } = useEnvironmentPresentation(environmentId);
  // Relative paths resolve against the active project.
  const relativeTo = target === null ? {} : { cwd: target.cwd };
  const folderQuery = useEnvironmentQuery(
    folder !== "" && access.canReadFiles
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: folderBrowseInput(folder), ...relativeTo },
        })
      : null,
  );
  const typed = useDebouncedValue(draft ?? "", 150);
  const browsePath = getFilesystemBrowsePath(
    typed,
    getEnvironmentBrowsePlatform(presentation?.serverConfig?.environment.platform.os),
    access.canReadFiles,
  );
  const suggestionsQuery = useEnvironmentQuery(
    draft !== null && browsePath.directoryPath !== ""
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browsePath.directoryPath, ...relativeTo },
        })
      : null,
  );
  const suggestions =
    draft === null || suggestionsQuery.data === null
      ? []
      : folderSuggestions(
          browsePath.directoryPath,
          browsePath.filterQuery,
          suggestionsQuery.data.entries,
        );

  const body =
    folder === "" ? (
      target ? (
        <RepoTree
          environmentId={environmentId}
          cwd={target.cwd}
          projectName={target.projectName}
          boardProjectId={target.projectId}
        />
      ) : (
        <DrawerHint>{gt("Type a folder path above to browse it.")}</DrawerHint>
      )
    ) : access.error !== null ? (
      <DrawerHint>{access.error}</DrawerHint>
    ) : folderQuery.data ? (
      <RepoTree
        environmentId={environmentId}
        cwd={folderQuery.data.parentPath}
        projectName={folderQuery.data.parentPath}
        hostFolder
        boardProjectId={target?.projectId ?? null}
      />
    ) : folderQuery.error ? (
      <DrawerHint>
        {isFilesystemBrowseError(folderQuery.failure) && folderQuery.failure.pathMissing
          ? gt("There's no folder at {folder}.", { folder })
          : folderQuery.error}
      </DrawerHint>
    ) : null;

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 px-2.5 pb-1.5">
        <div className="min-w-0 flex-1">
          <Input
            size="compact"
            aria-label={gt("Folder to browse")}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            list={suggestionsId}
            placeholder={target?.cwd ?? gt("Folder path, like ~/Code")}
            value={draft ?? folder}
            onFocus={() => setDraft(folder)}
            onChange={(event) =>
              setDraft((previous) => resolvePastedPath(previous ?? folder, event.target.value))
            }
            onBlur={() => {
              const next = (draft ?? folder).trim();
              setDraft(null);
              if (cancelled.current) cancelled.current = false;
              else if (next !== folder) setFolder(next);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key !== "Enter" && event.key !== "Escape") return;
              event.preventDefault();
              cancelled.current = event.key === "Escape";
              event.currentTarget.blur();
            }}
          />
          <datalist id={suggestionsId}>
            {suggestions.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
        </div>
        {folder !== "" ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Clear folder")}
            onClick={() => setFolder("")}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
      {body}
    </>
  );
}
