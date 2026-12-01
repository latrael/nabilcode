import type { AutonomyActionKind, AutonomySettings } from "@t3tools/contracts";
import type { ProviderShellApproval } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Result from "effect/Result";
// The package root types override Array.prototype.join globally; this entry point has none.
import parse from "shell-quote/parse.js";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

type ShellCommand = Parameters<ProviderShellApproval>[0];

interface ShellAction {
  readonly kind: AutonomyActionKind;
  readonly summary: string;
  readonly target: string;
}

interface Invocation {
  readonly argv: ReadonlyArray<string>;
  readonly cwd: string | null;
}

const DYNAMIC_WORD = "\u0000";
const commandBoundary = new Set([";", "&&", "||", "|", "|&", "&", "(", ")"]);
const shellNames = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const isAssignment = (word: string) => /^[A-Za-z_][A-Za-z_0-9]*=/u.test(word);
const hasParentTraversal = (value: string) => value.split(/[\\/]/u).includes("..");

function shellInvocations(
  source: string,
  initialCwd: string | null,
  path: Path.Path,
): ReadonlyArray<Invocation> {
  // shell-quote treats newlines as whitespace. Preserve quoted ones and turn command breaks into separators.
  const singleLine = source.replace(
    /\\\n|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?:^|(?<=\s))#[^\n]*|\n/gu,
    (value) => (value === "\n" ? " ; " : value === "\\\n" || value.startsWith("#") ? "" : value),
  );
  const invocations: Array<Invocation> = [];
  let argv: string[] = [];
  let cwd = initialCwd;
  let redirected = false;
  const flush = () => {
    if (argv.length === 0) return;
    const start = argv.findIndex((word) => !isAssignment(word));
    const command = start < 0 ? [] : argv.slice(start);
    if (command[0] === "cd") {
      const directory = command[1];
      cwd =
        cwd !== null &&
        directory !== undefined &&
        isLiteralPath(directory) &&
        !hasParentTraversal(directory)
          ? path.resolve(cwd, directory)
          : null;
    } else if (command.length > 0) {
      invocations.push({ argv: command, cwd });
    }
    argv = [];
  };

  for (const token of parse(singleLine, () => DYNAMIC_WORD)) {
    if (typeof token === "string" || ("op" in token && token.op === "glob")) {
      if (!redirected) argv.push(typeof token === "string" ? token : DYNAMIC_WORD);
      redirected = false;
    } else if ("op" in token && commandBoundary.has(token.op)) {
      flush();
      // A failure, pipe or subshell may leave a different directory in scope.
      if (token.op !== "&&" && cwd !== initialCwd) cwd = null;
      redirected = false;
    } else if ("op" in token) {
      redirected = true;
    }
  }
  flush();
  return invocations;
}

