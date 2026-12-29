import type { RunId, TurnItemId } from "@t3tools/contracts";

import { isInsideFolder, type MovedFolder, remapMovedPath } from "../../lib/movedFolderPaths";

const ARTIFACT_TYPE_BY_EXTENSION = {
  html: "html",
  htm: "html",
  pdf: "pdf",
  docx: "docx",
  xlsx: "xlsx",
  pptx: "pptx",
  md: "md",
  mmd: "mmd",
  svg: "svg",
  png: "png",
  jpg: "jpg",
  jpeg: "jpg",
  gif: "gif",
  csv: "csv",
} as const;

export type ArtifactType =
  (typeof ARTIFACT_TYPE_BY_EXTENSION)[keyof typeof ARTIFACT_TYPE_BY_EXTENSION];

export const ARTIFACT_TYPE_LABELS: Record<ArtifactType, string> = {
  pdf: "PDF",
  html: "HTML",
  docx: "DOCX",
  xlsx: "XLSX",
  pptx: "PPTX",
  md: "MD",
  mmd: "MMD",
  svg: "SVG",
  png: "PNG",
  jpg: "JPG",
  gif: "GIF",
  csv: "CSV",
};

/** Chips on the library page; images share one. */
export const ARTIFACT_FILTERS = [
  { id: "pdf", label: "PDF", types: ["pdf"] },
  { id: "html", label: "HTML", types: ["html"] },
  { id: "office", label: "Office", types: ["docx", "xlsx", "pptx"] },
  { id: "text", label: "Markdown", types: ["md", "mmd", "csv"] },
  { id: "image", label: "Images", types: ["svg", "png", "jpg", "gif"] },
] as const satisfies ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly types: ReadonlyArray<ArtifactType>;
}>;

export type ArtifactFilterId = (typeof ARTIFACT_FILTERS)[number]["id"];

/** Created is known only where the provider reports the operation (Codex, ACP); Claude's writes read as saved. */
export type ArtifactChange = "created" | "edited" | "saved";

export interface Artifact {
  readonly path: string;
  readonly name: string;
  readonly type: ArtifactType;
  readonly change: ArtifactChange;
  readonly runId: RunId | null;
}

export interface ArtifactContext {
  /** The thread's folder; relative paths resolve against it. */
  readonly cwd: string | null;
  /** A thread without a project, whose folder only holds what the chat made. */
  readonly isChat: boolean;
  /** The thread's folder became its project's; recorded paths still name the old one. */
  readonly movedFolder?: MovedFolder | null;
  /** The folder the thread worked in as a chat, before it moved to its project. */
  readonly chatFolder?: string | null;
}

interface FileChangeRecord {
  readonly path: string;
  readonly operation: string | undefined;
}

export interface RunFileChanges {
  readonly finalAssistantItemId: TurnItemId | null;
  readonly files: ReadonlyArray<FileChangeRecord>;
  /** Equal keys mean an equal entry, so a recompute can keep the previous object. */
  readonly key: string;
}

interface TurnItemLike {
  readonly id: TurnItemId;
  readonly type: string;
  readonly status: string;
  readonly runId: RunId | null;
  readonly fileName?: string | undefined;
  readonly changes?:
    | ReadonlyArray<{ readonly operation: string; readonly path: string }>
    | undefined;
}

export function artifactTypeOf(path: string): ArtifactType | null {
  const name = artifactFileName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(ARTIFACT_TYPE_BY_EXTENSION, extension)
    ? ARTIFACT_TYPE_BY_EXTENSION[extension as keyof typeof ARTIFACT_TYPE_BY_EXTENSION]
    : null;
}

export function artifactFileName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(path);
}

