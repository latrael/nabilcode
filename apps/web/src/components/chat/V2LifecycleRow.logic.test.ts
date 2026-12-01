import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { ProviderInstanceId } from "@t3tools/contracts";

import { subagentResumedSince, teamTaskCaption } from "./V2LifecycleRow.logic";

const failedAt = "2026-10-09T12:21:00.000Z";
const beforeFailure = DateTime.makeUnsafe("2026-10-09T12:05:00.000Z");
const afterFailure = DateTime.makeUnsafe("2026-10-09T12:48:00.000Z");

describe("subagentResumedSince", () => {
  it("is true while it runs even when the notification was delivered after the resume", () => {
    expect(
      subagentResumedSince(
        { status: "running", startedAt: afterFailure },
        "2026-10-09T12:50:00.000Z",
      ),
    ).toBe(true);
  });

  // regression: #18099 a resumed subagent's old failure notification row showed failed instead of resumed
  it("is true once a run started after the notification has settled", () => {
    expect(subagentResumedSince({ status: "completed", startedAt: afterFailure }, failedAt)).toBe(
      true,
    );
  });

  it("is false for the run the notification reported on", () => {
    expect(subagentResumedSince({ status: "failed", startedAt: beforeFailure }, failedAt)).toBe(
      false,
    );
  });
});

describe("teamTaskCaption", () => {
  const fallbackFrom = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };

  it.each([
    ["an ordinary task", undefined, null, null, null],
    ["a member's task", { memberId: "builder" }, "Builder", null, "Builder"],
    ["a member gone from the roster", { memberId: "builder" }, null, null, "@builder"],
    [
      "a fallback with a known model",
      { memberId: "builder", fallbackFrom },
      "Builder",
      "GPT-6.1 Sol",
      "Builder · fell back from GPT-6.1 Sol",
    ],
    [
      "a fallback from a model the client no longer lists",
      { memberId: "builder", fallbackFrom },
      "Builder",
      null,
      "Builder · fell back from gpt-6.1-sol",
    ],
  ])("captions %s", (_name, team, memberLabel, fallbackModelName, expected) => {
    expect(teamTaskCaption({ team, memberLabel, fallbackModelName })).toBe(expected);
  });
});
