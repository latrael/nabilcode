import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as AutonomyPolicy from "../autonomy/AutonomyPolicy.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamLedger from "../team/TeamLedger.ts";
import * as VoiceNoteTranscriber from "../speech/VoiceNoteTranscriber.ts";
import * as TelegramApi from "./TelegramApi.ts";
import * as TelegramBridge from "./TelegramBridge.ts";
import { LINK_REJECTED, REQUEST_EXPIRED, VOICE_UNAVAILABLE } from "./telegramUpdates.ts";

const TOKEN = "123456:SECRET-TOKEN";
const OWNER = 7;
const STRANGER = 9;
const THREAD = ThreadId.make("thread-1");
const PROJECT = ProjectId.make("project-1");

interface TelegramCall {
  readonly method: string;
  readonly body: Record<string, unknown>;
}

const text = (updateId: number, from: number, body: string) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    chat: { id: from, type: "private" },
    from: { id: from },
    text: body,
  },
});

const voice = (updateId: number, fileId: string) => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    chat: { id: OWNER, type: "private" },
    from: { id: OWNER },
    voice: { file_id: fileId, duration: 4 },
  },
});

/**
 * A bot API whose getUpdates long-polls on `updates`, so a test hands it each batch.
 * A downloaded file's bytes are its id.
 */
const makeTelegram = Effect.fn("test.makeTelegram")(function* (
  fails: (method: string) => boolean = () => false,
) {
  const updates = yield* Queue.unbounded<ReadonlyArray<unknown>>();
  const calls: Array<TelegramCall> = [];
  const waiters: Array<{
    readonly matches: (calls: ReadonlyArray<TelegramCall>) => boolean;
    readonly done: Deferred.Deferred<void>;
  }> = [];
  const waitFor = Effect.fn("test.telegram.waitFor")(function* (
    matches: (calls: ReadonlyArray<TelegramCall>) => boolean,
  ) {
    if (matches(calls)) return;
    const done = yield* Deferred.make<void>();
    waiters.push({ matches, done });
    yield* Deferred.await(done);
  });
  const client = HttpClient.make((request) => {
    const method = request.url.split("/").at(-1) ?? "";
    const body =
      request.body._tag === "Uint8Array"
        ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Record<string, unknown>)
        : {};
    calls.push({ method, body });
    const settle = Effect.forEach(
      waiters.filter((waiter) => waiter.matches(calls)),
      (waiter) => Deferred.succeed(waiter.done, undefined),
      { discard: true },
    );
    if (request.url.includes("/file/bot")) {
      return settle.pipe(
        Effect.as(
          HttpClientResponse.fromWeb(request, new Response(new TextEncoder().encode(method))),
        ),
      );
    }
    if (fails(method)) {
      return settle.pipe(
        Effect.andThen(
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          ),
        ),
      );
    }
    const result: Effect.Effect<unknown> =
      method === "getUpdates"
        ? Queue.take(updates)
        : Effect.succeed(
            method === "getMe"
              ? { id: 42 }
              : method === "getFile"
                ? { file_path: `voice/${String(body.file_id)}` }
                : true,
          );
    return settle.pipe(
      Effect.andThen(result),
      Effect.map((value) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ ok: true, result: value }), {
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
  });
  const count = (method: string) => (all: ReadonlyArray<TelegramCall>) =>
    all.filter((call) => call.method === method).length;
  return { calls, client, updates, waitFor, count };
});

type TelegramOverrides = NonNullable<
  NonNullable<Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0]>["telegram"]
>;

// The test settings service never announces changes, so this one does.
const layerSettings = (telegram: TelegramOverrides, teamThreadId = "") =>
  Layer.effect(
    ServerSettings.ServerSettingsService,
    Effect.gen(function* () {
      const base = yield* ServerSettings.ServerSettingsService;
      const changes = yield* PubSub.unbounded<ServerSettingsValue>();
      return {
        ...base,
        updateSettings: (patch) =>
          base.updateSettings(patch).pipe(Effect.tap((next) => PubSub.publish(changes, next))),
        streamChanges: Stream.fromPubSub(changes),
        subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
      } satisfies ServerSettings.ServerSettingsService["Service"];
    }),
  ).pipe(
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        telegram: {
          enabled: true,
          botToken: TOKEN,
          allowedUserIds: [String(OWNER)],
          threadId: THREAD,
          ...telegram,
        },
        team: { threadId: teamThreadId },
      }),
    ),
  );

