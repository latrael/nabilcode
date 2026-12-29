import { RunId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  artifactsFromFileChanges,
  artifactTypeOf,
  chatFolderLabel,
  collectRunFileChanges,
  linkedArtifactFiles,
  shouldAutoOpenArtifact,
} from "./artifacts.logic";

const RUN = RunId.make("run-1");
const OTHER_RUN = RunId.make("run-2");
const REPO = { cwd: "/Users/me/Code/app", isChat: false };
const CHAT = { cwd: "/Users/me/Code/artifacts/2026-12-17-resume-3f9a12bc", isChat: true };

const fileChange = (
  id: string,
  fields: {
    readonly fileName: string;
    readonly changes?: ReadonlyArray<{ operation: string; path: string }>;
    readonly status?: string;
    readonly runId?: RunId;
  },
) => ({
  item: {
    id: TurnItemId.make(id),
    type: "file_change",
    status: fields.status ?? "completed",
    runId: fields.runId ?? RUN,
    fileName: fields.fileName,
    ...(fields.changes === undefined ? {} : { changes: fields.changes }),
  },
});

const assistant = (id: string, runId: RunId = RUN) => ({
  item: { id: TurnItemId.make(id), type: "assistant_message", status: "completed", runId },
});

describe("artifactTypeOf", () => {
  it.each([
    ["/a/Résumé.PDF", "pdf"],
    ["page.htm", "html"],
    ["photo.jpeg", "jpg"],
    ["deck.pptx", "pptx"],
    ["diagram.mmd", "mmd"],
    ["src/main.ts", null],
    [".md", null],
    ["Makefile", null],
  ])("%s → %s", (path, type) => {
    expect(artifactTypeOf(path)).toBe(type);
  });
});

describe("artifactsFromFileChanges", () => {
  it.each([
    {
      name: "keeps renderable files, drops source files",
      files: [
        { path: "/Users/me/Code/app/report.pdf", operation: undefined },
        { path: "/Users/me/Code/app/src/index.ts", operation: undefined },
      ],
      context: REPO,
      expected: [["/Users/me/Code/app/report.pdf", "saved"]],
    },
    {
      name: "resolves relative paths against the thread folder",
      files: [{ path: "./out/chart.svg", operation: "add" }],
      context: REPO,
      expected: [["/Users/me/Code/app/out/chart.svg", "created"]],
    },
    {
      name: "skips node_modules and .git",
      files: [
        { path: "node_modules/pkg/README.md", operation: "add" },
        { path: "/Users/me/Code/app/.git/info.html", operation: "add" },
      ],
      context: REPO,
      expected: [],
    },
    {
      name: "an edited README in a code repo is noise",
      files: [{ path: "/Users/me/Code/app/README.md", operation: "update" }],
      context: REPO,
      expected: [],
    },
    {
      name: "Markdown under artifacts/ counts in a code repo",
      files: [{ path: "/Users/me/Code/app/artifacts/plan.md", operation: undefined }],
      context: REPO,
      expected: [["/Users/me/Code/app/artifacts/plan.md", "saved"]],
    },
    {
      name: "newly created Markdown counts in a code repo",
      files: [{ path: "/Users/me/Code/app/NOTES.md", operation: "add" }],
      context: REPO,
      expected: [["/Users/me/Code/app/NOTES.md", "created"]],
    },
    {
      name: "any Markdown counts in a chat",
      files: [{ path: "summary.md", operation: undefined }],
      context: CHAT,
      expected: [[`${CHAT.cwd}/summary.md`, "saved"]],
    },
    {
      name: "dedupes by path and keeps created over a later edit",
      files: [
        { path: "/tmp/r/page.html", operation: "add" },
        { path: "/tmp/r/page.html", operation: "update" },
      ],
      context: REPO,
      expected: [["/tmp/r/page.html", "created"]],
    },
    {
      name: "maps paths from a folder that moved to its project",
      files: [{ path: "/data/scratch/abc/report.pdf", operation: undefined }],
      context: { ...REPO, movedFolder: { from: "/data/scratch/abc", to: "/Users/me/Code/app" } },
      expected: [["/Users/me/Code/app/report.pdf", "saved"]],
    },
    {
      name: "keeps Markdown the thread wrote as a chat after it joins a project",
      files: [
        { path: "/data/scratch/abc/plan.md", operation: undefined },
        { path: "/repo/app/README.md", operation: undefined },
      ],
      context: { ...REPO, chatFolder: "/data/scratch/abc" },
      expected: [["/data/scratch/abc/plan.md", "saved"]],
    },
    {
      name: "a file made then deleted in the run drops out",
      files: [
        { path: "/tmp/r/draft.pdf", operation: "add" },
        { path: "/tmp/r/draft.pdf", operation: "delete" },
      ],
      context: REPO,
      expected: [],
    },
  ])("$name", ({ files, context, expected }) => {
    expect(
      artifactsFromFileChanges(files, RUN, context).map((artifact) => [
        artifact.path,
        artifact.change,
      ]),
    ).toEqual(expected);
  });

  it("names the file for the card", () => {
    const [artifact] = artifactsFromFileChanges(
      [{ path: "/Users/me/Code/artifacts/x/Nabil Djaber – Resume.pdf", operation: undefined }],
      RUN,
      CHAT,
    );
    expect(artifact).toMatchObject({ name: "Nabil Djaber – Resume.pdf", type: "pdf", runId: RUN });
  });
});

