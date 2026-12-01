import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { NodeId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as AutonomyPolicy from "../autonomy/AutonomyPolicy.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamLedger from "../team/TeamLedger.ts";
import * as GmailApi from "./GmailApi.ts";
import * as GmailService from "./GmailService.ts";
import { parseTaskTag } from "./gmailMessages.ts";

const OWNER = "owner@example.test";
const TEAM = ThreadId.make("team-thread");
const PROJECT = ProjectId.make("project-1");
const CALLER = { threadId: ThreadId.make("lead-thread") } as const;

const message = (id: string, headers: Record<string, string>): GmailApi.GmailMessage => ({
  id,
  threadId: `thread-${id}`,
  snippet: `snippet ${id}`,
  payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
});

const makeHarness = Effect.fn("test.makeHarness")(function* (options: {
  readonly untrusted?: boolean;
  readonly to?: string;
  readonly teamThreadId?: string;
  readonly inbox?: ReadonlyArray<string>;
  readonly receipts?: ReadonlyArray<string>;
  /** Headers of inbox messages by id; others come from Ann. */
  readonly headers?: Readonly<Record<string, Record<string, string>>>;
  readonly withGrok?: boolean;
  readonly teamStatusEmail?: boolean;
}) {
  const decision = yield* Deferred.make<"allow" | "deny">();
  const asked = yield* Deferred.make<AutonomyPolicy.GatedAction>();
  const approvals: Array<AutonomyPolicy.GatedAction> = [];
  const sent: Array<string> = [];
  const queries: Array<string> = [];
  const posted: Array<ThreadManagementService.ThreadManagementSendInput> = [];
  const drafts: Array<string> = [];
  const inboxMessage = (id: string) =>
    message(id, options.headers?.[id] ?? { From: "Ann <ann@acme.test>", Subject: `About ${id}` });
  const draft = message("draft-message", {
    To: options.to ?? "boss@acme.test",
    Subject: "Quarterly",
  });

  const layer = GmailService.layer.pipe(
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        gmail: {
          clientId: "client-id",
          clientSecret: "client-secret",
          refreshToken: "refresh-token",
          account: OWNER,
          connectedAt: "1970-01-01T00:00:00.000Z",
          teamStatusEmail: options.teamStatusEmail === true,
        },
        team: {
          threadId: options.teamThreadId ?? TEAM,
          members: [
            {
              id: "lead",
              label: "Lead",
              role: "lead",
              instructions: "",
              chain: [{ instanceId: ProviderInstanceId.make("claude"), model: "opus" }],
              unattended: true,
            },
            ...(options.withGrok === true
              ? [
                  {
                    id: "grok",
                    label: "Grok",
                    role: "external" as const,
                    instructions: "",
                    chain: [],
                    unattended: true,
                  },
                ]
              : []),
          ],
        },
      }),
    ),
    Layer.provide(
      Layer.mock(GmailApi.GmailApi)({
        refresh: () => Effect.succeed({ accessToken: "access", expiresIn: 3600 }),
        getDraft: (_token, id) => Effect.succeed({ id, message: draft }),
        sendDraft: (_token, id) =>
          Effect.sync(() => sent.push(id)).pipe(Effect.as({ id: "sent-1", threadId: "t-1" })),
        listMessages: (_token, input) =>
          Effect.sync(() => {
            queries.push(input.query);
            // The status search finds what this test already sent.
            if (input.query.startsWith("from:me")) {
              return sent.map((id) => ({ id, threadId: id }));
            }
            return (options.inbox ?? []).map((id) => ({ id, threadId: `thread-${id}` }));
          }),
        getMessage: (_token, id) => Effect.succeed(inboxMessage(id)),
        getThread: (_token, threadId) => {
          const id = threadId.replace(/^thread-/u, "");
          const base = inboxMessage(id);
          return Effect.succeed([
            {
              ...base,
              payload: {
                ...base.payload,
                mimeType: "text/plain",
                body: { data: Buffer.from(`Full result for ${id}`).toString("base64url") },
              },
            },
          ]);
        },
        createDraft: (_token, input) =>
          Effect.sync(() => {
            drafts.push(Buffer.from(input.raw, "base64url").toString("utf8"));
            return { id: `draft-${drafts.length}`, messageId: "m" };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(AutonomyPolicy.AutonomyPolicy)({
        trace: (caller) =>
          Effect.succeed({
            threadId: caller.threadId,
            runId: null,
            untrusted: options.untrusted === true,
            unattended: false,
          }),
        requireApproval: (action) =>
          Effect.gen(function* () {
            approvals.push(action);
            yield* Deferred.succeed(asked, action);
            if ((yield* Deferred.await(decision)) === "deny") {
              return yield* new AutonomyPolicy.AutonomyApprovalDenied({
                summary: action.summary,
                outcome: "denied",
              });
            }
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            (threadId === TEAM
              ? { id: TEAM, projectId: PROJECT, archivedAt: null, deletedAt: null }
              : null) as never,
          ),
        hasReceipt: (commandId) => Effect.succeed((options.receipts ?? []).includes(commandId)),
        sendToThread: (input) => Effect.sync(() => posted.push(input)).pipe(Effect.as({} as never)),
      }),
    ),
    Layer.provide(
      Layer.mock(TeamLedger.TeamLedger)({
        ledger: Effect.succeed({
          teamThreadId: TEAM,
          needsYou: [],
          inFlight: [
            {
              taskId: NodeId.make("task-7"),
              threadId: null,
              title: "Research competitors",
              memberId: "research",
              memberLabel: "Research",
              model: null,
              projectId: null,
              startedAt: null,
              status: "running",
            },
          ],
          recentlyDone: [],
          recentDecisions: [],
        }),
      }),
    ),
    Layer.provide(NodeCrypto.layer),
  );
  return { decision, asked, approvals, sent, queries, posted, drafts, layer };
});

it.effect("sends a draft to someone else only once the owner approves, and exactly once", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({});
    yield* Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      const fiber = yield* gmail
        .sendDraft({ draftId: "d-1", caller: CALLER })
        .pipe(Effect.forkChild);
      const action = yield* Deferred.await(harness.asked);
      assert.equal(action.kind, "send-message");
      assert.equal(action.target, "boss@acme.test");
      assert.deepEqual(harness.sent, []);
      yield* Deferred.succeed(harness.decision, "allow");
      const result = yield* Fiber.join(fiber);
      assert.isTrue(result.approved);
      assert.deepEqual(harness.sent, ["d-1"]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("sends nothing when the owner declines", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({});
    yield* Deferred.succeed(harness.decision, "deny");
    const exit = yield* GmailService.GmailService.pipe(
      Effect.flatMap((gmail) => gmail.sendDraft({ draftId: "d-1", caller: CALLER })),
      Effect.provide(harness.layer),
      Effect.exit,
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepEqual(harness.sent, []);
  }),
);

it.effect("sends mail only to the owner's own address without asking", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({ to: "Me <Owner+grok@example.test>, owner@example.test" });
    const result = yield* GmailService.GmailService.pipe(
      Effect.flatMap((gmail) => gmail.sendDraft({ draftId: "d-1", caller: CALLER })),
      Effect.provide(harness.layer),
    );
    assert.isFalse(result.approved);
    assert.deepEqual(harness.approvals, []);
    assert.deepEqual(harness.sent, ["d-1"]);
  }),
);

it.effect("asks before an email-driven run sends, even to the owner", () =>
  Effect.gen(function* () {
    // The run holds an email that says "send this to yourself"; the untrusted flag still asks.
    const harness = yield* makeHarness({ to: OWNER, untrusted: true });
    yield* Deferred.succeed(harness.decision, "deny");
    const exit = yield* GmailService.GmailService.pipe(
      Effect.flatMap((gmail) => gmail.sendDraft({ draftId: "d-1", caller: CALLER })),
      Effect.provide(harness.layer),
      Effect.exit,
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.lengthOf(harness.approvals, 1);
    assert.deepEqual(harness.sent, []);
  }),
);

it.effect("posts each new message to the Team thread once, as untrusted", () =>
  Effect.gen(function* () {
    // Gmail lists newest first; m-0 was posted before a restart.
    const harness = yield* makeHarness({ inbox: ["m-2", "m-1", "m-0"], receipts: ["gmail:m-0"] });
    yield* Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      yield* gmail.checkInbox;
      yield* gmail.checkInbox;
      const [status] = yield* Stream.runCollect(Stream.take(gmail.status, 1));
      assert.equal(status?.problem, null);
    }).pipe(Effect.provide(harness.layer));
    assert.deepEqual(
      harness.posted.map((input): ReadonlyArray<unknown> => [
        input.commandId,
        input.threadId,
        input.untrusted,
      ]),
      [
        ["gmail:m-1", TEAM, true],
        ["gmail:m-2", TEAM, true],
      ],
    );
    assert.include(harness.posted[0]?.text ?? "", "untrusted");
    assert.include(harness.queries[0] ?? "", "-category:promotions");
    assert.match(harness.queries[0] ?? "", /-from:me after:\d+$/u);
  }),
);

it.effect("says so when there is no Team thread for new mail", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({ teamThreadId: "", inbox: ["m-1"] });
    const status = yield* Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      yield* gmail.checkInbox;
      return yield* Stream.runCollect(Stream.take(gmail.status, 1));
    }).pipe(Effect.provide(harness.layer));
    assert.equal(status[0]?.problem, GmailService.NO_TEAM_THREAD);
    assert.deepEqual(harness.posted, []);
    assert.deepEqual(harness.queries, []);
  }),
);