const makeHarness = Effect.fn("test.makeHarness")(function* (options: {
  readonly telegram?: TelegramOverrides;
  readonly teamThreadId?: string;
  readonly fails?: (method: string) => boolean;
  readonly records?: (filter: unknown) => unknown;
}) {
  const telegram = yield* makeTelegram(options.fails);
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const sends: Array<ThreadManagementService.ThreadManagementSendInput> = [];
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const shell = {
    id: THREAD,
    projectId: PROJECT,
    title: "Fix the bug",
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    archivedAt: null,
    deletedAt: null,
  };
  const layer = TelegramBridge.layer.pipe(
    Layer.provideMerge(layerSettings(options.telegram ?? {}, options.teamThreadId)),
    Layer.provide(
      Layer.mock(SecretResolver.SecretResolver)({
        read: (references) => Effect.succeed(references.map(() => TOKEN)),
        label: () => Effect.succeed("Vault"),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(shell as never),
        listProjectThreads: () => Effect.succeed([shell] as never),
        sendToThread: (input) => Effect.sync(() => sends.push(input)).pipe(Effect.as({} as never)),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed((options.records?.(filter) ?? { turnItems: [] }) as never),
        dispatch: (command) =>
          Effect.sync(() => dispatched.push(command)).pipe(Effect.as({} as never)),
      }),
    ),
    Layer.provide(
      Layer.mock(TeamLedger.TeamLedger)({
        ledger: Effect.succeed({
          teamThreadId: THREAD,
          needsYou: [
            {
              threadId: THREAD,
              title: "Deploy?",
              kind: "command",
              since: "2026-09-03T10:00:00.000Z",
            },
          ],
          inFlight: [],
          recentlyDone: [],
          recentDecisions: [],
        } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.fromQueue(events) }),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        listShells: () => Effect.succeed([{ id: PROJECT, title: "nabilcode" }] as never),
      }),
    ),
    Layer.provide(
      Layer.mock(VoiceNoteTranscriber.VoiceNoteTranscriber)({
        transcribeOggOpus: (ogg) => {
          const fileId = new TextDecoder().decode(ogg);
          return fileId === "unset"
            ? Effect.fail(new VoiceNoteTranscriber.VoiceInputUnavailableError())
            : Effect.succeed(` heard ${fileId} `);
        },
      }),
    ),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, telegram.client)),
    Layer.provide(
      Layer.mock(AutonomyPolicy.AutonomyPolicy)({
        opened: Stream.empty,
        snapshot: Effect.succeed({ entries: [] }),
        quietHoursActive: Effect.succeed(false),
      }),
    ),
  );
  return { telegram, events, sends, dispatched, layer };
});

const startBridge = Effect.gen(function* () {
  const bridge = yield* TelegramBridge.TelegramBridge;
  yield* bridge.start();
});

const sentTexts = (calls: ReadonlyArray<TelegramCall>) =>
  calls.filter((call) => call.method === "sendMessage").map((call) => call.body);

