import type { ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { nearestLimit } from "./nearLimit.logic";

const NOW = Date.parse("2026-01-01T12:00:00Z");

const provider = (
  name: string,
  windows: ReadonlyArray<{ usedPercent: number; resetsAt?: string }>,
  overrides: Partial<{ enabled: boolean; installed: boolean }> = {},
) =>
  ({
    instanceId: name,
    driver: name,
    displayName: name,
    enabled: true,
    installed: true,
    usageLimits: {
      windows: windows.map((window, index) => ({
        id: `w${index}`,
        kind: "session",
        label: `Window ${index}`,
        ...window,
      })),
    },
    ...overrides,
  }) as unknown as ServerProvider;

describe("nearestLimit", () => {
  it("stays quiet below the threshold", () => {
    expect(nearestLimit([provider("claude", [{ usedPercent: 79 }])], NOW)).toBeNull();
  });

  it("reports the fullest window across providers", () => {
    const result = nearestLimit(
      [
        provider("claude", [{ usedPercent: 82 }]),
        provider("codex", [{ usedPercent: 91.4 }, { usedPercent: 10 }]),
      ],
      NOW,
    );
    expect(result).toMatchObject({ providerName: "codex", usedPercent: 91, exhausted: false });
  });

  it("flags an exhausted window", () => {
    expect(nearestLimit([provider("claude", [{ usedPercent: 100 }])], NOW)?.exhausted).toBe(true);
  });

  it("ignores windows that already reset and providers that are off", () => {
    const providers = [
      provider("claude", [{ usedPercent: 95, resetsAt: "2026-01-01T11:00:00Z" }]),
      provider("codex", [{ usedPercent: 95 }], { enabled: false }),
      provider("agy", [{ usedPercent: 95 }], { installed: false }),
    ];
    expect(nearestLimit(providers, NOW)).toBeNull();
  });
});
