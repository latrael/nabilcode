import { SearchIcon, SquarePenIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { SidebarBrandRow } from "~/components/sidebar/SidebarChrome";
import { CabinetIngestDialog } from "./CabinetIngestDialog";
import type { RepoTreeTarget } from "./RepoTree";

function IngestProjectButton({ target }: { target: RepoTreeTarget | null }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={target === null}
        className="flex h-[22px] shrink-0 items-center gap-1.25 rounded-md border border-border bg-transparent px-2 text-2xs text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:opacity-50"
        onClick={() => setOpen(true)}
      >
        <span aria-hidden className="text-warning-foreground">
          +
        </span>
        {gt("Ingest Project")}
      </button>
      {open && target ? <IngestDialogHost target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function IngestDialogHost(props: { target: RepoTreeTarget; onClose: () => void }) {
  const { environmentId, projectId, projectName } = props.target;
  const linked = useEnvironmentSettings(
    environmentId,
    (settings) => settings.projectSettingsOverrides[projectId]?.cabinetProjectRef !== undefined,
  );
  return (
    <CabinetIngestDialog
      environmentId={environmentId}
      projectId={projectId}
      projectName={projectName}
      linked={linked}
      onClose={props.onClose}
    />
  );
}

export function CabinetSidebarHeader(props: {
  /** Power features off: the sidebar carries the brand, since there is no top bar. */
  showBrand: boolean;
  isElectron: boolean;
  /** Set only with power features on. */
  ingestTarget: RepoTreeTarget | null;
  newThreadDisabled: boolean;
  newThreadShortcut: string | null;
  searchShortcut: string | null;
  onNewThread: () => void;
  onSearch: () => void;
}) {
  const gt = useGT();
  return (
    <div className="pb-1.5">
      {props.showBrand ? (
        <SidebarBrandRow isElectron={props.isElectron} />
      ) : (
        <div className="h-2" />
      )}
      <div className="flex flex-col gap-1 px-2.5">
        <Button
          type="button"
          variant="outline"
          className="w-full justify-start"
          disabled={props.newThreadDisabled}
          onClick={props.onNewThread}
        >
          <SquarePenIcon aria-hidden />
          <span className="flex-1 text-left">{gt("New thread")}</span>
          {props.newThreadShortcut ? <Kbd aria-hidden>{props.newThreadShortcut}</Kbd> : null}
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          className="w-full justify-start"
          onClick={props.onSearch}
        >
          <SearchIcon aria-hidden />
          <span className="flex-1 text-left">{gt("Search threads")}</span>
          {props.searchShortcut ? <Kbd aria-hidden>{props.searchShortcut}</Kbd> : null}
        </Button>
        {props.ingestTarget ? (
          <div className="flex justify-end pt-0.5">
            <IngestProjectButton target={props.ingestTarget} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