function isLiteralPath(value: string): boolean {
  return value !== "" && value !== "-" && !value.startsWith("~") && !/[\u0000`{}]/u.test(value);
}

function invocationsFor(
  command: ShellCommand,
  path: Path.Path,
  depth = 0,
): ReadonlyArray<Invocation> {
  if (depth > 3) return [];
  const invocations =
    "source" in command
      ? shellInvocations(command.source, command.cwd, path)
      : [{ argv: [command.executable, ...command.args], cwd: command.cwd }];
  return invocations.flatMap(({ argv, cwd }) => {
    let [executable = "", ...args] = argv;
    while (["command", "exec", "env", "sudo"].includes(path.basename(executable))) {
      const index = args.findIndex((word) => !isAssignment(word) && !word.startsWith("-"));
      if (index < 0) return [];
      [executable = "", ...args] = args.slice(index);
    }
    const shellFlag = shellNames.has(path.basename(executable))
      ? args.findIndex((arg) => /^-[a-z]*c[a-z]*$/iu.test(arg))
      : -1;
    const source = shellFlag < 0 ? undefined : args[shellFlag + 1];
    return source === undefined
      ? [{ argv: [executable, ...args], cwd }]
      : invocationsFor({ source, cwd }, path, depth + 1);
  });
}

function literalLabel(value: string | undefined): string | undefined {
  return value !== undefined && /^[a-zA-Z0-9_./@+-]{1,120}$/u.test(value) ? value : undefined;
}

const MESSAGE_COMMANDS: ReadonlyArray<ReadonlyArray<string>> = [
  ["sendmail"],
  ["msmtp"],
  ["gog", "gmail", "send"],
  ["gws", "gmail", "users", "messages", "send"],
];

const pushOptionsWithoutArguments = new Set([
  "-u",
  "--set-upstream",
  "--force",
  "--force-with-lease",
  "--force-if-includes",
  "-f",
  "--no-verify",
  "--verify",
  "--porcelain",
  "--quiet",
  "-q",
  "--verbose",
  "-v",
  "--progress",
  "--atomic",
  "--signed",
  "--thin",
  "--no-thin",
  "--follow-tags",
  "--tags",
]);

function pushDestination(args: ReadonlyArray<string>) {
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  const positional = [
    ...options.filter((arg) => !arg.startsWith("-")),
    ...(separator === -1 ? [] : args.slice(separator + 1)),
  ];
  const [remote, ...refspecs] = positional;
  return {
    remote,
    refspecs,
    ambiguous: options.some(
      (arg) => arg.startsWith("-") && !pushOptionsWithoutArguments.has(arg.split("=")[0]!),
    ),
    force:
      options.some(
        (arg) =>
          /^-(?!-)[a-z]*f[a-z]*$/iu.test(arg) || /^--force(?:-with-lease(?:=.*)?)?$/u.test(arg),
      ) ||
      refspecs.some((ref) => ref.startsWith("+")) ||
      options.includes("--mirror"),
    dryRun: options.includes("--dry-run") || options.includes("-n"),
  };
}

const FALLBACK_DEFAULT_BRANCHES = ["main", "master"];

/** The remote branches a push updates, and which of them is the remote's default; null when T3 can't tell. */
const pushedBranches = Effect.fn("AutonomyPolicy.pushedBranches")(function* (
  cwd: string | null,
  destination: ReturnType<typeof pushDestination>,
  git: GitVcsDriver.GitVcsDriver["Service"],
) {
  if (cwd === null || destination.ambiguous) return null;
  if (destination.remote !== undefined && literalLabel(destination.remote) === undefined) {
    return null;
  }
  const targets = destination.refspecs.map((ref) => {
    const spec = ref.replace(/^\+/u, "");
    const target = spec.includes(":") ? spec.slice(spec.lastIndexOf(":") + 1) : spec;
    return target.startsWith("refs/heads/") ? target.slice("refs/heads/".length) : target;
  });
  const needsCurrent = targets.length === 0 || targets.includes("HEAD");
  const status = needsCurrent
    ? yield* git.statusDetailsLocal(cwd, { includeDivergence: false, includeBranchChanges: false })
    : undefined;
  if (status !== undefined && status.branch === null) return null;
  const upstreamRemote = status?.upstreamRef?.split("/")[0];
  const upstreamBranch = status?.upstreamRef?.split("/").slice(1).join("/");
  const branches = (
    targets.length === 0
      ? [status!.branch!, ...(upstreamBranch ? [upstreamBranch] : [])]
      : targets.map((target) => (target === "HEAD" ? status!.branch! : target))
  ).filter((branch) => !branch.startsWith("refs/"));
  if (branches.some((branch) => literalLabel(branch) === undefined)) return null;
  const remote = destination.remote ?? upstreamRemote ?? "origin";
  const known = /^[\w.-]+$/u.test(remote)
    ? yield* git.resolveDefaultBranchName(cwd, remote).pipe(Effect.orElseSucceed(() => null))
    : null;
  const defaults = known === null ? FALLBACK_DEFAULT_BRANCHES : [known];
  return { remote, defaultBranch: branches.find((branch) => defaults.includes(branch)) };
});

const outsideWorkspace = Effect.fn("AutonomyPolicy.outsideWorkspace")(function* (input: {
  readonly operand: string;
  readonly cwd: string | null;
  readonly workspace: string | null;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
}) {
  const { cwd, workspace, operand, path, fileSystem } = input;
  if (
    cwd === null ||
    workspace === null ||
    !isLiteralPath(operand) ||
    hasParentTraversal(operand)
  ) {
    return true;
  }
  const fullPath = path.resolve(cwd, operand);
  const root = yield* fileSystem.realPath(workspace).pipe(Effect.orElseSucceed(() => null));
  const direct = yield* Effect.result(fileSystem.realPath(fullPath));
  // A path that doesn't exist yet resolves through its parent, so a symlinked parent still counts.
  const target = Result.isSuccess(direct)
    ? direct.success
    : direct.failure.reason._tag !== "NotFound"
      ? null
      : yield* fileSystem.realPath(path.dirname(fullPath)).pipe(
          Effect.map((parent) => path.join(parent, path.basename(fullPath))),
          Effect.orElseSucceed(() => null),
        );
  if (root === null || target === null) return true;
  const relative = path.relative(root, target);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
});

export const shellActions = Effect.fn("AutonomyPolicy.shellActions")(function* (input: {
  readonly command: ShellCommand;
  readonly workspace: string | null;
  readonly settings: AutonomySettings["shellApprovals"];
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
  readonly git: GitVcsDriver.GitVcsDriver["Service"];
}) {
  const { command, settings, workspace, path, fileSystem, git } = input;
  if (!Object.values(settings).some(Boolean)) return [];
  const actions: ShellAction[] = [];

  for (const invocation of invocationsFor({ ...command, cwd: command.cwd ?? workspace }, path)) {
    const [executable = "", ...args] = invocation.argv;
    const name = path.basename(executable).replace(/\.exe$/iu, "");
    let cwd = invocation.cwd;
    if (name === "git" && (settings.pushDefaultBranch || settings.forcePush)) {
      let offset = 0;
      while (args[offset]?.startsWith("-") === true) {
        const option = args[offset]!;
        if (
          option === "-C" ||
          option === "-c" ||
          option === "--git-dir" ||
          option === "--work-tree"
        ) {
          const value = args[offset + 1];
          if (option !== "-c") {
            cwd =
              option === "-C" && cwd !== null && value !== undefined && isLiteralPath(value)
                ? path.resolve(cwd, value)
                : null;
          }
          offset += 2;
        } else {
          if (option.startsWith("--git-dir=") || option.startsWith("--work-tree=")) cwd = null;
          offset += 1;
        }
      }
      if (args[offset] !== "push") continue;
      const destination = pushDestination(args.slice(offset + 1));
      if (destination.dryRun) continue;
      if (settings.forcePush && destination.force) {
        const remote = literalLabel(destination.remote) ?? "Git remote";
        actions.push({ kind: "irreversible", summary: "Force push with Git", target: remote });
      }
      if (!settings.pushDefaultBranch) continue;
      const pushed = yield* pushedBranches(cwd, destination, git).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (pushed === null) {
        actions.push({
          kind: "push-default-branch",
          summary: "Push to a Git destination T3 could not verify",
          target: literalLabel(destination.remote) ?? "Git remote",
        });
      } else if (pushed.defaultBranch !== undefined) {
        actions.push({
          kind: "push-default-branch",
          summary: "Push to the default branch",
          target: `${pushed.remote}/${pushed.defaultBranch}`,
        });
      }
    }

    if (name === "gh" && settings.mergePullRequest && args[0] === "pr" && args[1] === "merge") {
      const number = args.slice(2).find((arg) => /^\d{1,15}$/u.test(arg));
      actions.push({
        kind: "merge",
        summary: "Merge a GitHub pull request",
        target: number === undefined ? "GitHub pull request" : `Pull request #${number}`,
      });
    }

    if (name === "rm" && settings.deleteOutsideWorkspace) {
      const separator = args.indexOf("--");
      const beforeSeparator = separator < 0 ? args : args.slice(0, separator);
      const options = beforeSeparator.filter((arg) => arg.startsWith("-") && arg !== "-");
      const recursive = options.some(
        (arg) => /^-(?!-)[a-z]*[rR][a-z]*$/u.test(arg) || arg === "--recursive",
      );
      const force = options.some((arg) => /^-(?!-)[a-z]*f[a-z]*$/iu.test(arg) || arg === "--force");
      if (recursive && force) {
        const operands = [
          ...beforeSeparator.filter((arg) => !options.includes(arg)),
          ...(separator < 0 ? [] : args.slice(separator + 1)),
        ];
        const outside = yield* Effect.findFirst(operands, (operand) =>
          outsideWorkspace({ operand, cwd, workspace, path, fileSystem }),
        );
        if (outside._tag === "Some") {
          actions.push({
            kind: "delete",
            summary: "Recursively force-delete a path outside or unverified in the workspace",
            target: literalLabel(outside.value) ?? "A shell path",
          });
        }
      }
    }

    if (settings.sendMessage && !args.includes("--help") && !args.includes("--version")) {
      const words = [name, ...args];
      const cli = MESSAGE_COMMANDS.find((prefix) =>
        prefix.every((word, index) => words[index] === word),
      );
      if (cli !== undefined) {
        actions.push({
          kind: "send-message",
          summary: "Send a message from the shell",
          target: cli.join(" "),
        });
      }
    }
  }
  return actions;
});
