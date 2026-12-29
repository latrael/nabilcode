import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  GitCommandError,
  type GitManagerServiceError,
  ProjectId,
  type ServerSettings as ServerSettingsSchema,
  type ThreadId,
  VcsProcessSpawnError,
} from "@t3tools/contracts";
import { resolveWorktreeT3Home } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { foldLatinDiacritics, newProjectFolderName } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { resolveWorktreesDirectory } from "../worktreesDirectory.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectService from "./ProjectService.ts";

export class ScratchUnavailableError extends Schema.TaggedError<ScratchUnavailableError>()(
  "ScratchUnavailableError",
  {
    baseDir: Schema.String,
    repositoryRoot: Schema.optional(Schema.String),
    /** The scratchDirectory setting, when one is set. */
    scratchDirectory: Schema.optional(Schema.String),
    invalidSetting: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    if (this.invalidSetting === true) {
      return `Threads without a project are off because the General folder "${this.scratchDirectory}" is not an absolute folder on this machine. Change it in Settings → Threads.`;
    }
    if (this.repositoryRoot === undefined) {
      return "Threads without a project are not available on this environment.";
    }
    if (this.scratchDirectory !== undefined) {
      return `Threads without a project are off because the General folder ${this.scratchDirectory} is inside the Git repository ${this.repositoryRoot}. Pick a folder outside it in Settings → Threads.`;
    }
    return `Threads without a project are off because the T3 home ${this.baseDir} is inside the Git repository ${this.repositoryRoot}. If that repository was created by mistake, move ${this.repositoryRoot}/.git out of the way; otherwise point T3CODE_HOME (or --base-dir) at a folder outside it. Then restart nabilcode.`;
  }
}

export class ScratchFolderError extends Schema.TaggedError<ScratchFolderError>()(
  "ScratchFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the folder for threads without a project.";
  }
}

export class ScratchProjectError extends Schema.TaggedError<ScratchProjectError>()(
  "ScratchProjectError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project for threads without a project.";
  }
}

/**
 * Where No project threads keep their folders, whether or not this host allows them: the
 * scratchDirectory setting, else the T3 home's `scratch`. Null for a setting that is not an
 * absolute, non-root folder on this host.
 */
export const scratchFolderRoot = (
  settings: Pick<ServerSettingsSchema, "scratchDirectory">,
  baseDir: string,
  path: Path.Path,
  home: string,
) =>
  resolveWorktreesDirectory(
    settings.scratchDirectory,
    path.resolve(baseDir, "scratch"),
    path,
    home,
  );

/** The General folder a fresh install uses, when this host allows it. */
export const artifactsFolderRoot = (path: Path.Path, home: string) =>
  path.join(home, "Code", "artifacts");

/** Roots the No project used before: the old defaults and every earlier setting, minus `current`. */
const previousScratchFolderRoots = (
  settings: Pick<ServerSettingsSchema, "scratchDirectory" | "previousScratchDirectories">,
  current: string,
  defaultRoots: ReadonlyArray<string>,
  baseDir: string,
  path: Path.Path,
  home: string,
) => {
  const roots = new Set<string>();
  const candidates = [
    ...settings.previousScratchDirectories
      .toReversed()
      .map((scratchDirectory) => scratchFolderRoot({ scratchDirectory }, baseDir, path, home)),
    ...defaultRoots,
  ];
  for (const root of candidates) {
    if (root !== null && root !== current) roots.add(root);
  }
  return [...roots];
};

export type ScratchError = ScratchUnavailableError | ScratchFolderError | ScratchProjectError;

// The spawner checks cwd before spawning, so NotFound from spawn itself means a missing executable.
const isMissingExecutable = (cause: unknown) =>
  PlatformError.isPlatformError(cause) &&
  cause.reason._tag === "NotFound" &&
  cause.reason.method === "spawn";

const isGitCommandError = Schema.is(GitCommandError);

export class NamedProjectFolderError extends Schema.TaggedError<NamedProjectFolderError>()(
  "NamedProjectFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return isGitCommandError(this.cause) && isMissingExecutable(this.cause.cause)
      ? "Git isn't installed on this machine. Install Git to create a project."
      : "Failed to create the project folder.";
  }
}

export class NamedProjectCreateError extends Schema.TaggedError<NamedProjectCreateError>()(
  "NamedProjectCreateError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project.";
  }
}

export type NamedProjectError = NamedProjectFolderError | NamedProjectCreateError;

