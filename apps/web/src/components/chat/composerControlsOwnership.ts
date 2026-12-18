/**
 * Where the permissions chip shows, whether the mode block overflows, and which control answers
 * the composer.mode shortcut. The "⋯" menu always holds Permissions, so the chip only shows while
 * the mode differs from the default. The rule: composer.mode has one target.
 */
export function resolveComposerControlsOwnership(input: {
  /** Permissions hide while the mode is the default, or while the new-thread strip names it. */
  readonly matchesDefault: boolean;
  readonly collapsed: boolean;
  /** How many trailing blocks the width measurement hid. */
  readonly measuredHiddenBlockCount: number;
}) {
  const accessDisplay = input.matchesDefault
    ? ("hidden" as const)
    : input.collapsed
      ? ("icon" as const)
      : ("label" as const);
  const showModeBlock = accessDisplay !== "hidden";
  const modeHidden = showModeBlock && input.measuredHiddenBlockCount > 0;
  return {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: modeHidden ? 1 : 0,
    /** Without a visible chip, the overflow menu answers composer.mode. */
    overflowOwnsModeShortcut: !showModeBlock || modeHidden,
  };
}
