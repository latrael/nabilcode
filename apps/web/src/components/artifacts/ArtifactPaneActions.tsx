import type { EnvironmentId } from "@t3tools/contracts";
import { CopyIcon, ExternalLinkIcon, FolderOpenIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useFileContextMenu } from "~/fileContextMenu";

function PaneAction(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly icon: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={props.label}
            className="shrink-0 [-webkit-app-region:no-drag]"
            size="icon-xs"
            variant="ghost-muted"
            onClick={props.onClick}
          />
        }
      >
        {props.icon}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

/** Open, reveal and copy for the file the panel shows; reveal and open need a host path. */
export function ArtifactPaneActions(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly onCopyPath: () => void;
}) {
  const fileMenu = useFileContextMenu(props.environmentId);
  const target = {
    environmentId: props.environmentId,
    filePath: props.path,
    workspaceRoot: undefined,
  };
  const hostPath = props.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(props.path);
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-artifact-pane-actions>
      {hostPath && fileMenu.capabilities.canOpenDefault ? (
        <PaneAction
          label="Open in default app"
          icon={<ExternalLinkIcon />}
          onClick={() => void fileMenu.activate("open", target)}
        />
      ) : null}
      {hostPath && fileMenu.capabilities.revealLabel ? (
        <PaneAction
          label={fileMenu.capabilities.revealLabel}
          icon={<FolderOpenIcon />}
          onClick={() => void fileMenu.activate("reveal-in-folder", target)}
        />
      ) : null}
      <PaneAction label="Copy path" icon={<CopyIcon />} onClick={props.onCopyPath} />
    </div>
  );
}
