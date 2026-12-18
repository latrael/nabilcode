import { describe, expect, it } from "vite-plus/test";

import { buildCabinetProfilePriming, CABINET_PROFILE_MAX_BYTES } from "./cabinetPriming.ts";

describe("buildCabinetProfilePriming", () => {
  it("wraps the profile in a short block", () => {
    expect(buildCabinetProfilePriming("  I build small, simple tools.\n")).toBe(
      "## About the user (from Cabinet)\nI build small, simple tools.",
    );
  });

  it("caps the whole block at 1,500 bytes without splitting a character", () => {
    const block = buildCabinetProfilePriming("é".repeat(2_000))!;
    expect(Buffer.byteLength(block, "utf8")).toBeLessThanOrEqual(CABINET_PROFILE_MAX_BYTES);
    expect(Buffer.byteLength(block, "utf8")).toBeGreaterThan(CABINET_PROFILE_MAX_BYTES - 2);
    expect(block).not.toContain("\uFFFD");
    expect(buildCabinetProfilePriming("x".repeat(1_500))!.length).toBe(CABINET_PROFILE_MAX_BYTES);
  });

  it("is absent for a missing or blank profile", () => {
    expect(buildCabinetProfilePriming(undefined)).toBeUndefined();
    expect(buildCabinetProfilePriming(" \n ")).toBeUndefined();
  });
});
