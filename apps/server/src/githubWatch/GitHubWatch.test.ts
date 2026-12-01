import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ScheduledTaskError, ThreadId } from "@t3tools/contracts";
import type {
  SourceControlActivity,
  SourceControlDriverInstance,
} from "@t3tools/source-control-core/server/driver";
import * as Mac from "effect/crypto/Mac";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { v2PullRequestThread } from "../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedFolders from "../project/ManagedProjectFolders.ts";
import { githubWatchTaskIds } from "../scheduledTasks/builtInTasks.ts";
import * as Tasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControl from "../sourceControl/builtInDrivers.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "../sourceControl/sourceControlDefinitions.ts";
import * as TeamService from "../team/TeamService.ts";
import * as Telegram from "../telegram/TelegramBridge.ts";
import * as GitHubWatch from "./GitHubWatch.ts";

const start = Date.parse("2026-11-30T00:00:00Z");
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));
const teamThreadId = ThreadId.make("team-thread");
const chain = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" };
const thread = v2PullRequestThread({
  id: teamThreadId,
  projectId: ProjectId.make("team-project"),
  title: "Team",
  modelSelection: chain,
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  pullRequests: [],
  latestUserMessageAt: null,
  createdAt: iso(start),
  updatedAt: iso(start),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
});

const config = {
  enabled: true,
  repositories: ["Acme/Web", "acme/web"],
  intervalMinutes: 1,
  digestTime: "23:59",
  webhookEnabled: false,
};

const issue = (id: string, occurredAt: number): SourceControlActivity => ({
  id,
  occurredAt,
  kind: "issue",
  title: `Bug ${id}`,
  body: "Untrusted issue text",
  url: `https://github.com/acme/web/issues/${id}`,
});

function harness(options: { noTeam?: boolean; noRunner?: boolean } = {}) {
  const sent: Threads.ThreadManagementSendInput[] = [];
  const windows: Array<{ repository: string; since: number; until: number }> = [];
  const activity: SourceControlActivity[] = [];
  const work = new Map<string, Effect.Effect<void>>();
  const telegram: string[] = [];

  const rest: NonNullable<SourceControlDriverInstance["listRepositoryActivity"]> = (input) =>
    Effect.sync(() => {
      windows.push(input);
      return activity;
    });

  const base = Layer.mergeAll(
    NodeCrypto.layer,
    ManagedPolicy.layerTest(),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
    Layer.mock(ManagedFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.succeed(Scheduler.Scheduler, {
      register: (name, run) =>
        Effect.context<
          typeof run extends Effect.Effect<infer _A, infer _E, infer R> ? R : never
        >().pipe(
          Effect.map((context) => {
            work.set(name, run.pipe(Effect.provideContext(context), Effect.orDie));
          }),
        ),
    }),
    Layer.mock(Threads.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(thread),
      sendToThread: (input) =>
        Effect.sync(() => {
          sent.push(input);
          return {} as Threads.ThreadManagementSendResult;
        }),
    }),
    ServerSettings.layerTest({ team: { threadId: options.noTeam ? "" : teamThreadId } }),
    Layer.mock(TeamService.TeamService)({
      roster: Effect.succeed({
        reservePercent: 85,
        members: [
          {
            id: "runner",
            label: "Runner",
            role: "runner",
            unattended: !options.noRunner,
            instructions: "",
            windows: [],
            target: chain,
          },
        ],
      }),
    }),
    Layer.mock(Telegram.TelegramBridge)({
      notify: (message) =>
        Effect.sync(() => {
          telegram.push(message);
        }),
    }),
    Layer.succeed(SourceControl.SourceControlDrivers, [
      {
        driver: BUILT_IN_SOURCE_CONTROL_DRIVER_LIST[0],
        instance: { listRepositoryActivity: rest } as SourceControlDriverInstance,
      },
    ]),
  );
  const layer = GitHubWatch.layer.pipe(
    Layer.provideMerge(Tasks.layer),
    Layer.provideMerge(base),
    Layer.provide(Sqlite.layerMemory),
  );
  const tick = (name = "scheduled-tasks") =>
    Effect.suspend(() => work.get(name) ?? Effect.die("Scheduler not registered"));
  return { activity, sent, windows, telegram, layer, tick };
}

