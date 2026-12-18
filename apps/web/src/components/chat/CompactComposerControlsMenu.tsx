import type { RuntimeMode } from "@t3tools/contracts";
import { memo, useRef } from "react";
import {
  ArchiveIcon,
  AtSignIcon,
  EllipsisIcon,
  InboxIcon,
  RotateCcwIcon,
  SlashIcon,
  UsersIcon,
} from "lucide-react";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";

/**
 * The composer's "⋯": the controls that are not needed for every message. Anything active
 * (a stash, an armed fresh session, a non-default permission mode) also surfaces on its own.
 */
export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  /** The menu answers composer.mode while no permissions chip is showing. */
  ownsModeShortcut: boolean;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onInsertMention: () => void;
  onInsertSlashCommand: () => void;
  canStash: boolean;
  stashShortcutLabel: string | null;
  onStash: () => void;
  stashedCount: number;
  onOpenStash: () => void;
  onFreshSession: (() => void) | undefined;
  /** Several models answer one message in turn; offered on new threads only. */
  multipleModels: { readonly active: boolean; readonly onToggle: () => void } | null;
}) {
  const composerFloatingLayerProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            size={size}
            className="shrink-0 border-transparent data-popup-open:bg-accent"
            aria-label="More composer controls"
            data-composer-overflow="true"
            data-composer-shortcut={props.ownsModeShortcut ? "composer.mode" : undefined}
          />
        }
      >
        <ComposerControlIcon icon={EllipsisIcon} size={size} />
      </MenuTrigger>
      <MenuPopup align="end" side="top" {...composerFloatingLayerProps}>
        <MenuItem onClick={props.onInsertMention}>
          <AtSignIcon />
          Mention a file or note
        </MenuItem>
        <MenuItem onClick={props.onInsertSlashCommand}>
          <SlashIcon />
          Commands
        </MenuItem>
        {props.multipleModels ? (
          <MenuCheckboxItem
            checked={props.multipleModels.active}
            onCheckedChange={props.multipleModels.onToggle}
          >
            <span className="flex items-center gap-2">
              <UsersIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              Ask several models
            </span>
          </MenuCheckboxItem>
        ) : null}
        <MenuSeparator />
        <MenuItem disabled={!props.canStash} onClick={props.onStash}>
          <ArchiveIcon />
          Stash this draft
          {props.stashShortcutLabel ? (
            <MenuShortcut>{props.stashShortcutLabel}</MenuShortcut>
          ) : null}
        </MenuItem>
        {props.stashedCount > 0 ? (
          <MenuItem onClick={props.onOpenStash}>
            <InboxIcon />
            Stashed drafts
            <MenuItemDetail>{props.stashedCount}</MenuItemDetail>
          </MenuItem>
        ) : null}
        {props.onFreshSession ? (
          <MenuItem onClick={props.onFreshSession}>
            <RotateCcwIcon />
            Start a fresh session
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.runtimeModeOptions}
          onRuntimeModeChange={props.onRuntimeModeChange}
        />
      </MenuPopup>
    </Menu>
  );
});
