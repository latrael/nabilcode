import { assert, it } from "@effect/vitest";
import { MessageId, ProjectId } from "@t3tools/contracts";

import { threadMovedNote } from "./ThreadMovedNote.ts";

const movedFrom = (folderMoved: boolean) => ({
  projectId: ProjectId.make("general"),
  folder: "/general/old",
  folderMoved,
  afterRunOrdinal: 2,
});
const run = (
  ordinal: number,
  status: "completed" | "interrupted" | "failed",
  message = ordinal,
) => ({
  ordinal,
  status,
  userMessageId: MessageId.make(`message-${message}`),
});
const note = (
  overrides: Partial<Parameters<typeof threadMovedNote>[0]> & { readonly ordinal?: number },
) =>
  threadMovedNote({
    movedFrom: movedFrom(true),
    cwd: "/projects/new",
    run: { ordinal: overrides.ordinal ?? 3 },
    runs: [run(1, "completed"), run(2, "completed")],
    commandMessageIds: new Set(),
    ...overrides,
  });

it("names both folders, and says what happened to the old one", () => {
  const moved = note({});
  assert.include(moved, "/general/old");
  assert.include(moved, "/projects/new");
  assert.include(moved, "no longer exists");
  const stayed = note({ movedFrom: movedFrom(false) });
  assert.include(stayed, "/general/old");
  assert.include(stayed, "/projects/new");
  assert.include(stayed, "still in /general/old");
});

it.each([
  ["the thread never moved", { movedFrom: null }],
  ["the working folder is unknown", { cwd: null }],
  ["the run is not after the move", { ordinal: 2 }],
  [
    "a completed run after the move was told",
    { ordinal: 5, runs: [run(3, "completed"), run(4, "failed")] },
  ],
  ["an interrupted run after the move was told", { ordinal: 4, runs: [run(3, "interrupted")] }],
])("says nothing when %s", (_name, overrides) => {
  assert.equal(note(overrides), "");
});

it.each([
  ["the only later run failed", { ordinal: 4, runs: [run(3, "failed")] }],
  [
    "the only later run was a compaction or goal command",
    {
      ordinal: 4,
      runs: [run(3, "completed")],
      commandMessageIds: new Set([MessageId.make("message-3")]),
    },
  ],
])("tells the agent again when %s", (_name, overrides) => {
  assert.notEqual(note(overrides), "");
});