const waitForPoll = (at: number) =>
  Effect.gen(function* () {
    const watch = yield* GitHubWatch.GitHubWatch;
    return yield* watch.subscribe().pipe(
      Stream.filter(
        ({ poll }) =>
          poll?.lastRunAt === iso(at) &&
          (poll.lastRunStatus === "succeeded" || poll.lastRunStatus === "failed"),
      ),
      Stream.runHead,
    );
  });

it.effect("advances the repository cursor, dedupes overlap, and queues untrusted triage", () => {
  const h = harness();
  return Effect.gen(function* () {
    const watch = yield* GitHubWatch.GitHubWatch;
    yield* TestClock.setTime(start);
    const saved = yield* watch.configure(config);
    assert.deepEqual(saved.config.repositories, ["acme/web"]);
    assert.isNull(saved.blocked);

    h.activity.push(issue("1", start - 1), issue("2", start + 2_000), issue("3", start + 60_000));
    yield* TestClock.setTime(start + 60_000);
    yield* h.tick();
    yield* waitForPoll(start + 60_000);

    assert.deepEqual(
      h.sent.map(({ messageId }) => messageId),
      ["github-watch:acme/web:issue:2"],
    );
    const [message] = h.sent;
    assert.include(message, {
      threadId: teamThreadId,
      untrusted: true,
      unattended: true,
      mode: "queue",
    });
    assert.include(message?.text, "@runner");
    assert.include(message?.text, "Untrusted issue text");

    yield* TestClock.setTime(start + 360_000);
    yield* h.tick();
    yield* waitForPoll(start + 360_000);
    assert.deepEqual(
      h.sent.map(({ messageId }) => messageId),
      ["github-watch:acme/web:issue:2", "github-watch:acme/web:issue:3"],
    );

    yield* TestClock.setTime(start + 420_000);
    yield* h.tick();
    yield* waitForPoll(start + 420_000);
    assert.deepEqual(h.windows, [
      { repository: "acme/web", since: start, until: start + 60_000 },
      { repository: "acme/web", since: start, until: start + 360_000 },
      { repository: "acme/web", since: start + 60_000, until: start + 420_000 },
    ]);
    assert.lengthOf(h.sent, 2);
  }).pipe(Effect.provide(h.layer));
});

it.effect.each([
  { option: { noTeam: true }, status: "Create a Team thread" },
  { option: { noRunner: true }, status: "Add a Runner" },
])("reports missing Team setup in status: $status", ({ option, status }) => {
  const h = harness(option);
  return Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const watch = yield* GitHubWatch.GitHubWatch;
    assert.include((yield* watch.configure(config)).blocked, status);
    yield* TestClock.setTime(start + 60_000);
    yield* h.tick();
    yield* waitForPoll(start + 60_000);
    assert.isEmpty(h.windows);
    assert.isEmpty(h.sent);
  }).pipe(Effect.provide(h.layer));
});

