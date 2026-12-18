import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  matchesDefault: true,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

describe("resolveComposerControlsOwnership", () => {
  it("hides the chip at the default and lets the overflow menu answer composer.mode", () => {
    expect(resolveComposerControlsOwnership(base)).toMatchObject({
      accessDisplay: "hidden",
      showModeBlock: false,
      hiddenBlockCount: 0,
      overflowOwnsModeShortcut: true,
    });
  });

  it("shows a labelled chip that owns composer.mode when the mode differs", () => {
    expect(resolveComposerControlsOwnership({ ...base, matchesDefault: false })).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      overflowOwnsModeShortcut: false,
    });
  });

  it("gives a hidden chip's composer.mode back to the overflow menu", () => {
    const result = resolveComposerControlsOwnership({
      ...base,
      matchesDefault: false,
      measuredHiddenBlockCount: 1,
    });
    expect(result.hiddenBlockCount).toBe(1);
    expect(result.overflowOwnsModeShortcut).toBe(true);
  });

  it("shows the non-default chip as an icon in the compacted row", () => {
    const result = resolveComposerControlsOwnership({
      ...base,
      matchesDefault: false,
      collapsed: true,
    });
    expect(result.accessDisplay).toBe("icon");
  });
});
