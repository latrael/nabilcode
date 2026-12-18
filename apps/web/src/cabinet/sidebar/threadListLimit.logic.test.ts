import { describe, expect, it } from "vite-plus/test";

import { limitThreadList, THREAD_LIST_LIMIT } from "./threadListLimit.logic";

const threads = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("limitThreadList", () => {
  it("shows a short list whole, with nothing to toggle", () => {
    const result = limitThreadList(threads(THREAD_LIST_LIMIT), {
      showAll: false,
      keep: () => false,
    });
    expect(result).toEqual({ shown: threads(THREAD_LIST_LIMIT), canToggle: false });
  });

  it("cuts a long list to the first five and offers the rest", () => {
    const result = limitThreadList(threads(9), { showAll: false, keep: () => false });
    expect(result.shown).toEqual([0, 1, 2, 3, 4]);
    expect(result.canToggle).toBe(true);
  });

  it("keeps the open thread visible past the cut, in list order", () => {
    const result = limitThreadList(threads(9), { showAll: false, keep: (thread) => thread === 7 });
    expect(result.shown).toEqual([0, 1, 2, 3, 4, 7]);
  });

  it("shows everything once expanded", () => {
    const result = limitThreadList(threads(9), { showAll: true, keep: () => false });
    expect(result).toEqual({ shown: threads(9), canToggle: true });
  });
});