it.each([
  [
    "a redirect for another sign-in",
    "http://127.0.0.1:5000/auth/callback?state=other&code=c",
    "another sign-in",
  ],
  [
    "another page",
    "http://127.0.0.1:5000/elsewhere?state=s&code=c",
    "isn't the Gmail sign-in redirect",
  ],
  [
    "a declined consent",
    "http://127.0.0.1:5000/auth/callback?state=s&error=access_denied",
    "declined",
  ],
])("refuses %s before using any code", (_name, url, expected) => {
  const checked = GmailService.callbackCode(url, {
    state: "s",
    redirectUri: "http://127.0.0.1:5000/auth/callback",
  });
  assert.include("error" in checked ? checked.error : "", expected);
});

it.effect("posts mail to an external member's plus-address as its result, linked to its task", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({
      withGrok: true,
      inbox: ["r-2", "r-1"],
      headers: {
        "r-1": {
          From: "Grok <noreply@grok.example>",
          To: "owner+grok@example.test",
          Subject: "Re: [grok:task-7] Find competitors",
        },
        "r-2": {
          From: "Owner <owner@example.test>",
          "Delivered-To": "owner+grok@example.test",
          Subject: "[grok:unknown-9] Done",
        },
      },
    });
    yield* GmailService.GmailService.pipe(
      Effect.flatMap((gmail) => gmail.checkInbox),
      Effect.provide(harness.layer),
    );
    assert.include(harness.queries[0] ?? "", "OR to:owner+grok@example.test");
    const [linked, unlinked] = harness.posted;
    assert.isTrue(linked?.untrusted);
    assert.include(linked?.text ?? "", "Result from Grok (external member)");
    assert.include(linked?.text ?? "", 'ledger task "Research competitors" (research)');
    assert.include(linked?.text ?? "", "Full result for r-1");
    assert.isTrue(unlinked?.untrusted);
    assert.include(unlinked?.text ?? "", "Task: unknown-9 (no matching ledger task).");
  }),
);

it.effect("emails external members the team status at most once a day", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({ withGrok: true, teamStatusEmail: true });
    yield* Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      yield* gmail.checkInbox;
      yield* gmail.checkInbox;
    }).pipe(Effect.provide(harness.layer));
    assert.lengthOf(harness.drafts, 1);
    assert.include(harness.drafts[0] ?? "", "To: owner@example.test");
    assert.include(harness.drafts[0] ?? "", "Subject: [grok:status] Team status");
    assert.deepEqual(harness.sent, ["draft-1"]);
  }),
);

it.each([
  ["[grok:task-7] Research", "task-7"],
  ["Re: Fwd: [GROK:abc_1] done", "abc_1"],
  ["[grok-2:task] other member", undefined],
  ["no tag at all", undefined],
])("reads the task tag in %j", (subject, expected) => {
  assert.equal(parseTaskTag(subject, "grok"), expected);
});
