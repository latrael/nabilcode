import { describe, expect, it } from "vite-plus/test";

import { foldGroupTurns, GROUP_TURN_TEXT } from "./composerNoteMode";

describe("foldGroupTurns", () => {
  it("shows a group message once, counting the agents queued behind it", () => {
    const folded = foldGroupTurns([
      { text: "@all plan it" },
      { text: GROUP_TURN_TEXT },
      { text: GROUP_TURN_TEXT },
      { text: "something else" },
    ]);
    expect(folded.map((item) => [item.text, item.followers])).toEqual([
      ["@all plan it", 2],
      ["something else", 0],
    ]);
  });

  it("keeps a group turn whose first message already ran", () => {
    expect(foldGroupTurns([{ text: GROUP_TURN_TEXT }]).map((item) => item.followers)).toEqual([0]);
  });
});
