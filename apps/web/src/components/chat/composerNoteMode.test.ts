import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { foldGroupTurns, GROUP_TURN_TEXT, resolveLastAgentSelection } from "./composerNoteMode";

const claude: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
  options: [{ id: "effort", value: "high" }],
};
const codex: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const runs = [
  { ordinal: 2, modelSelection: claude },
  { ordinal: 1, modelSelection: codex },
];

describe("resolveLastAgentSelection", () => {
  it.each([
    ["the latest run's agent, with its effort", { runs }, claude],
    ["a note in a channel that never ran an agent", { runs: [] }, null],
    ["a note while note mode is on", { runs, noteMode: true }, null],
    ["a note when the last agent's instance is gone", { runs, isRoutable: () => false }, null],
  ])("%s", (_name, override, expected) => {
    expect(
      resolveLastAgentSelection({ noteMode: false, isRoutable: () => true, ...override }),
    ).toEqual(expected);
  });
});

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
