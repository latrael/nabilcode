import type { OrchestrationV2ThreadMovedFrom } from "@t3tools/contracts";

/** A folder that became a project's root, so paths under `from` now live under `to`. */
export interface MovedFolder {
  readonly from: string;
  readonly to: string;
}

/** Only a move that carried the folder along leaves old links to repair. */
export function movedFolderOf(
  movedFrom: Pick<OrchestrationV2ThreadMovedFrom, "folder" | "folderMoved"> | null | undefined,
  projectRoot: string | null | undefined,
): MovedFolder | null {
  if (!movedFrom?.folderMoved || !projectRoot) return null;
  const from = trimTrailingSeparators(movedFrom.folder);
  const to = trimTrailingSeparators(projectRoot);
  return from.length === 0 || to.length === 0 || from === to ? null : { from, to };
}

function trimTrailingSeparators(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.length === 0 ? path : trimmed;
}

export function isInsideFolder(path: string, folder: string): boolean {
  if (!path.startsWith(folder)) return false;
  const next = path[folder.length];
  return next === "/" || next === "\\";
}

/** Maps a path under the old folder to the new one; anything else comes back unchanged. */
export function remapMovedPath(path: string, move: MovedFolder): string {
  if (path === move.from) return move.to;
  return isInsideFolder(path, move.from) ? move.to + path.slice(move.from.length) : path;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const patternCache = new Map<string, RegExp>();

/** What comes right before a Markdown or HTML link target. */
const LINK_TARGET_START = String.raw`(?:\]\(|\]:[ \t]*|\b(?:src|href)=["'])<?(?:file:\/\/)?`;

/**
 * Repairs what opens a file in message text: link targets, and inline code that starts with a path
 * in the folder, which renders as a file link. Prose and command output stay as they were written.
 */
export function remapMovedLinks(text: string, move: MovedFolder): string {
  const encoded = encodeURI(move.from);
  if (!text.includes(move.from) && !(encoded !== move.from && text.includes(encoded))) {
    return text;
  }
  const key = `${move.from}\0${encoded}`;
  let pattern = patternCache.get(key);
  if (!pattern) {
    const folder = [...new Set([move.from, encoded])].map(escapeRegExp).join("|");
    pattern = new RegExp(
      `(?<=${LINK_TARGET_START})(?:${folder})(?=[/\\\\\\s"')>#?])|(?<=(?<!\`)\`)(?:${folder})(?=[/\\\\])`,
      "g",
    );
    if (patternCache.size > 8) patternCache.clear();
    patternCache.set(key, pattern);
  }
  return text.replace(pattern, (match) => (match === move.from ? move.to : encodeURI(move.to)));
}
