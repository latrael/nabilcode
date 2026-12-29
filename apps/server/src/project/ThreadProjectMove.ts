import {
  CommandId,
  isListedThreadLineage,
  type MessageId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { commonProjectParent, newProjectFolderName } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";

export class ThreadProjectMoveError extends Schema.TaggedError<ThreadProjectMoveError>()(
  "ThreadProjectMoveError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

/** Set when the thread's own agent asked: the move ends its turn, and this starts the next one. */
interface Continuation {
  readonly messageId: MessageId;
  readonly text: string;
}

export class ThreadProjectMove extends Context.Service<
  ThreadProjectMove,
  {
    /**
     * Turns a General thread's folder into a project, along with every General thread working in
     * it. With `workspaceRoot` the folder moves there first, and a failure puts everything back;
     * null picks a place beside the user's other projects. Without it the folder stays, and
     * running it again finishes a partial move.
     */
    readonly toNewProject: (input: {
      readonly threadId: ThreadId;
      readonly title?: string | undefined;
      readonly workspaceRoot?: string | null | undefined;
      readonly initializeGit?: boolean | undefined;
      readonly continuation?: Continuation | undefined;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly gitError?: string },
      ThreadProjectMoveError
    >;
    /** Moves a General thread, its subagents and side chats to a project. Its files stay put. */
    readonly toExistingProject: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly continuation?: Continuation | undefined;
    }) => Effect.Effect<{ readonly projectId: ProjectId }, ThreadProjectMoveError>;
    /** Takes a thread back to the General folder it left for an existing project. */
    readonly undo: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<{ readonly projectId: ProjectId }, ThreadProjectMoveError>;
  }
>()("t3/project/ThreadProjectMove") {}

const make = Effect.gen(function* () {
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  // Two moves of one folder would each see it in place and race the rename.
  const lock = yield* Semaphore.make(1);

  const fail = (reason: string) => (cause: unknown) =>
    new ThreadProjectMoveError({ reason, cause });
  const refuse = (reason: string) => new ThreadProjectMoveError({ reason });
  const randomId = random.uuidV4().pipe(Effect.mapError(fail("Could not start the move.")));

  const loadThread = Effect.fn("ThreadProjectMove.loadThread")(function* (threadId: ThreadId) {
    const thread = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(fail("Could not read the thread.")));
    if (thread === null) return yield* refuse("Thread not found.");
    if (!isListedThreadLineage(thread.lineage)) {
      return yield* refuse("Subagents and side chats move with their main thread.");
    }
    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.mapError(fail("Could not read the thread's project.")));
    return { thread, project };
  });

  const threadsIn = Effect.fn("ThreadProjectMove.threadsIn")(function* (
    filter: { readonly worktreePath: string } | { readonly familyOf: ThreadId },
  ) {
    const snapshot = yield* Effect.flatten(threads.readShellSnapshot(filter)).pipe(
      Effect.mapError(fail("Could not read the threads in this folder.")),
    );
    return [...snapshot.threads, ...snapshot.archivedThreads];
  });

  /** The thread with its subagents and side chats, however deep, that match. */
  const familyOf = Effect.fn("ThreadProjectMove.familyOf")(function* (
    thread: OrchestrationV2ThreadShell,
    matches: (candidate: OrchestrationV2ThreadShell) => boolean,
  ) {
    const candidates = yield* threadsIn({ familyOf: thread.id });
    const family = new Map([[thread.id, thread]]);
    // Map iteration visits entries added while it runs, so this reaches every depth.
    for (const parentId of family.keys()) {
      for (const candidate of candidates) {
        if (
          candidate.lineage.parentThreadId === parentId &&
          !isListedThreadLineage(candidate.lineage) &&
          matches(candidate)
        ) {
          family.set(candidate.id, candidate);
        }
      }
    }
    return [...family.values()];
  });

  const refuseBusy = Effect.fn("ThreadProjectMove.refuseBusy")(function* (
    moving: ReadonlyArray<OrchestrationV2ThreadShell>,
    callerId: ThreadId | undefined,
  ) {
    for (const candidate of moving) {
      if (candidate.id === callerId) continue;
      const records = yield* threads
        .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
      if (threadHasUnfinishedWork(records)) {
        return yield* refuse(`"${candidate.title}" is still working. Finish or stop it first.`);
      }
    }
  });

  const moveTasks = (moving: ReadonlyArray<OrchestrationV2ThreadShell>, projectId: ProjectId) =>
    scheduledTasks
      .moveThreadTasks({ threadIds: moving.map((thread) => thread.id), projectId })
      .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));

  const dispatchMove = Effect.fn("ThreadProjectMove.dispatchMove")(function* (
    thread: OrchestrationV2ThreadShell,
    target: {
      readonly projectId: ProjectId;
      readonly worktreePath: string | null;
      readonly oldFolder: "moved" | "stayed" | "unrecorded";
    },
    continuation?: Continuation,
  ) {
    yield* threads
      .dispatch({
        type: "thread.project.move",
        commandId: CommandId.make(`thread-project-move:${yield* randomId}`),
        threadId: thread.id,
        ...target,
        ...(continuation === undefined ? {} : { endActiveTurn: true, continuation }),
      })
      .pipe(
        Effect.mapError((cause) =>
          fail(
            userFacingDispatchErrorMessage(cause) ?? `Could not move "${thread.title}". Try again.`,
          )(cause),
        ),
      );
  });

  /** Moves every thread, or none: a refused one sends the threads before it back. */
  const moveThreads = Effect.fn("ThreadProjectMove.moveThreads")(function* (input: {
    readonly moving: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly main: ThreadId;
    readonly continuation: Continuation | undefined;
    readonly target: Parameters<typeof dispatchMove>[1];
  }) {
    const moved: Array<OrchestrationV2ThreadShell> = [];
    const sendBack = Effect.fn("ThreadProjectMove.sendBack")(function* () {
      for (const thread of moved) {
        yield* dispatchMove(thread, {
          projectId: thread.projectId,
          worktreePath: thread.worktreePath,
          oldFolder: "unrecorded",
        }).pipe(Effect.ignore({ log: true }));
      }
      for (const thread of input.moving) {
        yield* moveTasks([thread], thread.projectId).pipe(Effect.ignore({ log: true }));
      }
    });
    yield* Effect.gen(function* () {
      yield* moveTasks(input.moving, input.target.projectId);
      // The main thread goes last: moving a calling agent's thread ends the turn that asked.
      const ordered = input.moving.toSorted(
        (left, right) => Number(left.id === input.main) - Number(right.id === input.main),
      );
      for (const thread of ordered) {
        yield* dispatchMove(
          thread,
          input.target,
          thread.id === input.main ? input.continuation : undefined,
        );
        moved.push(thread);
      }
    }).pipe(Effect.tapError(sendBack));
  });

  const requireFreeFolder = Effect.fn("ThreadProjectMove.requireFreeFolder")(function* (
    requested: string,
  ) {
    const expanded = expandHomePath(requested, home);
    if (!path.isAbsolute(expanded)) return yield* refuse("Pick a full folder path.");
    const target = path.resolve(expanded);
    for (let folder = target; folder !== path.dirname(folder); folder = path.dirname(folder)) {
      if (yield* managedFolders.isScratchFolder(folder)) {
        return yield* refuse("Pick a folder outside the General folder.");
      }
    }
    if (yield* fileSystem.exists(target).pipe(Effect.orElseSucceed(() => true))) {
      return yield* refuse(
        `"${path.basename(target)}" already exists there. Pick another name or location.`,
      );
    }
    return target;
  });

  const besideOtherProjects = Effect.fn("ThreadProjectMove.besideOtherProjects")(function* (
    title: string,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(fail("Could not read the settings.")),
    );
    const others = yield* projects
      .listShells()
      .pipe(Effect.mapError(fail("Could not read the projects.")));
    const roots: Array<string> = [];
    for (const other of others) {
      if (!(yield* managedFolders.isScratchProject(other.id))) roots.push(other.workspaceRoot);
    }
    const base = settings.addProjectBaseDirectory.trim() || (commonProjectParent(roots) ?? "~");
    return path.join(base, newProjectFolderName(title));
  });

  // bootstrap returns the project that already owns the folder, so retries reuse it.
  const adoptFolder = Effect.fn("ThreadProjectMove.adoptFolder")(function* (
    title: string,
    workspaceRoot: string,
  ) {
    const id = yield* randomId;
    return yield* projects
      .bootstrap({
        commandId: CommandId.make(`thread-project-move-project:${id}`),
        projectId: ProjectId.make(id),
        title,
        workspaceRoot,
      })
      .pipe(
        Effect.map(({ project }) => project.id),
        // bootstrap reads before locking; racing creates return the winner in a conflict.
        Effect.catchTags({
          ProjectConflictError: (conflict) => Effect.succeed(conflict.conflictingProjectId),
        }),
        Effect.mapError(fail("Could not create the project.")),
      );
  });

  /** Moves the folder, makes it a project and runs `use`; a failure deletes and moves it back. */
  const relocateFolder = Effect.fn("ThreadProjectMove.relocateFolder")(function* (
    input: { readonly folder: string; readonly target: string; readonly title: string },
    use: (projectId: ProjectId) => Effect.Effect<void, ThreadProjectMoveError>,
  ) {
    const { folder, target, title } = input;
    const id = yield* randomId;
    const projectId = ProjectId.make(id);
    const parent = path.dirname(target);
    yield* fileSystem
      .makeDirectory(parent, { recursive: true })
      .pipe(Effect.mapError(fail(`Could not create ${parent}.`)));
    yield* fileSystem
      .rename(folder, target)
      .pipe(
        Effect.mapError(
          fail(
            `Could not move the folder to ${target}. Pick a place on the same disk, and close anything using the folder.`,
          ),
        ),
      );
    yield* Effect.gen(function* () {
      yield* projects
        .create({
          commandId: CommandId.make(`thread-project-move-project:${id}`),
          projectId,
          title,
          workspaceRoot: target,
        })
        .pipe(Effect.mapError(fail("Could not create the project.")));
      yield* use(projectId).pipe(
        Effect.tapError(() =>
          projects
            .delete({ commandId: CommandId.make(`thread-project-move-undo:${id}`), projectId })
            .pipe(Effect.ignore({ log: true })),
        ),
      );
    }).pipe(
      Effect.tapError(() => fileSystem.rename(target, folder).pipe(Effect.ignore({ log: true }))),
    );
    return projectId;
  });

  // Uninterruptible: the move an agent asks for ends the turn that is waiting on it.
  const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));

  const toNewProject = Effect.fn("ThreadProjectMove.toNewProject")(function* (
    input: Parameters<ThreadProjectMove["Service"]["toNewProject"]>[0],
  ) {
    const { thread, project } = yield* loadThread(input.threadId);
    const folder = thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
    const isScratch = yield* managedFolders.isScratchProject(thread.projectId);
    // A thread already rooted at its folder is a partial earlier move; finish it.
    const alreadyMoved =
      input.workspaceRoot === undefined &&
      !isScratch &&
      Option.exists(project, ({ workspaceRoot }) => workspaceRoot === folder);
    if (
      folder === undefined ||
      !(isScratch || alreadyMoved) ||
      !(yield* managedFolders.isScratchFolder(folder))
    ) {
      return yield* refuse("Only a General thread with its own folder can become a project.");
    }
    const title = input.title ?? thread.title;
    const target =
      input.workspaceRoot === undefined
        ? undefined
        : yield* requireFreeFolder(input.workspaceRoot ?? (yield* besideOtherProjects(title)));
    const sharing = new Map<ThreadId, OrchestrationV2ThreadShell>();
    if (isScratch) sharing.set(thread.id, thread);
    for (const candidate of yield* threadsIn({ worktreePath: folder })) {
      if (yield* managedFolders.isScratchProject(candidate.projectId)) {
        sharing.set(candidate.id, candidate);
      }
    }
    const moving = [...sharing.values()];
    yield* refuseBusy(moving, input.continuation === undefined ? undefined : thread.id);

    const moveInto = (projectId: ProjectId) =>
      moveThreads({
        moving,
        main: thread.id,
        continuation: input.continuation,
        target: {
          projectId,
          worktreePath: null,
          oldFolder: target === undefined ? "unrecorded" : "moved",
        },
      });
    if (target === undefined) {
      const projectId = yield* adoptFolder(title, folder);
      yield* moveInto(projectId);
      return { projectId };
    }
    // Before the threads move: a continuation can start working in the folder right after.
    let gitError: string | undefined;
    const projectId = yield* relocateFolder({ folder, target, title }, (id) =>
      Effect.gen(function* () {
        const gitFolder = path.join(target, ".git");
        const setUpGit =
          input.initializeGit === true &&
          !(yield* fileSystem.exists(gitFolder).pipe(Effect.orElseSucceed(() => true)));
        if (setUpGit) {
          gitError = yield* managedFolders.initializeGit(target).pipe(
            Effect.as(undefined),
            Effect.catch((error) =>
              Effect.logWarning("could not set up git in a new project", { target, error }).pipe(
                Effect.as("Git could not be set up in the new project."),
              ),
            ),
          );
        }
        yield* moveInto(id).pipe(
          Effect.tapError(() =>
            setUpGit
              ? fileSystem
                  .remove(gitFolder, { recursive: true, force: true })
                  .pipe(Effect.ignore({ log: true }))
              : Effect.void,
          ),
        );
      }),
    );
    return { projectId, ...(gitError === undefined ? {} : { gitError }) };
  }, exclusively);

  const toExistingProject = Effect.fn("ThreadProjectMove.toExistingProject")(function* (
    input: Parameters<ThreadProjectMove["Service"]["toExistingProject"]>[0],
  ) {
    const { thread } = yield* loadThread(input.threadId);
    if (
      !(yield* managedFolders.isScratchProject(thread.projectId)) ||
      (yield* managedFolders.isScratchProject(input.projectId))
    ) {
      return yield* refuse("Only a General thread can move to a project.");
    }
    const target = yield* projects
      .getById(input.projectId)
      .pipe(Effect.mapError(fail("Could not read the project.")));
    if (Option.isNone(target)) return yield* refuse("That project no longer exists.");
    const moving = yield* familyOf(
      thread,
      (candidate) =>
        candidate.projectId === thread.projectId && candidate.worktreePath === thread.worktreePath,
    );
    yield* refuseBusy(moving, input.continuation === undefined ? undefined : thread.id);
    yield* moveThreads({
      moving,
      main: thread.id,
      continuation: input.continuation,
      target: { projectId: input.projectId, worktreePath: null, oldFolder: "stayed" },
    });
    return { projectId: input.projectId };
  }, exclusively);

  const undo = Effect.fn("ThreadProjectMove.undo")(function* (
    input: Parameters<ThreadProjectMove["Service"]["undo"]>[0],
  ) {
    const { thread } = yield* loadThread(input.threadId);
    const from = thread.movedFrom;
    if (from == null || from.folderMoved) {
      return yield* refuse("This thread has no move to undo.");
    }
    if (!(yield* fileSystem.exists(from.folder).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* refuse(`The thread's old folder ${from.folder} is gone.`);
    }
    const moving = yield* familyOf(
      thread,
      (candidate) =>
        candidate.projectId === thread.projectId && candidate.movedFrom?.folder === from.folder,
    );
    yield* refuseBusy(moving, undefined);
    for (const candidate of moving) {
      const { runs } = yield* threads
        .getThreadRecords(candidate.id, ["runs"], { turnItemTypes: [] })
        .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
      if (runs.some((run) => run.ordinal > (candidate.movedFrom?.afterRunOrdinal ?? 0))) {
        return yield* refuse(
          "The agent has already worked in the project, so this can't be undone.",
        );
      }
    }
    yield* moveThreads({
      moving,
      main: thread.id,
      continuation: undefined,
      target: {
        projectId: from.projectId,
        worktreePath: from.folder,
        oldFolder: "unrecorded",
      },
    });
    return { projectId: from.projectId };
  }, exclusively);

  return ThreadProjectMove.of({ toNewProject, toExistingProject, undo });
});

export const layer = Layer.effect(ThreadProjectMove, make);