export class ManagedProjectFolders extends Context.Service<
  ManagedProjectFolders,
  {
    readonly scratchRoot: Effect.Effect<Option.Option<string>>;
    readonly ensureScratchProject: Effect.Effect<{ readonly projectId: ProjectId }, ScratchError>;
    readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    /** A thread's own folder, in the current General folder or in one used before it. */
    readonly isScratchFolder: (folder: string) => Effect.Effect<boolean>;
    readonly folderForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<Option.Option<string>, ScratchFolderError>;
    readonly namedProjectsRoot: string;
    readonly initializeGit: (folder: string) => Effect.Effect<void, GitCommandError>;
    /** Removes failed/cancelled creations' folders only while no project owns them. */
    readonly createNamedProject: (input: { readonly name: string }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly commitError?: string;
      },
      NamedProjectError
    >;
  }
>()("t3/project/ManagedProjectFolders") {}

const folderWords = (text: string) =>
  foldLatinDiacritics(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");

const ICON_BACKGROUNDS = [
  "#dc2626",
  "#ea580c",
  "#d97706",
  "#16a34a",
  "#059669",
  "#0d9488",
  "#0891b2",
  "#0284c7",
  "#2563eb",
  "#4f46e5",
  "#7c3aed",
  "#9333ea",
  "#c026d3",
  "#db2777",
  "#e11d48",
] as const;

const MAX_NAMED_FOLDER_ATTEMPTS = 100;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ProjectFaviconResolver finds assets/icon.svg on every clone.
function namedProjectIconSvg(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials =
    words
      .slice(0, 2)
      .map((word) => Array.from(word)[0] ?? "")
      .join("")
      .toUpperCase() ||
    Array.from(name.trim())[0] ||
    "?";
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  const background = ICON_BACKGROUNDS[hash % ICON_BACKGROUNDS.length];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
    `  <rect width="64" height="64" rx="14" fill="${background}"/>`,
    `  <text x="32" y="32" dy="0.35em" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${initials.length > 1 ? 26 : 32}" font-weight="600" fill="#ffffff">${escapeXml(initials)}</text>`,
    `</svg>`,
    "",
  ].join("\n");
}

function namedProjectReadme(name: string): string {
  return [
    `<img src="assets/icon.svg" width="64" height="64" alt="">`,
    "",
    `# ${name}`,
    "",
    "Created in [nabilcode](https://t3.codes).",
    "",
  ].join("\n");
}

function describeCommitFailure(stderr: string): string {
  if (/identity unknown|tell me who you are|no (name|email) was given/i.test(stderr)) {
    return "Git has no name or email on this machine. Set user.name and user.email, then commit.";
  }
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "Git could not make the first commit.";
}

const isVcsProcessSpawnError = Schema.is(VcsProcessSpawnError);

