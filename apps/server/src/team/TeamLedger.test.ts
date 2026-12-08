import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ThreadId,
  type OrchestrationV2Subagent,
  type TeamLedgerError,
  type TeamLedgerSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamLedger from "./TeamLedger.ts";

const NOW = Date.parse("2026-09-03T12:00:00.000Z");
const TEAM = ThreadId.make("thread:team");
const LEAD = ThreadId.make("thread:project-lead");
const PROJECT = ProjectId.make("project-1");
const at = (minutesAgo: number) => DateTime.makeUnsafe(NOW - minutesAgo * 60_000);

const task = (
  id: string,
  status: OrchestrationV2Subagent["status"],
  overrides: Partial<OrchestrationV2Subagent> = {},
) =>
  ({
    id: NodeId.make(id),
    childThreadId: ThreadId.make(`thread:${id}`),
    title: `Task ${id}`,
    prompt: `Prompt ${id}`,
    model: "opus",
    team: { memberId: "builder" },
    status,
    result: null,
    startedAt: at(30),
    completedAt: null,
    updatedAt: at(30),
    ...overrides,
  }) as unknown as OrchestrationV2Subagent;

const shell = (id: string, pending: "command" | null = null) => ({
  id,
  projectId: PROJECT,
  title: `Title ${id}`,
  deletedAt: null,
  pendingRuntimeRequest:
    pending === null ? null : { id: "request", kind: pending, createdAt: at(5) },
});

const run = <A>(
  subagents: Record<string, ReadonlyArray<OrchestrationV2Subagent>>,
  shells: Record<string, ReturnType<typeof shell>>,
  body: Effect.Effect<A, TeamLedgerError, TeamLedger.TeamLedger>,
  threadId: string = TEAM,
  decision?: string,
) =>
  body.pipe(
    Effect.provide(
      TeamLedger.layer.pipe(
        Layer.provide(
          Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
            getThreadShell: (id) => Effect.succeed((shells[id] ?? null) as never),
            getRecentNotes: () =>
              Effect.succeed(
                decision === undefined
                  ? []
                  : [
                      {
                        id: MessageId.make("message:team-decision:1"),
                        createdAt: at(1),
                        text: decision,
                      } as never,
                    ],
              ),
            getThreadRecords: (id) => Effect.succeed({ subagents: subagents[id] ?? [] } as never),
          }),
        ),
        Layer.provide(
          ServerSettings.ServerSettingsService.layerTest({
            team: {
              threadId,
              members: [
                {
                  id: "builder",
                  label: "Builder",
                  role: "builder",
                  instructions: "",
                  chain: [{ instanceId: "codex", model: "gpt" }],
                  unattended: true,
                },
              ],
            },
          } as never),
        ),
      ),
    ),
  );

it.effect("groups team tasks into needs you, in flight, and done in the last 24 hours", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const result = yield* run(
      {
        [TEAM]: [
          task("running", "running"),
          task("on-pc", "running", {
            childThreadId: null,
            remoteChild: { environmentId: EnvironmentId.make("environment:pc"), label: "PC" },
            startedAt: at(45),
          }),
          task("queued", "pending", { startedAt: null }),
          task("fresh", "completed", {
            completedAt: at(60),
            result: "Fixed\nthe bug.",
          }),
          task("failed", "failed", { completedAt: at(120) }),
          task("stopped", "interrupted", { completedAt: at(180) }),
          task("stale", "completed", { completedAt: at(25 * 60) }),
          task("untagged", "running", { team: undefined }),
          task("lead", "running", { childThreadId: LEAD, team: undefined }),
        ],
        [LEAD]: [task("nested", "running", { projectId: ProjectId.make("project-2") })],
      },
      {
        [TEAM]: shell(TEAM),
        [LEAD]: shell(LEAD),
        "thread:running": shell("running", "command"),
      },
      TeamLedger.TeamLedger.use((ledger) => ledger.ledger),
    );
    assert.equal(result.teamThreadId, TEAM);
    assert.deepEqual(
      result.needsYou.map((entry) => [entry.threadId, entry.kind]),
      [["thread:running", "command"]],
    );
    assert.deepEqual(
      result.inFlight.map((entry) => [
        entry.taskId,
        entry.status,
        entry.memberLabel,
        entry.environment,
        entry.projectId,
      ]),
      [
        ["on-pc", "running", "Builder", "PC", PROJECT],
        ["running", "running", "Builder", undefined, PROJECT],
        ["nested", "running", "Builder", undefined, "project-2"],
        ["queued", "queued", "Builder", undefined, PROJECT],
      ],
    );
    assert.deepEqual(
      result.recentlyDone.map((entry) => [entry.taskId, entry.outcome, entry.preview]),
      [
        ["fresh", "completed", "Fixed the bug."],
        ["failed", "failed", null],
        ["stopped", "cancelled", null],
      ],
    );
  }),
);