function resolveArtifactPath(path: string, cwd: string | null): string {
  if (isAbsolutePath(path) || cwd === null) return path;
  const separator = /^[A-Za-z]:[\\/]/.test(cwd) ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${separator}${path.replace(/^(?:\.[\\/])+/, "")}`;
}

function pathSegments(path: string): ReadonlyArray<string> {
  return path.split(/[\\/]/);
}

function changeOf(operation: string | undefined): ArtifactChange {
  if (operation === undefined) return "saved";
  return operation === "add" || operation === "create" ? "created" : "edited";
}

const CHANGE_RANK: Record<ArtifactChange, number> = { saved: 0, edited: 1, created: 2 };

/**
 * One run's artifacts from its file changes, deduped by path. A README edit in a code
 * repository is not an artifact, so Markdown counts only when the chat owns the folder, the
 * file sits under an `artifacts/` folder, or the run created it.
 */
export function artifactsFromFileChanges(
  files: ReadonlyArray<FileChangeRecord>,
  runId: RunId | null,
  context: ArtifactContext,
): ReadonlyArray<Artifact> {
  const byPath = new Map<string, Artifact>();
  for (const file of files) {
    const path = resolveArtifactPath(
      context.movedFolder ? remapMovedPath(file.path, context.movedFolder) : file.path,
      context.cwd,
    );
    if (file.operation === "delete") {
      byPath.delete(path);
      continue;
    }
    const type = artifactTypeOf(path);
    if (type === null) continue;
    const segments = pathSegments(path);
    if (segments.includes("node_modules") || segments.includes(".git")) continue;
    const change = changeOf(file.operation);
    const previous = byPath.get(path);
    const merged =
      previous !== undefined && CHANGE_RANK[previous.change] >= CHANGE_RANK[change]
        ? previous.change
        : change;
    const madeInChat =
      context.isChat ||
      (context.chatFolder != null && isInsideFolder(file.path, context.chatFolder));
    if (
      type === "md" &&
      !madeInChat &&
      merged !== "created" &&
      !segments.slice(0, -1).includes("artifacts")
    ) {
      continue;
    }
    byPath.set(path, { path, name: artifactFileName(path), type, change: merged, runId });
  }
  return [...byPath.values()];
}

// A Markdown link target, or an inline-code path (rendered as a file pill).
const LINK_TARGET =
  /\]\(\s*<?((?:file:\/\/)?(?:\/|~\/|[A-Za-z]:[\\/])[^)>\n]*?)>?\s*\)|`((?:\/|~\/|[A-Za-z]:[\\/])[^`\n]+)`/g;

/**
 * Renderable files a reply links by absolute path. A file a shell command wrote never becomes
 * a file_change item, but agents are told to link what they make.
 */
export function linkedArtifactFiles(text: string): ReadonlyArray<FileChangeRecord> {
  const paths = new Set<string>();
  for (const match of text.matchAll(LINK_TARGET)) {
    let path = (match[1] ?? match[2] ?? "").trim().replace(/^file:\/\//, "");
    try {
      path = decodeURI(path);
    } catch {
      // Keep the raw target when it isn't valid URI encoding.
    }
    if (artifactTypeOf(path) !== null) paths.add(path);
  }
  return [...paths].map((path) => ({ path, operation: undefined }));
}

/**
 * Each run's candidate file changes and the assistant message that ends it, keeping the
 * previous entry for a run whose items did not change so readers skip re-rendering.
 */
export function collectRunFileChanges(
  items: ReadonlyArray<{ readonly item: TurnItemLike }>,
  previous: ReadonlyMap<RunId, RunFileChanges> | null,
): ReadonlyMap<RunId, RunFileChanges> {
  const building = new Map<
    RunId,
    { finalAssistantItemId: TurnItemId | null; files: FileChangeRecord[] }
  >();
  for (const { item } of items) {
    if (item.runId === null) continue;
    let entry = building.get(item.runId);
    if (item.type === "assistant_message") {
      if (entry === undefined) {
        entry = { finalAssistantItemId: null, files: [] };
        building.set(item.runId, entry);
      }
      entry.finalAssistantItemId = item.id;
      continue;
    }
    if (item.type !== "file_change" || item.status !== "completed") continue;
    const changes =
      item.changes !== undefined && item.changes.length > 0
        ? item.changes.map((change) => ({ path: change.path, operation: change.operation }))
        : item.fileName !== undefined
          ? [{ path: item.fileName, operation: undefined }]
          : [];
    // Deletes stay so a file made and then removed in one run drops out.
    const relevant = changes.filter(
      (change) => change.operation === "delete" || artifactTypeOf(change.path) !== null,
    );
    if (relevant.length === 0) continue;
    if (entry === undefined) {
      entry = { finalAssistantItemId: null, files: [] };
      building.set(item.runId, entry);
    }
    entry.files.push(...relevant);
  }
  const result = new Map<RunId, RunFileChanges>();
  for (const [runId, entry] of building) {
    const key = `${entry.finalAssistantItemId ?? ""}\u0000${entry.files
      .map((file) => `${file.operation ?? ""}\u0001${file.path}`)
      .join("\u0000")}`;
    const kept = previous?.get(runId);
    result.set(runId, kept?.key === key ? kept : { ...entry, key });
  }
  return result;
}

/** Every artifact of a thread's loaded runs, newest run last. */
export function threadArtifacts(
  runs: ReadonlyMap<RunId, RunFileChanges>,
  context: ArtifactContext,
): ReadonlyArray<Artifact> {
  return [...runs].flatMap(([runId, run]) => artifactsFromFileChanges(run.files, runId, context));
}

/**
 * Opens the pane for a run this view watched finish, never for history loaded on open, and
 * not after the user closed the pane by hand in this thread.
 */
export function shouldAutoOpenArtifact(input: {
  readonly watchedRunId: RunId | null;
  readonly settledRunId: RunId | null;
  readonly runCompleted: boolean;
  readonly artifactCount: number;
  readonly closedByHand: boolean;
}): boolean {
  return (
    input.watchedRunId !== null &&
    input.settledRunId === input.watchedRunId &&
    input.runCompleted &&
    input.artifactCount > 0 &&
    !input.closedByHand
  );
}

export function artifactMatchesFilter(type: ArtifactType, filter: ArtifactFilterId | null) {
  if (filter === null) return true;
  return ARTIFACT_FILTERS.some(
    (entry) => entry.id === filter && (entry.types as ReadonlyArray<ArtifactType>).includes(type),
  );
}

export function artifactChangeLabel(change: ArtifactChange): string {
  return change === "created" ? "Created" : change === "edited" ? "Edited" : "Saved";
}

/** `2026-12-17-one-page-resume-3f9a12bc` → "One page resume". */
export function chatFolderLabel(folderName: string): string {
  const withoutDate = folderName.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const withoutId = withoutDate.replace(/-(?=[0-9a-z]*\d)[0-9a-z]{8,}$/i, "");
  const words = (withoutId || withoutDate).replace(/[-_]+/g, " ").trim();
  return words.length === 0 ? folderName : words.charAt(0).toUpperCase() + words.slice(1);
}
