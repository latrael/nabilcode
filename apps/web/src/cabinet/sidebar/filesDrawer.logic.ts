import type { FilesystemBrowseEntry } from "@t3tools/contracts";

/** A trailing separator makes `filesystem.browse` answer with the folder itself as `parentPath`. */
export const folderBrowseInput = (folder: string) => {
  const trimmed = folder.trim();
  if (trimmed === "~" || /[\\/]$/.test(trimmed)) return trimmed;
  return `${trimmed}${trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/"}`;
};

/**
 * Suggestions keep the folder as typed (`~/Co` → `~/Code/`), since a datalist only shows
 * options that contain the input's text.
 */
export const folderSuggestions = (
  directoryPath: string,
  filterQuery: string,
  entries: ReadonlyArray<FilesystemBrowseEntry>,
) => {
  const separator = directoryPath.endsWith("\\") ? "\\" : "/";
  const lowerFilter = filterQuery.toLowerCase();
  return entries
    .filter(
      (entry) =>
        (filterQuery.startsWith(".") || !entry.name.startsWith(".")) &&
        entry.name.toLowerCase().startsWith(lowerFilter),
    )
    .map((entry) => `${directoryPath}${entry.name}${separator}`);
};
