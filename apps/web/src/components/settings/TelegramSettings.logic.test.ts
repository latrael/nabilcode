import { describe, expect, it } from "vite-plus/test";

import { generateLinkCode, linkCommand, removeLinkedUser } from "./TelegramSettings.logic";

describe("generateLinkCode", () => {
  it("zero-pads to six digits", () => {
    expect(generateLinkCode(() => 42)).toBe("000042");
  });

  it("redraws values that would bias the modulo", () => {
    const draws = [0xffffffff, 1_234_567];
    expect(generateLinkCode(() => draws.shift() ?? 0)).toBe("234567");
  });
});

describe("telegram link helpers", () => {
  it("formats the link command", () => {
    expect(linkCommand("123456")).toBe("/link 123456");
  });

  it("removes one linked user and keeps the rest", () => {
    expect(removeLinkedUser(["1", "2", "3"], "2")).toEqual(["1", "3"]);
  });
});
