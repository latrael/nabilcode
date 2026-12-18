import { describe, expect, it } from "vite-plus/test";

import { buildLinkCapture, buildMessageCapture, truncateCaptureTitle } from "./saveToCabinet.logic";

describe("saveToCabinet capture inputs", () => {
  it("captures a message as a note titled by its thread", () => {
    expect(
      buildMessageCapture({ text: "Hello", threadTitle: "Plan the launch", projectRef: "p1" }),
    ).toEqual({
      kind: "note",
      text: "Hello",
      via: "nabilcode",
      title: "Plan the launch",
      projectId: "p1",
    });
  });

  it("omits an empty title and an unlinked project", () => {
    const input = buildMessageCapture({ text: "Hi", threadTitle: "  ", projectRef: undefined });
    expect(input).not.toHaveProperty("title");
    expect(input).not.toHaveProperty("projectId");
  });

  it("shortens long titles on one line", () => {
    const title = truncateCaptureTitle(`${"word ".repeat(40)}\nend`);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toContain("\n");
  });

  it("captures a link with its text as the title unless the text is the url", () => {
    expect(
      buildLinkCapture({ url: "https://a.dev", linkText: "A docs", projectRef: undefined }),
    ).toEqual({ kind: "link", url: "https://a.dev", via: "nabilcode", title: "A docs" });
    expect(
      buildLinkCapture({ url: "https://a.dev", linkText: "https://a.dev", projectRef: undefined }),
    ).not.toHaveProperty("title");
  });
});
