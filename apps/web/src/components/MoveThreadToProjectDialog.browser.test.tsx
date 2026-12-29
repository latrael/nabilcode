import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";

const createFromThread = vi.hoisted(() => vi.fn());

const environmentId = EnvironmentId.make("environment-1");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => ({
    title: "Weekly Notes",
    projectId: ProjectId.make("general"),
  })) as never,
  useProjects: (() => []) as never,
  useServerConfigs: (() =>
    new Map([
      [
        environmentId,
        { scratchWorkspaceRoot: "/scratch", settings: { addProjectBaseDirectory: "/work" } },
      ],
    ])) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => createFromThread) as never,
}));

import { MoveThreadToProjectDialogHost } from "./MoveThreadToProjectDialog";
import { openMoveThreadToProject } from "./moveThreadToProjectDialogState";

describe("MoveThreadToProjectDialog", () => {
  it("lets the folder follow the name until it is edited, and keeps the input on a server error", async () => {
    createFromThread
      .mockReset()
      .mockResolvedValue(
        AsyncResult.failure(
          Cause.fail(new Error("/work/other already exists. Pick another name.")),
        ),
      );
    await using _screen = await render(<MoveThreadToProjectDialogHost />);
    await act(() => openMoveThreadToProject(threadRef));

    const name = page.getByLabelText("Name");
    const location = page.getByLabelText("Location");
    await expect.element(location).toHaveValue("/work/weekly-notes");
    await userEvent.fill(name, "Site Redesign");
    await expect.element(location).toHaveValue("/work/site-redesign");

    await userEvent.fill(location, "/elsewhere/site");
    await userEvent.fill(name, "Other");
    await expect.element(location).toHaveValue("/elsewhere/site");

    await userEvent.fill(name, "Other");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByText("/work/other already exists. Pick another name."))
      .toBeInTheDocument();
    expect(createFromThread).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        threadId: threadRef.threadId,
        title: "Other",
        workspaceRoot: "/elsewhere/site",
        initializeGit: true,
      },
    });
    await expect.element(name).toHaveValue("Other");
    await expect.element(page.getByRole("button", { name: "Create project" })).toBeEnabled();
  });
});
