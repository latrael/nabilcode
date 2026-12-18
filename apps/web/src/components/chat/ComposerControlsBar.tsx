import type { ChatComposerProps } from "./ChatComposer";
import type { PromptUltrathink } from "./TraitsPicker";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { type AppModelOption } from "../../modelSelection";
import { CircleAlertIcon } from "lucide-react";
import { ComposerControl } from "./ComposerControl";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ComposerFooterModeControls,
  ComposerModelPicker,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import { getDisplayModelName } from "./providerIconUtils";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { resolveComposerTraitsInput } from "./composerProviderState";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ComposerEffortPicker } from "./ComposerModelEffort";
import type { useComposerProviderModel } from "./useComposerProviderModel";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

// The model trigger stays filled while its popup is open.
const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

const SEGMENT =
  "h-7 cursor-pointer rounded-md px-2.5 font-semibold text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs sm:h-6";

/** Ask sends to the picked model; Note posts for the user and starts no turn. */
function AskNoteToggle(props: {
  noteMode: boolean;
  noteDisabledReason: string | null;
  onToggle: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Message type"
      data-composer-note-toggle="true"
      className={cn(
        "inline-flex shrink-0 rounded-lg p-0.5",
        props.noteMode ? "bg-note-label/15" : "bg-muted",
      )}
    >
      <button
        type="button"
        aria-pressed={!props.noteMode}
        className={SEGMENT}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          if (props.noteMode) props.onToggle();
        }}
      >
        Ask
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-pressed={props.noteMode}
              disabled={props.noteDisabledReason !== null}
              className={SEGMENT}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!props.noteMode) props.onToggle();
              }}
            />
          }
        >
          Note
        </TooltipTrigger>
        <TooltipPopup side="top">
          {props.noteDisabledReason ?? "A note for yourself. No model replies."}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

/**
 * The composer's controls row: Ask/Note, the model, its effort, and the permissions chip while
 * the mode differs from the default. Rendered in the expanded footer or the resting controls host.
 */
