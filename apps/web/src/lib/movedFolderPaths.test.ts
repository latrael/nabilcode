import { describe, expect, it } from "vite-plus/test";

import { movedFolderOf, remapMovedPath, remapMovedLinks } from "./movedFolderPaths";

const move = { from: "/scratch/abc", to: "/code/notes" };

describe("movedFolderOf", () => {
  it.each([
    [{ folder: "/scratch/abc/", folderMoved: true }, "/code/notes/", move],
    [{ folder: "/scratch/abc", folderMoved: false }, "/code/notes", null],
    [null, "/code/notes", null],
    [{ folder: "/scratch/abc", folderMoved: true }, undefined, null],
    [{ folder: "/code/notes", folderMoved: true }, "/code/notes", null],
  ])("%j with root %s", (movedFrom, root, expected) => {
    expect(movedFolderOf(movedFrom, root)).toEqual(expected);
  });
});

describe("remapMovedPath", () => {
  it.each([
    ["/scratch/abc", "/code/notes"],
    ["/scratch/abc/a/b.md", "/code/notes/a/b.md"],
    ["/scratch/abcd/b.md", "/scratch/abcd/b.md"],
    ["/other/scratch/abc/b.md", "/other/scratch/abc/b.md"],
    ["a/b.md", "a/b.md"],
  ])("%s", (path, expected) => {
    expect(remapMovedPath(path, move)).toBe(expected);
  });

  it("follows Windows separators", () => {
    const windows = { from: "C:\\scratch\\abc", to: "D:\\code\\notes" };
    expect(remapMovedPath("C:\\scratch\\abc\\a.md", windows)).toBe("D:\\code\\notes\\a.md");
    expect(remapMovedPath("C:\\scratch\\abcd\\a.md", windows)).toBe("C:\\scratch\\abcd\\a.md");
  });
});

describe("remapMovedLinks", () => {
  it.each([
    [
      "See [plan](/scratch/abc/plan.md) and `/scratch/abc/src/a.ts`.",
      "See [plan](/code/notes/plan.md) and `/code/notes/src/a.ts`.",
    ],
    ["[folder](/scratch/abc) [near](/scratch/abcd)", "[folder](/code/notes) [near](/scratch/abcd)"],
    ["[a](file:///scratch/abc/a.md)", "[a](file:///code/notes/a.md)"],
    ['<img src="/scratch/abc/a.png">', '<img src="/code/notes/a.png">'],
    ["[a]: /scratch/abc/a.md", "[a]: /code/notes/a.md"],
    ...[
      "Moved from /scratch/abc to /code/notes, or `/scratch/abc` to `/code/notes`.",
      "```text\n/scratch/abc/a.md\n```",
      "`cat /scratch/abc/a.md`",
    ].map((written) => [written, written]),
    ["nothing to see", "nothing to see"],
  ])("%s", (text, expected) => {
    expect(remapMovedLinks(text, move)).toBe(expected);
  });

  it("maps percent-encoded link targets", () => {
    const spaced = { from: "/scratch/my notes", to: "/code/my notes" };
    expect(
      remapMovedLinks("[a](/scratch/my%20notes/a.md) [b](</scratch/my notes/b.md>)", spaced),
    ).toBe("[a](/code/my%20notes/a.md) [b](</code/my notes/b.md>)");
  });
});
