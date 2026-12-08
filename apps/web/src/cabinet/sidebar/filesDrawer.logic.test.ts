import { describe, expect, it } from "vite-plus/test";

import { folderBrowseInput, folderSuggestions } from "./filesDrawer.logic";

describe("folderBrowseInput", () => {
  it.each([
    ["~", "~"],
    ["~/Code", "~/Code/"],
    [" /Users/me/Code/ ", "/Users/me/Code/"],
    ["/", "/"],
    ["src", "src/"],
    ["C:\\Users\\me", "C:\\Users\\me\\"],
    ["C:/Users/me", "C:/Users/me/"],
  ])("%s → %s", (folder, input) => {
    expect(folderBrowseInput(folder)).toBe(input);
  });
});

describe("folderSuggestions", () => {
  const entries = [".git", "Code", "code-notes", "Documents"].map((name) => ({
    name,
    fullPath: `/Users/me/${name}`,
  }));

  it.each([
    ["~/", "", ["~/Code/", "~/code-notes/", "~/Documents/"]],
    ["~/", "co", ["~/Code/", "~/code-notes/"]],
    ["~/", ".", ["~/.git/"]],
    ["C:\\Users\\me\\", "Doc", ["C:\\Users\\me\\Documents\\"]],
  ])("%s with %s", (directoryPath, filterQuery, suggestions) => {
    expect(folderSuggestions(directoryPath, filterQuery, entries)).toEqual(suggestions);
  });
});