it.effect("uses the scheduled webhook signature and keeps built-in tasks private", () => {
  const h = harness();
  return Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const watch = yield* GitHubWatch.GitHubWatch;
    const tasks = yield* Tasks.ScheduledTaskService;
    const input = { ...config, webhookEnabled: true };
    const rejected = yield* watch.configure(input).pipe(Effect.flip);
    assert.include(rejected.message, "signing secret");

    const configured = yield* watch.configure({ ...input, webhookSecret: "test-secret" });
    assert.isTrue(configured.endpoint?.hasSecret);
    assert.isEmpty((yield* tasks.list()).tasks);
    for (const id of Object.values(githubWatchTaskIds)) {
      const rejected = yield* tasks.setEnabled({ id, enabled: false }).pipe(Effect.flip);
      assert.instanceOf(rejected, ScheduledTaskError);
    }
    const token = configured.endpoint?.path.split("/").at(-1) ?? "";
    const bodyText = JSON.stringify({ repository: { full_name: "acme/web" }, action: "opened" });
    const body = new TextEncoder().encode(bodyText);
    const request = {
      hookId: githubWatchTaskIds.webhook,
      token,
      method: "POST",
      path: configured.endpoint?.path ?? "",
      query: "",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "delivery-1",
      },
      bodyText,
      body,
    };
    assert.equal((yield* tasks.triggerWebhook(request))._tag, "rejected_signature");

    const mac = yield* Mac.Mac;
    const key = yield* Mac.key(Mac.hmacSha256, new TextEncoder().encode("test-secret"));
    const signature = `sha256=${Hex.encode(yield* mac.sign(key, body))}`;
    const signed = {
      ...request,
      headers: { ...request.headers, "x-hub-signature-256": signature },
    };
    const accepted = yield* tasks.triggerWebhook(signed);
    assert.include(accepted, { _tag: "accepted", outcome: "accepted" });
    const duplicate = yield* tasks.triggerWebhook(signed);
    assert.include(duplicate, { _tag: "accepted", outcome: "duplicate" });

    h.activity.push(issue("1", start + 1_000));
    yield* TestClock.setTime(start + 15_000);
    yield* h.tick("webhook-coalescing");
    yield* watch.subscribe().pipe(
      Stream.filter(({ webhook }) => webhook?.lastRunStatus === "succeeded"),
      Stream.runHead,
    );
    assert.deepEqual(
      h.sent.map(({ messageId }) => messageId),
      ["github-watch:acme/web:issue:1"],
    );
    assert.lengthOf(h.windows, 1);
  }).pipe(Effect.provide(h.layer));
});

it.effect("sends the daily digest through Telegram", () => {
  const h = harness();
  return Effect.gen(function* () {
    yield* TestClock.setTime(start);
    const watch = yield* GitHubWatch.GitHubWatch;
    const minute = yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone).pipe(
      Effect.map((now) => DateTime.toParts(DateTime.addDuration(now, "2 minutes"))),
    );
    const time = `${String(minute.hour).padStart(2, "0")}:${String(minute.minute).padStart(2, "0")}`;
    yield* watch.configure({ ...config, digestTime: time });
    h.activity.push(issue("1", start + 1_000));
    yield* TestClock.setTime(start + 60_000);
    yield* h.tick();
    yield* waitForPoll(start + 60_000);
    yield* TestClock.setTime(start + 120_000);
    yield* h.tick();
    yield* watch.subscribe().pipe(
      Stream.filter(({ digest }) => digest?.lastRunStatus === "succeeded"),
      Stream.runHead,
    );
    assert.lengthOf(h.telegram, 1);
    assert.include(h.telegram[0], "Issues: 1");
    assert.include(h.telegram[0], "https://github.com/acme/web/issues/1");
  }).pipe(Effect.provide(h.layer));
});

it("formats the daily digest with counts and bounded item links", () => {
  assert.equal(GitHubWatch.formatGitHubDigest([], []), "GitHub watch digest\nNo new activity.");
  assert.equal(
    GitHubWatch.formatGitHubDigest(
      [
        { kind: "issue", count: 2 },
        { kind: "ci_failure", count: 1 },
      ],
      [{ ...issue("2", start), repository: "acme/web", title: "Bug \n  two" }],
    ),
    [
      "GitHub watch digest",
      "Issues: 2",
      "Pull requests: 0",
      "Review comments: 0",
      "CI failures: 1",
      "",
      "• acme/web · Issue · Bug two",
      "https://github.com/acme/web/issues/2",
      "And 2 more in the Team thread.",
    ].join("\n"),
  );
});