it.effect("shows the audit only to linked Telegram users", () =>
  Effect.gen(function* () {
    const { telegram, layer } = yield* makeHarness({});
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [text(1, STRANGER, "/audit"), text(2, OWNER, "/audit")]);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      assert.deepEqual(sentTexts(telegram.calls), [
        { chat_id: "7", text: "No agent actions or approvals recorded yet." },
      ]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("links a stranger with the link code", () =>
  Effect.gen(function* () {
    const { telegram, sends, layer } = yield* makeHarness({ telegram: { linkCode: "abc123" } });
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [
        text(1, STRANGER, "hello"),
        text(2, STRANGER, "/link abc123"),
      ]);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      assert.deepEqual(sentTexts(telegram.calls), [{ chat_id: "9", text: "Linked." }]);
      assert.deepEqual(sends, []);
      const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
      assert.deepEqual(settings.telegram.allowedUserIds, ["7", "9"]);
      assert.equal(settings.telegram.linkCode, "");
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("a wrong link code cancels the pending code, so guessing can't link", () =>
  Effect.gen(function* () {
    const { telegram, layer } = yield* makeHarness({ telegram: { linkCode: "abc123" } });
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [
        text(1, STRANGER, "/link nope"),
        text(2, STRANGER, "/link abc123"),
      ]);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 2);
      assert.deepEqual(sentTexts(telegram.calls), [
        { chat_id: "9", text: LINK_REJECTED },
        { chat_id: "9", text: LINK_REJECTED },
      ]);
      const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
      assert.deepEqual(settings.telegram.allowedUserIds, ["7"]);
      assert.equal(settings.telegram.linkCode, "");
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("forwards text to the thread once, with ids that make a redelivery a no-op", () =>
  Effect.gen(function* () {
    const { telegram, sends, layer } = yield* makeHarness({});
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [text(100, OWNER, "ship it")]);
      yield* Queue.offer(telegram.updates, [
        text(100, OWNER, "ship it"),
        text(101, OWNER, "/help"),
      ]);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      assert.equal(sends.length, 1);
      assert.deepInclude(sends[0], {
        projectId: PROJECT,
        threadId: THREAD,
        commandId: CommandId.make("telegram:42:100"),
        messageId: MessageId.make("telegram:42:100"),
        text: "ship it",
        mode: "queue",
        createdBy: "user",
        creationSource: "telegram",
      });
      assert.isUndefined(sends[0]?.modelSelection);
      assert.equal(telegram.count("sendChatAction")(telegram.calls), 1);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("transcribes a voice note, shows what it heard, and forwards it like text", () =>
  Effect.gen(function* () {
    const { telegram, sends, layer } = yield* makeHarness({});
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [voice(200, "unset"), voice(201, "note-1")]);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 2);
      assert.deepEqual(sentTexts(telegram.calls), [
        { chat_id: "7", text: VOICE_UNAVAILABLE },
        { chat_id: "7", text: "🎙 heard note-1" },
      ]);
      yield* telegram.waitFor((calls) => telegram.count("sendChatAction")(calls) === 3);
      assert.equal(sends.length, 1);
      assert.deepInclude(sends[0], {
        commandId: CommandId.make("telegram:42:201"),
        messageId: MessageId.make("telegram:42:201"),
        text: "heard note-1",
        creationSource: "telegram",
      });
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("notifies every linked account, and refuses while Telegram is off", () =>
  Effect.gen(function* () {
    const linked = yield* makeHarness({ telegram: { allowedUserIds: ["7", "8"] } });
    yield* Effect.gen(function* () {
      yield* startBridge;
      // The bot polls once it is connected, which is when it can send.
      yield* linked.telegram.waitFor((calls) => linked.telegram.count("getUpdates")(calls) === 1);
      const bridge = yield* TelegramBridge.TelegramBridge;
      yield* bridge.notify("The build finished.");
      assert.deepEqual(sentTexts(linked.telegram.calls), [
        { chat_id: "7", text: "The build finished." },
        { chat_id: "8", text: "The build finished." },
      ]);
    }).pipe(Effect.provide(linked.layer), Effect.scoped);

    const off = yield* makeHarness({ telegram: { enabled: false } });
    const error = yield* Effect.gen(function* () {
      yield* startBridge;
      const bridge = yield* TelegramBridge.TelegramBridge;
      return yield* Effect.flip(bridge.notify("The build finished."));
    }).pipe(Effect.provide(off.layer), Effect.scoped);
    assert.equal(error.reason, "off");
    assert.deepEqual(sentTexts(off.telegram.calls), []);
  }),
);

const runUpdated = (runId: string, userMessageId: string, threadId = THREAD) =>
  ({
    type: "run.updated",
    threadId,
    payload: { id: runId, status: "completed", userMessageId },
  }) as unknown as OrchestrationV2DomainEvent;

it.effect("sends a Telegram run's final answer, and nothing for a run started in the app", () =>
  Effect.gen(function* () {
    const assistant = (ordinal: number, phase: string, body: string) => ({
      type: "assistant_message",
      ordinal,
      phase,
      text: body,
      streaming: false,
    });
    const { telegram, events, layer } = yield* makeHarness({
      records: (filter) =>
        (filter as { turnItemRunIds: ReadonlyArray<string> }).turnItemRunIds[0] === "run-app"
          ? { turnItems: [assistant(1, "final_answer", "Answered in the app.")] }
          : {
              turnItems: [
                assistant(2, "final_answer", "All fixed."),
                assistant(1, "commentary", "Looking"),
              ],
            },
    });
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(events, runUpdated("run-app", "message-app"));
      yield* Queue.offer(events, runUpdated("run-telegram", "telegram:42:100"));
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      assert.deepEqual(sentTexts(telegram.calls), [{ chat_id: "7", text: "All fixed." }]);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("mirrors every Lead turn in the Team thread, and nothing from other threads", () =>
  Effect.gen(function* () {
    const { telegram, events, layer } = yield* makeHarness({
      teamThreadId: THREAD,
      records: (filter) => ({
        turnItems: [
          {
            type: "assistant_message",
            ordinal: 1,
            phase: "final_answer",
            text:
              (filter as { turnItemRunIds: ReadonlyArray<string> }).turnItemRunIds[0] ===
              "run-other"
                ? "Another thread."
                : "Builder finished the fix.",
            streaming: false,
          },
        ],
      }),
    });
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(events, runUpdated("run-other", "message-other", ThreadId.make("other")));
      yield* Queue.offer(events, runUpdated("run-wake", "message:delegated-delivery:wake"));
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      assert.deepEqual(sentTexts(telegram.calls), [
        { chat_id: "7", text: "Builder finished the fix." },
      ]);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect(
  "answers /status with the team ledger in the Team thread, the thread's status elsewhere",
  () =>
    Effect.gen(function* () {
      for (const teamThreadId of [THREAD as string, ""]) {
        const { telegram, layer } = yield* makeHarness({ teamThreadId });
        yield* Effect.gen(function* () {
          yield* startBridge;
          yield* Queue.offer(telegram.updates, [text(300, OWNER, "/status")]);
          yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
          assert.deepEqual(sentTexts(telegram.calls), [
            {
              chat_id: "7",
              text:
                teamThreadId === ""
                  ? "Fix the bug\nStatus: idle"
                  : "Team\nNeeds you (1)\n- Deploy?",
            },
          ]);
        }).pipe(Effect.provide(layer), Effect.scoped);
      }
    }),
);

it.effect("offers an approval as buttons and answers with the tapped decision", () =>
  Effect.gen(function* () {
    const { telegram, events, dispatched, layer } = yield* makeHarness({
      records: () => ({
        thread: { title: "Fix the bug" },
        turnItems: [
          {
            type: "approval_request",
            requestId: "request-1",
            prompt: "Run the tests?",
            options: [
              { decision: "accept", label: "Allow" },
              { decision: "decline", label: "Deny" },
            ],
          },
        ],
      }),
    });
    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(events, {
        type: "runtime-request.updated",
        threadId: THREAD,
        payload: { id: "request-1", status: "pending", responseCapability: { type: "message" } },
      } as unknown as OrchestrationV2DomainEvent);
      yield* telegram.waitFor((calls) => telegram.count("sendMessage")(calls) === 1);
      const [prompt] = sentTexts(telegram.calls);
      assert.equal(prompt?.text, "Fix the bug needs approval.\n\nRun the tests?");
      const markup = prompt?.reply_markup as
        | {
            inline_keyboard: ReadonlyArray<ReadonlyArray<{ text: string; callback_data: string }>>;
          }
        | undefined;
      const keyboard = markup?.inline_keyboard ?? [];
      assert.deepEqual(
        keyboard.map(([button]) => button?.text),
        ["Allow", "Deny"],
      );
      const allow = keyboard[0]?.[0]?.callback_data ?? "";
      const tap = (id: string) => ({
        update_id: id === "tap-1" ? 1 : 2,
        callback_query: {
          id,
          from: { id: OWNER },
          data: allow,
          message: { message_id: 50, chat: { id: OWNER, type: "private" }, text: prompt?.text },
        },
      });

      yield* Queue.offer(telegram.updates, [tap("tap-1")]);
      yield* telegram.waitFor((calls) => telegram.count("editMessageText")(calls) === 1);
      assert.deepEqual(dispatched, [
        {
          type: "runtime-request.respond",
          commandId: "telegram:cb:tap-1",
          threadId: THREAD,
          requestId: "request-1",
          decision: "accept",
        } as never,
      ]);
      assert.deepInclude(telegram.calls.find((call) => call.method === "editMessageText")?.body, {
        message_id: 50,
        text: "Fix the bug needs approval.\n\nRun the tests?\n\n→ Allow",
      });

      // A second tap on an answered request is stale.
      yield* Queue.offer(telegram.updates, [tap("tap-2")]);
      yield* telegram.waitFor((calls) => telegram.count("answerCallbackQuery")(calls) === 2);
      assert.deepEqual(
        telegram.calls.filter((call) => call.method === "answerCallbackQuery").at(-1)?.body,
        {
          callback_query_id: "tap-2",
          text: REQUEST_EXPIRED,
        },
      );
      assert.equal(dispatched.length, 1);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.effect("keeps the bot token out of errors and logs", () =>
  Effect.gen(function* () {
    const logs: Array<string> = [];
    const logger = Logger.make(({ message }) =>
      logs.push(`${JSON.stringify(message)} ${String(message)}`),
    );
    const { telegram, layer } = yield* makeHarness({
      fails: (method) => method === "sendMessage",
    });

    const error = yield* TelegramApi.make(TOKEN).pipe(
      Effect.flatMap((api) => api.sendMessage({ chatId: "7", text: "hi" })),
      Effect.provideService(HttpClient.HttpClient, telegram.client),
      Effect.flip,
    );
    for (const rendered of [
      error.message,
      JSON.stringify(error),
      Cause.pretty(Cause.fail(error)),
    ]) {
      assert.notInclude(rendered, TOKEN);
    }

    yield* Effect.gen(function* () {
      yield* startBridge;
      yield* Queue.offer(telegram.updates, [text(1, OWNER, "/help")]);
      // The bridge polls again only after it handled, and logged, the failed reply.
      yield* telegram.waitFor((calls) => telegram.count("getUpdates")(calls) === 2);
    }).pipe(
      Effect.provide(layer),
      Effect.scoped,
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    );
    assert.isTrue(logs.some((line) => line.includes("Telegram update could not be handled")));
    for (const line of logs) assert.notInclude(line, TOKEN);
  }),
);