export function ComposerControlsBar(props: {
  environmentId: EnvironmentId;
  workspaceCwd: string | null;
  routeKind: ChatComposerProps["routeKind"];
  routeThreadRef: ChatComposerProps["routeThreadRef"];
  draftId: ChatComposerProps["draftId"];
  selectedProvider: ProviderDriverKind;
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  selectedProviderModels: ServerProvider["models"];
  composerModelOptions: ReturnType<typeof useComposerProviderModel>["composerModelOptions"];
  reportedModelSelection: ChatComposerProps["reportedModelSelection"];
  promptUltrathink: PromptUltrathink;
  onPromptEdit: (edit: (prompt: string) => string) => void;
  effortDisplay: EffortDisplay;
  /** The strip under a new thread names the permissions, so the row does not repeat them. */
  permissionsShownInStrip: boolean;
  compatibleRuntimeMode: RuntimeMode;
  defaultRuntimeMode: RuntimeMode | undefined;
  compatibleRuntimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  composerControlsCollapsed: boolean;
  composerControlsHidden: boolean;
  restingHiddenBlockCount: number;
  iconOnlyBlockCount: number;
  showProviderUnavailable: boolean;
  providerSetupInstanceId: ProviderInstanceId | undefined;
  onOpenProviderSetup: ChatComposerProps["onOpenProviderSetup"];
  providerCatalogPending: boolean;
  isSendBusy: boolean;
  multipleModelsEnabled: boolean;
  multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  onMultipleModelSelectionsChange: ChatComposerProps["onMultipleModelSelectionsChange"];
  selectedModelSelection: ModelSelection;
  onProviderModelSelect: ChatComposerProps["onProviderModelSelect"];
  activeThreadModelSelection: ChatComposerProps["activeThreadModelSelection"];
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ChatComposerProps["lockedProvider"];
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ChatComposerProps["keybindings"];
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  modelPickerIconClassName: string | undefined;
  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
  /** An @mention or the Team Lead: the message goes there instead of the picked model. */
  routingTarget?: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly matchedHandle: string | null;
    readonly matchedTargetLabel: string | null;
    readonly driverKind: ProviderDriverKind;
    readonly models: ServerProvider["models"];
    /** The target model's own draft or remembered options, never the selected model's. */
    readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
  } | null;
  noteMode: boolean;
  /** Set while Note cannot be chosen, such as during a group send. */
  noteDisabledReason: string | null;
  onToggleNoteMode: () => void;
}) {
  const {
    environmentId,
    routeKind,
    routeThreadRef,
    draftId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    selectedProviderModels,
    composerModelOptions,
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
    compatibleRuntimeMode,
    defaultRuntimeMode,
    compatibleRuntimeModeOptions,
    handleRuntimeModeChange,
    composerControlsCollapsed,
    composerControlsHidden,
    restingHiddenBlockCount: measuredHiddenBlockCount,
    iconOnlyBlockCount,
    showProviderUnavailable,
    providerSetupInstanceId,
    onOpenProviderSetup,
    providerCatalogPending,
    isSendBusy,
    multipleModelsEnabled,
    multipleModelSelections,
    onMultipleModelSelectionsChange,
    selectedModelSelection,
    onProviderModelSelect,
    activeThreadModelSelection,
    selectedModelForPickerWithCustomFallback,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    keybindings,
    modelOptionsByInstance,
    terminalOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    modelPickerIconClassName,
    getModelDisabledReason,
    routingTarget,
    noteMode,
  } = props;
  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode;
  const {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: restingHiddenBlockCount,
  } = resolveComposerControlsOwnership({
    matchesDefault: props.permissionsShownInStrip || accessMatchesDefault,
    collapsed: composerControlsCollapsed,
    measuredHiddenBlockCount,
  });
  const controlSize = composerControlsCollapsed ? "xs" : "sm";
  const applyThreadModelPick = useApplyThreadModelPick();
  const applyRouteThreadModelPick = useStableCallback(() => applyThreadModelPick(routeThreadRef));
  // No threadRef pick callback for a mention: its effort never changes the thread's own model.
  const traitsInput = routingTarget
    ? resolveComposerTraitsInput({
        provider: routingTarget.driverKind,
        instanceId: routingTarget.instanceId,
        ...(routeKind === "server" ? { threadRef: routeThreadRef } : {}),
        ...(routeKind === "draft" && draftId ? { draftId } : {}),
        model: routingTarget.model,
        models: routingTarget.models,
        modelOptions: routingTarget.options,
        promptUltrathink,
        onPromptEdit,
      })
    : resolveComposerTraitsInput({
        provider: selectedProvider,
        instanceId: selectedInstanceId,
        ...(routeKind === "server"
          ? { threadRef: routeThreadRef, onDraftModelOptionsChange: applyRouteThreadModelPick }
          : {}),
        ...(routeKind === "draft" && draftId ? { draftId } : {}),
        model: selectedModel,
        models: selectedProviderModels,
        modelOptions: composerModelOptions?.[selectedInstanceId],
        reportedModelSelection,
        promptUltrathink,
        onPromptEdit,
      });
  const restingBlockDefs = showModeBlock
    ? [
        {
          id: "mode",
          content: (
            <ComposerFooterModeControls
              runtimeMode={compatibleRuntimeMode}
              runtimeModeOptions={compatibleRuntimeModeOptions}
              size={controlSize}
              hidden={composerControlsHidden || restingHiddenBlockCount > 0}
              accessDisplay={accessDisplay}
              emphasized={!accessMatchesDefault}
              onRuntimeModeChange={handleRuntimeModeChange}
            />
          ),
        },
      ]
    : [];
  const pickedModelLabel = (() => {
    const option = modelOptionsByInstance
      .get(selectedInstanceId)
      ?.find((candidate) => candidate.slug === selectedModel);
    return option ? getDisplayModelName(option) : selectedModel;
  })();
  const targetModelLabel = routingTarget
    ? (() => {
        const option = modelOptionsByInstance
          .get(routingTarget.instanceId)
          ?.find((candidate) => candidate.slug === routingTarget.model);
        return option ? getDisplayModelName(option) : routingTarget.model;
      })()
    : null;
  // Only a target other than the picked model needs naming in the row.
  const routingTargetLabel =
    routingTarget && targetModelLabel
      ? routingTarget.matchedTargetLabel?.trim() ||
        (() => {
          const handle = routingTarget.matchedHandle?.trim() || null;
          return handle === null
            ? targetModelLabel
            : handle.includes("·") || handle.toLowerCase().includes(targetModelLabel.toLowerCase())
              ? handle
              : `${handle} · ${targetModelLabel}`;
        })()
      : null;
  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.
  const composerModelPicker = (
    <ComposerModelPicker
      environmentId={environmentId}
      workspaceCwd={props.workspaceCwd}
      compact={false}
      isComposerOwned
      popupAlign="start"
      disabled={providerCatalogPending || isSendBusy}
      multipleModelsEnabled={multipleModelsEnabled}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={onMultipleModelSelectionsChange}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={onProviderModelSelect}
      activeInstanceId={
        providerCatalogPending
          ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
          : selectedInstanceId
      }
      model={
        providerCatalogPending
          ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
          : selectedModelForPickerWithCustomFallback
      }
      lockedProvider={lockedProvider}
      lockedContinuationGroupKey={lockedContinuationGroupKey}
      instanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      size={controlSize}
      triggerClassName={cn(
        "group/model-trigger text-xs",
        MODEL_TRIGGER_STATES,
        composerControlsCollapsed ? "min-w-13 shrink text-xs!" : "min-w-13",
      )}
      footer={
        <p className="border-t border-border/70 px-3 py-2 text-muted-foreground text-xs">
          Switching keeps this thread's context.
        </p>
      }
      terminalOpen={terminalOpen}
      open={modelPickerOpen}
      instanceIndicatorBackground={
        composerControlsCollapsed
          ? "color-mix(in srgb, var(--chat-composer-glass-surface) var(--glass-opacity), transparent)"
          : "var(--contrast-input)"
      }
      {...(modelPickerIconClassName
        ? { activeProviderIconClassName: modelPickerIconClassName }
        : {})}
      onOpenChange={onModelPickerOpenChange}
      getModelDisabledReason={getModelDisabledReason}
      onOpenProviderSetup={onOpenProviderSetup}
    />
  );
  return showProviderUnavailable ? (
    <ComposerControl
      type="button"
      disabled={!providerSetupInstanceId}
      onClick={() => {
        if (providerSetupInstanceId) {
          onOpenProviderSetup(providerSetupInstanceId);
        }
      }}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {providerSetupInstanceId ? "Open provider settings" : "No provider available"}
    </ComposerControl>
  ) : (
    <>
      <AskNoteToggle
        noteMode={noteMode}
        noteDisabledReason={props.noteDisabledReason}
        onToggle={props.onToggleNoteMode}
      />
      {/* No model replies to a note, so the pickers step back while it is on. */}
      <div
        data-composer-model-controls="true"
        className={cn(
          "flex min-w-0 shrink items-center gap-0.5 transition-opacity",
          noteMode && "opacity-50",
        )}
      >
        {composerModelPicker}
        {routingTargetLabel ? (
          <span
            data-composer-routing-target="true"
            className="min-w-0 max-w-48 truncate text-2xs text-muted-foreground"
          >
            → <strong className="font-semibold">{routingTargetLabel}</strong>
          </span>
        ) : null}
        <ComposerEffortPicker
          // Another model gets its own popup state.
          key={
            routingTarget
              ? `${routingTarget.instanceId}:${routingTarget.model}`
              : `${selectedInstanceId}:${selectedModel}`
          }
          traits={traitsInput}
          effortDisplay={props.effortDisplay}
          size={controlSize}
          modelLabel={targetModelLabel ?? pickedModelLabel}
          disabled={providerCatalogPending || isSendBusy}
        />
      </div>
      {restingBlockDefs.map((def, index) => {
        const hidden = index >= restingBlockDefs.length - restingHiddenBlockCount;
        return (
          <div
            key={def.id}
            data-resting-block={def.id}
            data-composer-block-icon-only={
              index >= restingBlockDefs.length - iconOnlyBlockCount ? "true" : "false"
            }
            aria-hidden={hidden || undefined}
            inert={hidden || undefined}
            className={cn(
              "flex w-max min-w-max shrink-0 items-center gap-1",
              hidden && "pointer-events-none invisible absolute",
              index >= restingBlockDefs.length - iconOnlyBlockCount &&
                "[&_[data-composer-control-label]]:pointer-events-none [&_[data-composer-control-label]]:invisible [&_[data-composer-control-label]]:absolute [&_[data-composer-control-label]]:w-max [&_[data-composer-control-label]]:max-w-none [&_[data-composer-control-compact-icon]]:[visibility:inherit] [&_[data-composer-control-compact-icon]]:relative",
            )}
          >
            {def.content}
          </div>
        );
      })}
    </>
  );
}