describe("collectRunFileChanges", () => {
  it("collects completed renderable changes and the reply that ends each run", () => {
    const runs = collectRunFileChanges(
      [
        assistant("a1"),
        fileChange("f1", { fileName: "/x/Resume.pdf" }),
        fileChange("f2", { fileName: "/x/app.ts" }),
        fileChange("f3", { fileName: "/x/pending.html", status: "running" }),
        fileChange("f4", {
          fileName: "/x/a.html",
          changes: [
            { operation: "add", path: "/x/a.html" },
            { operation: "update", path: "/x/b.ts" },
          ],
        }),
        assistant("a2"),
        fileChange("f5", { fileName: "/y/chart.png", runId: OTHER_RUN }),
      ],
      null,
    );
    expect(runs.get(RUN)).toMatchObject({
      finalAssistantItemId: "a2",
      files: [
        { path: "/x/Resume.pdf", operation: undefined },
        { path: "/x/a.html", operation: "add" },
      ],
    });
    expect(runs.get(OTHER_RUN)).toMatchObject({ finalAssistantItemId: null });
  });

  it("keeps an unchanged run's entry so readers skip re-rendering", () => {
    const items = [assistant("a1"), fileChange("f1", { fileName: "/x/Resume.pdf" })];
    const first = collectRunFileChanges(items, null);
    const second = collectRunFileChanges([...items, assistant("b1", OTHER_RUN)], first);
    expect(second.get(RUN)).toBe(first.get(RUN));
    const third = collectRunFileChanges([...items, assistant("a2")], second);
    expect(third.get(RUN)).not.toBe(first.get(RUN));
  });
});

describe("linkedArtifactFiles", () => {
  it("keeps renderable files linked by absolute path, for files a shell command wrote", () => {
    expect(
      linkedArtifactFiles(
        "PDF: [resume](/x/Jane%20Doe%20Resume.pdf), HTML: [page](</x/resume.html>), " +
          "again: [page](/x/resume.html), home: [c](~/Code/chart.png), " +
          "code: [app](/x/app.ts), relative: [r](out/chart.png), web: [w](https://a.b/c.pdf), " +
          "pill: `/x/Report final.docx`, command: `open /x/a.pdf`",
      ),
    ).toEqual([
      { path: "/x/Jane Doe Resume.pdf", operation: undefined },
      { path: "/x/resume.html", operation: undefined },
      { path: "~/Code/chart.png", operation: undefined },
      { path: "/x/Report final.docx", operation: undefined },
    ]);
  });
});

describe("shouldAutoOpenArtifact", () => {
  const base = {
    watchedRunId: RUN,
    settledRunId: RUN,
    runCompleted: true,
    artifactCount: 1,
    closedByHand: false,
  };
  it.each([
    { name: "a watched run that finished with an artifact", input: base, expected: true },
    {
      name: "history loaded on open was never watched",
      input: { ...base, watchedRunId: null },
      expected: false,
    },
    {
      name: "a different run settled",
      input: { ...base, settledRunId: OTHER_RUN },
      expected: false,
    },
    { name: "the run failed or stopped", input: { ...base, runCompleted: false }, expected: false },
    { name: "no artifacts", input: { ...base, artifactCount: 0 }, expected: false },
    {
      name: "the pane was closed by hand",
      input: { ...base, closedByHand: true },
      expected: false,
    },
  ])("$name", ({ input, expected }) => {
    expect(shouldAutoOpenArtifact(input)).toBe(expected);
  });
});

describe("chatFolderLabel", () => {
  it.each([
    ["2026-12-17-one-page-resume-3f9a12bc", "One page resume"],
    ["2026-12-17-screenshots", "Screenshots"],
    ["misc", "Misc"],
  ])("%s → %s", (folder, label) => {
    expect(chatFolderLabel(folder)).toBe(label);
  });
});
