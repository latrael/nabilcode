import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { shellActions } from "./shellActions.ts";

const layer = Layer.merge(
  NodeServices.layer,
  Layer.mock(GitVcsDriver.GitVcsDriver)({
    resolveDefaultBranchName: (_cwd, remote) =>
      Effect.succeed(remote === "origin" ? "trunk" : null),
    // The sibling checkout sits on the default branch; the workspace on a topic branch.
    statusDetailsLocal: (cwd) =>
      Effect.succeed({
        branch: cwd.endsWith("workspace-other") ? "trunk" : "topic",
        upstreamRef: cwd.endsWith("workspace-other") ? "origin/trunk" : null,
      } as never),
  }),
);

it.layer(layer)("shell approvals", (it) => {
  it.effect("matches the enabled actions and checks Git destinations and workspace paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const workspace = path.join(root, "workspace");
      const sibling = path.join(root, "workspace-other");
      yield* fileSystem.makeDirectory(workspace);
      yield* fileSystem.makeDirectory(sibling);
      yield* fileSystem.symlink(sibling, path.join(workspace, "link"));
      const defaults = DEFAULT_SERVER_SETTINGS.autonomy.shellApprovals;
      const rows = [
        ["git push origin topic:refs/heads/trunk", ["push-default-branch"]],
        ["git -C . push origin refs/heads/trunk:topic", []],
        ["git push origin --force-with-lease=topic topic", ["irreversible"]],
        ["git push origin +topic:trunk", ["irreversible", "push-default-branch"]],
        ["git push origin topic", []],
        ["git push origin HEAD", []],
        ["git push -u origin HEAD", []],
        ["git push", []],
        ["git --no-pager push origin trunk", ["push-default-branch"]],
        [`cd '${sibling}' && git push`, ["push-default-branch"]],
        [`git -C '${sibling}' push origin HEAD`, ["push-default-branch"]],
        ["git push git@example.com:repo.git main", ["push-default-branch"]],
        ["git push origin --all", ["push-default-branch"]],
        ['git push origin "$BRANCH"', ["push-default-branch"]],
        ["git push origin trunk --dry-run", []],
        ["gh pr merge 42", ["merge"]],
        ["gh issue comment 42 --body note", []],
        ["gog gmail send --to example@example.com", ["send-message"]],
        ["msmtp --version", []],
        ["rm -rf ./scratch", []],
        ["rm -r ./link/file", []],
        ["rm -r -f ./link/file", ["delete"]],
        [`rm -fr '${path.join(sibling, "scratch")}'`, ["delete"]],
        [`cd '${sibling}' && rm -rf scratch`, ["delete"]],
        ["rm -rf -- ./scratch", []],
        ['rm -rf "$OUTSIDE"', ["delete"]],
        ["echo 'gh pr merge 42'", []],
        ["echo ok\n# wait\ngh pr merge 42", ["merge"]],
        ["bash -lc 'cd .. && rm -rf outside'", ["delete"]],
        ["command git push origin trunk; gh pr merge 42", ["push-default-branch", "merge"]],
      ] as const;
      for (const [source, expected] of rows) {
        const actual = yield* shellActions({
          command: { source, cwd: workspace },
          workspace,
          settings: defaults,
          path,
          fileSystem,
          git,
        });
        assert.deepEqual(
          actual.map((action) => action.kind),
          [...expected],
          source,
        );
      }
      const disabled = yield* shellActions({
        command: {
          executable: "/usr/bin/git",
          args: ["push", "--force", "origin", "topic"],
          cwd: workspace,
        },
        workspace,
        settings: { ...defaults, forcePush: false },
        path,
        fileSystem,
        git,
      });
      assert.deepEqual(disabled, []);
    }),
  );
});