it.effect("is empty until a Team thread exists", () =>
  Effect.gen(function* () {
    const result = yield* run(
      {},
      {},
      TeamLedger.TeamLedger.use((ledger) => ledger.ledger),
      "",
    );
    assert.deepEqual(result, {
      teamThreadId: null,
      needsYou: [],
      inFlight: [],
      recentlyDone: [],
      recentDecisions: [],
    });
  }),
);

it.effect("adds a turn note in the Team thread only", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const notes = yield* run(
      { [TEAM]: [task("running", "running")] },
      { [TEAM]: shell(TEAM) },
      Effect.gen(function* () {
        const ledger = yield* TeamLedger.TeamLedger;
        return [yield* ledger.turnNote(TEAM), yield* ledger.turnNote(ThreadId.make("other"))];
      }),
      TEAM,
      "Keep the older API.",
    );
    assert.deepEqual(notes, [
      "Team ledger (nabilcode): 1 in flight, 1 recent decision.\n- Decision: Keep the older API.\n- builder: Task running (opus, 30m)",
      undefined,
    ]);
  }),
);

const entry = (index: number) => ({
  taskId: NodeId.make(`task-${index}`),
  threadId: null,
  title: `A task with a long title that goes on and on and on ${index}`,
  memberId: "builder",
  memberLabel: "Builder",
  model: "claude-opus-4-1-20250805",
  projectId: null,
  startedAt: DateTime.formatIso(at(90)),
  status: "running" as const,
});

const empty: TeamLedgerSnapshot = {
  teamThreadId: TEAM,
  needsYou: [],
  inFlight: [],
  recentlyDone: [],
  recentDecisions: [],
};

it("leaves the note out of an empty ledger and caps a long one", () => {
  assert.isUndefined(TeamLedger.formatLedgerNote(empty, NOW));
  const note = TeamLedger.formatLedgerNote(
    { ...empty, inFlight: Array.from({ length: 9 }, (_, index) => entry(index)) },
    NOW,
  )!;
  assert.isAtMost(note.length, 600);
  assert.match(note, /^Team ledger \(nabilcode\): 9 in flight\./);
  assert.include(note, "- builder: A task with a long title");
  assert.notInclude(note, "task 5");
});

it("includes the team groups and recent decisions in Telegram status", () => {
  assert.equal(
    TeamLedger.formatLedgerStatus(empty, NOW),
    "Team\nNothing in flight, nothing waiting on you.",
  );
  assert.equal(
    TeamLedger.formatLedgerStatus(
      {
        ...empty,
        needsYou: [
          { threadId: LEAD, title: "Ship it?", kind: "command", since: "2026-09-03T11:00:00.000Z" },
        ],
        inFlight: [{ ...entry(1), title: "Fix login" }],
        recentDecisions: [
          {
            messageId: MessageId.make("message:team-decision:1"),
            recordedAt: DateTime.formatIso(at(1)),
            text: "Keep the older API.",
          },
        ],
        recentlyDone: [
          {
            taskId: NodeId.make("done"),
            threadId: null,
            title: "Write docs",
            memberId: "builder",
            memberLabel: "Builder",
            projectId: null,
            outcome: "failed",
            finishedAt: "2026-09-03T11:00:00.000Z",
            preview: null,
          },
        ],
      },
      NOW,
    ),
    [
      "Team",
      "Needs you (1)",
      "- Ship it?",
      "In flight (1)",
      "- Builder: Fix login (1h 30m)",
      "Done today (1)",
      "- Builder: Write docs (failed)",
      "Recent decisions (1)",
      "- Keep the older API.",
    ].join("\n"),
  );
});