const isGitMissing = (error: GitManagerServiceError) =>
  error._tag === "GitManagerError" &&
  isVcsProcessSpawnError(error.cause) &&
  PlatformError.isPlatformError(error.cause.cause) &&
  error.cause.cause.reason._tag === "NotFound";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const legacyRoot = path.resolve(config.baseDir, "scratch");
  const artifactsRoot = artifactsFolderRoot(path, home);
  // A worktree's dev home must not reach into the developer's real ~/Code/artifacts.
  const useArtifactsDefault =
    (yield* resolveWorktreeT3Home(config.baseDir)) !== path.resolve(config.baseDir);
  const defaultRoots = useArtifactsDefault ? [artifactsRoot, legacyRoot] : [legacyRoot];

  // Non-recursive mkdir atomically claims a name; racers move on after AlreadyExists.
  const claimFreeFolder = Effect.fnUntraced(function* <E>(
    folderFor: (attempt: number) => Effect.Effect<Option.Option<string>, E>,
    onError: (folder: string, cause: PlatformError.PlatformError) => E,
  ) {
    for (let attempt = 1; ; attempt++) {
      const folder = yield* folderFor(attempt);
      if (Option.isNone(folder)) return folder;
      const claimed = yield* fileSystem.makeDirectory(folder.value).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.mapError((cause) => onError(folder.value, cause)),
      );
      if (claimed) return folder;
    }
  });

  const settingsNow = serverSettings.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
  );
  // git runs in a folder that exists; a chosen folder is created on first use.
  const nearestExisting = (folder: string): Effect.Effect<string> =>
    fileSystem.exists(folder).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((exists) =>
        exists || path.dirname(folder) === folder
          ? Effect.succeed(folder)
          : nearestExisting(path.dirname(folder)),
      ),
    );
  // Only answers are cached; a failed git check (say, a timeout on a busy machine) is asked again.
  const probed = new Map<string, Result.Result<string, ScratchUnavailableError>>();
  // Scratch inside a checkout would inherit its git status and checkpoints; require a folder outside work trees.
  const probeRoot = (root: string, scratchDirectory: string | undefined, quiet = false) =>
    nearestExisting(root).pipe(
      Effect.flatMap(gitWorkflow.repositoryRoot),
      Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
      Effect.flatMap(
        (repositoryRoot): Effect.Effect<Result.Result<string, ScratchUnavailableError>> => {
          if (repositoryRoot === null) return Effect.succeed(Result.succeed(root));
          const unavailable = new ScratchUnavailableError({
            baseDir: config.baseDir,
            repositoryRoot,
            ...(scratchDirectory === undefined ? {} : { scratchDirectory }),
          });
          return (quiet ? Effect.void : Effect.logWarning(unavailable.message)).pipe(
            Effect.as(Result.fail(unavailable)),
          );
        },
      ),
      Effect.tap((result) => Effect.sync(() => probed.set(root, result))),
    );
  // The preferred default needs a real, writable place outside any work tree; else the old default stands.
  const probeArtifactsRoot = nearestExisting(artifactsRoot).pipe(
    Effect.flatMap((existing) =>
      fileSystem.stat(existing).pipe(
        Effect.flatMap((info) =>
          info.type === "Directory"
            ? fileSystem.access(existing, { writable: true }).pipe(Effect.as(true))
            : Effect.succeed(false),
        ),
        Effect.orElseSucceed(() => false),
      ),
    ),
    Effect.flatMap((writable) =>
      writable
        ? Effect.suspend(() => {
            const cached = probed.get(artifactsRoot);
            return cached === undefined
              ? probeRoot(artifactsRoot, undefined, true)
              : Effect.succeed(cached);
          })
        : Effect.succeed(Result.fail(new ScratchUnavailableError({ baseDir: config.baseDir }))),
    ),
  );
  const scratchProbe = Effect.gen(function* () {
    const settings = yield* settingsNow;
    if (settings.scratchDirectory === "" && useArtifactsDefault) {
      const preferred = yield* probeArtifactsRoot;
      if (Result.isSuccess(preferred)) return preferred;
    }
    const scratchDirectory =
      settings.scratchDirectory === "" ? undefined : settings.scratchDirectory;
    const root = scratchFolderRoot(settings, config.baseDir, path, home);
    if (root === null) {
      return Result.fail(
        new ScratchUnavailableError({
          baseDir: config.baseDir,
          scratchDirectory: settings.scratchDirectory,
          invalidSetting: true,
        }),
      );
    }
    return probed.get(root) ?? (yield* probeRoot(root, scratchDirectory));
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed(Result.fail(new ScratchUnavailableError({ baseDir: config.baseDir }))),
    ),
  );
  // A symlinked scratch folder lets the No project live at either the link or its target.
  const scratchProjectRoot = (root: string) =>
    fileSystem.realPath(root).pipe(
      Effect.flatMap((target) =>
        target === root
          ? Effect.succeed(root)
          : projects
              .getByWorkspaceRoot(target)
              .pipe(Effect.map((project) => (Option.isSome(project) ? target : root))),
      ),
      Effect.orElseSucceed(() => root),
    );
  const scratchRoot = scratchProbe.pipe(
    Effect.flatMap((probed) =>
      Result.isSuccess(probed)
        ? scratchProjectRoot(probed.success).pipe(Effect.asSome)
        : Effect.succeedNone,
    ),
  );

  const makeScratchFolder = (folder: string) =>
    fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError((cause) => new ScratchFolderError({ folder, cause })));

  // A root that no longer exists cannot be normalized, and no project can live there.
  const findProject = (root: string) =>
    projects.getByWorkspaceRoot(root).pipe(Effect.orElseSucceed(() => Option.none()));

  // A new General folder takes the No project along; its threads keep their own folders.
  const relocateScratchProject = Effect.fn("ManagedProjectFolders.relocateScratchProject")(
    function* (probedRoot: string) {
      const settings = yield* settingsNow;
      let previous: Option.Option<{ readonly id: ProjectId }> = Option.none();
      for (const root of previousScratchFolderRoots(
        settings,
        probedRoot,
        defaultRoots,
        config.baseDir,
        path,
        home,
      )) {
        previous = yield* scratchProjectRoot(root).pipe(Effect.flatMap(findProject));
        if (Option.isSome(previous)) break;
      }
      if (Option.isNone(previous)) return;
      yield* makeScratchFolder(probedRoot);
      const workspaceRoot = yield* scratchProjectRoot(probedRoot);
      if (Option.isSome(yield* findProject(workspaceRoot))) return;
      const id = yield* random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      yield* projects
        .update({
          commandId: CommandId.make(`scratch-project-move:${id}`),
          projectId: previous.value.id,
          workspaceRoot,
        })
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
    },
  );

  const ensureScratchProject: ManagedProjectFolders["Service"]["ensureScratchProject"] = Effect.gen(
    function* () {
      const probedRoot = yield* scratchProbe.pipe(Effect.flatMap(Effect.fromResult));
      yield* relocateScratchProject(probedRoot);
      yield* makeScratchFolder(probedRoot);
      const workspaceRoot = yield* scratchProjectRoot(probedRoot);
      const id = yield* random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      const bootstrapped = yield* projects
        .bootstrap({
          commandId: CommandId.make(`scratch-project:${id}`),
          projectId: ProjectId.make(id),
          title: "No project",
          workspaceRoot,
        })
        .pipe(
          // bootstrap reads before locking; racing creates return the winner in a conflict.
          Effect.catchTags({
            ProjectConflictError: (conflict) =>
              Effect.succeed({
                project: { id: conflict.conflictingProjectId },
                created: false,
              }),
          }),
          Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })),
        );
      if (bootstrapped.created) {
        // Set once at create, so a user's own icon choice is never overwritten.
        yield* projects
          .update({
            commandId: CommandId.make(`scratch-project-icon:${id}`),
            projectId: bootstrapped.project.id,
            projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
          })
          .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      }
      return { projectId: bootstrapped.project.id };
    },
  );

  const isScratchRoot = (projectId: ProjectId, root: string) =>
    projects.getById(projectId).pipe(
      Effect.map(
        Option.exists((project) => path.resolve(project.workspaceRoot) === path.resolve(root)),
      ),
      Effect.orElseSucceed(() => false),
    );

  const isScratchProject: ManagedProjectFolders["Service"]["isScratchProject"] = (projectId) =>
    scratchRoot.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (root) => isScratchRoot(projectId, root),
        }),
      ),
    );

  const isScratchFolder: ManagedProjectFolders["Service"]["isScratchFolder"] = Effect.fn(
    "ManagedProjectFolders.isScratchFolder",
  )(function* (folder) {
    const current = yield* scratchRoot;
    if (Option.isNone(current)) return false;
    const realPath = (target: string) =>
      fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => target));
    const parent = yield* realPath(path.dirname(folder));
    const roots = [
      current.value,
      ...previousScratchFolderRoots(
        yield* settingsNow,
        current.value,
        defaultRoots,
        config.baseDir,
        path,
        home,
      ),
    ];
    for (const root of roots) {
      if ((yield* realPath(root)) === parent) return true;
    }
    return false;
  });

  const folderForThread: ManagedProjectFolders["Service"]["folderForThread"] = Effect.fn(
    "ManagedProjectFolders.folderForThread",
  )(function* (input) {
    const root = yield* scratchRoot;
    if (Option.isNone(root)) return Option.none();
    if (!(yield* isScratchRoot(input.projectId, root.value))) return Option.none();
    const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const words = folderWords(input.text);
    const id = input.threadId.toLowerCase().replace(/[^a-z0-9]/g, "");
    const folderFor = (idPart: string) =>
      path.join(root.value, [date, words, idPart].filter(Boolean).join("-"));
    yield* makeScratchFolder(root.value);
    const fullFolder = folderFor(id);
    return yield* claimFreeFolder(
      (attempt) =>
        attempt === 1
          ? Effect.succeedSome(folderFor(id.slice(-8)))
          : attempt === 2
            ? Effect.succeedSome(fullFolder)
            : random.uuidV4().pipe(
                Effect.map((uuid) => Option.some(`${fullFolder}-${uuid.slice(0, 8)}`)),
                Effect.mapError((cause) => new ScratchFolderError({ folder: fullFolder, cause })),
              ),
      (folder, cause) => new ScratchFolderError({ folder, cause }),
    );
  });

  const namedProjectsRoot = path.resolve(config.baseDir, "projects");

  const claimNamedFolder = Effect.fn("ManagedProjectFolders.claimNamedFolder")(function* (
    name: string,
  ) {
    yield* fileSystem
      .makeDirectory(namedProjectsRoot, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new NamedProjectFolderError({ folder: namedProjectsRoot, cause }),
        ),
      );
    const folderName = newProjectFolderName(name);
    const claimed = yield* claimFreeFolder(
      (attempt) =>
        Effect.succeed(
          attempt > MAX_NAMED_FOLDER_ATTEMPTS
            ? Option.none()
            : Option.some(
                path.join(
                  namedProjectsRoot,
                  attempt === 1 ? folderName : `${folderName}-${attempt}`,
                ),
              ),
        ),
      (folder, cause) => new NamedProjectFolderError({ folder, cause }),
    );
    if (Option.isSome(claimed)) return claimed.value;
    return yield* new NamedProjectFolderError({
      folder: path.join(namedProjectsRoot, folderName),
      cause: `Every folder name for "${folderName}" is taken.`,
    });
  });

  const initializeGit = Effect.fn("ManagedProjectFolders.initializeGit")(function* (cwd: string) {
    const branch =
      (yield* git
        .readConfigValue(cwd, "init.defaultBranch")
        .pipe(Effect.orElseSucceed(() => null))) ?? "main";
    yield* git.execute({
      operation: "ManagedProjectFolders.init",
      cwd,
      args: ["init", `--initial-branch=${branch}`],
      timeoutMs: 10_000,
    });
  });

  const scaffoldRepository = Effect.fn("ManagedProjectFolders.scaffoldRepository")(function* (
    cwd: string,
    name: string,
  ) {
    yield* initializeGit(cwd);
    yield* fileSystem.writeFileString(path.join(cwd, "README.md"), namedProjectReadme(name));
    yield* fileSystem.makeDirectory(path.join(cwd, "assets"));
    yield* fileSystem.writeFileString(
      path.join(cwd, "assets", "icon.svg"),
      namedProjectIconSvg(name),
    );
    // Force explicit filenames so global ignore rules cannot drop them, and keep
    // core.safecrlf=true from refusing the LF files under CRLF conversion.
    yield* git.execute({
      operation: "ManagedProjectFolders.add",
      cwd,
      args: ["-c", "core.safecrlf=false", "add", "--force", "--", "README.md", "assets/icon.svg"],
      timeoutMs: 10_000,
    });
    return yield* git
      .execute({
        operation: "ManagedProjectFolders.commit",
        cwd,
        args: ["commit", "--message", "Initial commit"],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.map((result) =>
          result.exitCode === 0 ? undefined : describeCommitFailure(result.stderr),
        ),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
  });

  const createNamedProject: ManagedProjectFolders["Service"]["createNamedProject"] = Effect.fn(
    "ManagedProjectFolders.createNamedProject",
  )(function* (input) {
    const workspaceRoot = yield* claimNamedFolder(input.name);
    const removeFolder = fileSystem.remove(workspaceRoot, { recursive: true }).pipe(Effect.ignore);
    const prepared = yield* Effect.all([
      scaffoldRepository(workspaceRoot, input.name).pipe(
        Effect.mapError((cause) => new NamedProjectFolderError({ folder: workspaceRoot, cause })),
      ),
      random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause }))),
    ]).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : removeFolder)));
    const [commitError, id] = prepared;
    const project = yield* projects
      .create({
        commandId: CommandId.make(`named-project:${id}`),
        projectId: ProjectId.make(id),
        title: input.name,
        workspaceRoot,
      })
      .pipe(
        // Re-check ownership before deleting rejected creations; interruption after commit or conflicts can leave an owner.
        Effect.tapError((error) =>
          error._tag === "ProjectConflictError"
            ? Effect.void
            : projects.getByWorkspaceRoot(workspaceRoot).pipe(
                Effect.flatMap((owner) => (Option.isNone(owner) ? removeFolder : Effect.void)),
                Effect.ignore,
              ),
        ),
        Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause })),
      );
    return {
      projectId: project.id,
      workspaceRoot,
      ...(commitError === undefined ? {} : { commitError }),
    };
  });

  yield* forkParked(
    Stream.concat(Stream.fromEffect(settingsNow), serverSettings.streamChanges).pipe(
      // A setting never changed leaves nothing to move, so startup skips the git check.
      Stream.filter(
        (settings) =>
          settings.previousScratchDirectories.length > 0 ||
          (settings.scratchDirectory === "" && useArtifactsDefault),
      ),
      Stream.map((settings) => settings.scratchDirectory),
      Stream.changes,
      Stream.runForEach(() =>
        scratchProbe.pipe(
          Effect.flatMap((probedRoot) =>
            Result.isSuccess(probedRoot) ? relocateScratchProject(probedRoot.success) : Effect.void,
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not move the No project to the new General folder", cause),
          ),
        ),
      ),
    ),
  );

  return ManagedProjectFolders.of({
    scratchRoot,
    ensureScratchProject,
    isScratchProject,
    isScratchFolder,
    folderForThread,
    namedProjectsRoot,
    initializeGit,
    createNamedProject,
  });
});

export const layer = Layer.effect(ManagedProjectFolders, make);
