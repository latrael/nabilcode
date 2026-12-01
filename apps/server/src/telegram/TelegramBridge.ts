import {
  type AutonomyAuditEntry,
  CommandId,
  MessageId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ServerSettings as ServerSettingsValue,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";

import * as AutonomyPolicy from "../autonomy/AutonomyPolicy.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamLedger from "../team/TeamLedger.ts";
import * as VoiceNoteTranscriber from "../speech/VoiceNoteTranscriber.ts";
import * as TelegramApi from "./TelegramApi.ts";
import {
  approvalPrompt,
  auditText,
  isTelegramReplyStatus,
  LINK_REJECTED,
  REQUEST_EXPIRED,
  replyText,
  requestPrompt,
  splitReply,
  translateUpdate,
  VOICE_SILENT,
  VOICE_UNAVAILABLE,
  VOICE_UNREADABLE,
} from "./telegramUpdates.ts";

const PICKER_SIZE = 8;
const BUTTON_TEXT_LIMIT = 60;
/** Bounds the in-memory button and dedupe maps; older buttons answer as expired. */
const REMEMBERED = 500;

const backoff = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

type CallbackEntry =
  | { readonly kind: "thread"; readonly threadId: ThreadId; readonly title: string }
  | {
      readonly kind: "respond";
      readonly threadId: ThreadId;
      readonly requestId: RuntimeRequestId;
      readonly label: string;
      readonly decision?: ProviderApprovalDecision;
      readonly answers?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "approval";
      readonly approvalId: string;
      readonly decision: "allow" | "deny";
      readonly label: string;
    };

const threadTitle = (title: string) => title.trim() || "Untitled thread";
const truncate = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

/** Adds `key`, forgetting the oldest past the bound; false when it was already there. */
function remember(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > REMEMBERED) seen.delete(seen.values().next().value as string);
  return true;
}

const NOTIFY_FAILURES = {
  off: "Telegram is off. The owner can turn it on in Settings → Telegram.",
  "not-linked": "No Telegram account is linked. The owner can link one in Settings → Telegram.",
  unavailable: "Telegram can't be reached right now.",
  "quiet-hours": "Quiet hours are active. Put this update in your reply instead.",
} as const;

export class TelegramNotifyError extends Schema.TaggedError<TelegramNotifyError>()(
  "TelegramNotifyError",
  { reason: Schema.Literals(["off", "not-linked", "unavailable", "quiet-hours"]) },
) {
  override get message(): string {
    return NOTIFY_FAILURES[this.reason];
  }
}

export class TelegramBridge extends Context.Service<
  TelegramBridge,
  {
    /** Follows the Telegram settings: polls the bot while it is enabled with a token. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Sends plain text to every linked account, split at Telegram's message limit. */
    readonly notify: (text: string) => Effect.Effect<void, TelegramNotifyError>;
  }
>()("t3/telegram/TelegramBridge") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const teamLedger = yield* TeamLedger.TeamLedger;
  const transcriber = yield* VoiceNoteTranscriber.VoiceNoteTranscriber;
  const autonomy = yield* AutonomyPolicy.AutonomyPolicy;
  const http = yield* HttpClient.HttpClient;

  const readTelegram = settings.getSettings.pipe(Effect.map((value) => value.telegram));
  /** The bot `serve` is polling, once it answered; notifications go out through it. */
  let active: TelegramApi.TelegramApi | undefined;

  // Lives as long as the bot is on; a span here would put every update into one endless trace.
  const serve = Effect.fnUntraced(function* (token: string) {
    const api = yield* TelegramApi.make(token).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    const bot = yield* api.getMe.pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Telegram bot could not be reached", { error: error.message }),
      ),
      Effect.retry(backoff),
    );
    const nonce = (yield* Random.nextIntBetween(0, 36 ** 4)).toString(36);
    const callbacks = new Map<string, CallbackEntry>();
    const replied = new Set<string>();
    const prompted = new Set<string>();
    let callbackCount = 0;
    let nextOffset = 0;

    const register = (entry: CallbackEntry) => {
      const key = `${nonce}.${(callbackCount++).toString(36)}`;
      callbacks.set(key, entry);
      if (callbacks.size > REMEMBERED) callbacks.delete(callbacks.keys().next().value as string);
      return key;
    };

    // These two run inside their caller's span.
    const sendToAllowed = Effect.fnUntraced(function* (
      text: string,
      buttons?: ReadonlyArray<ReadonlyArray<TelegramApi.TelegramButton>>,
    ) {
      const { allowedUserIds } = yield* readTelegram;
      yield* Effect.forEach(
        allowedUserIds,
        (chatId) =>
          api.sendMessage({ chatId, text, ...(buttons === undefined ? {} : { buttons }) }),
        { discard: true },
      );
    });

    const mappedThread = Effect.fnUntraced(function* (threadId: string) {
      if (threadId === "") return undefined;
      const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
      return shell === null || shell.archivedAt !== null || shell.deletedAt !== null
        ? undefined
        : shell;
    });

    const sendPicker = Effect.fn("TelegramBridge.sendPicker")(function* (
      chatId: string,
      text: string,
    ) {
      const listed = (yield* threads.listProjectThreads({ includeSubagents: false })).slice(
        0,
        PICKER_SIZE,
      );
      if (listed.length === 0) {
        return yield* api.sendMessage({ chatId, text: "No threads yet. Start one in nabilcode." });
      }
      const shells = yield* projects.listShells({
        projectIds: [...new Set(listed.map((thread) => thread.projectId))],
      });
      const projectTitles = new Map(shells.map((project) => [project.id, project.title]));
      const buttons = listed.map((thread) => {
        const title = threadTitle(thread.title);
        const project = projectTitles.get(thread.projectId);
        return [
          {
            text: truncate(project ? `${title} · ${project}` : title, BUTTON_TEXT_LIMIT),
            data: register({ kind: "thread", threadId: thread.id, title }),
          },
        ];
      });
      yield* api.sendMessage({ chatId, text, buttons });
    });

    const sendStatus = Effect.fn("TelegramBridge.sendStatus")(function* (
      chatId: string,
      threadId: string,
    ) {
      const shell = yield* mappedThread(threadId);
      if (shell === undefined) return yield* sendPicker(chatId, "No thread picked yet. Pick one:");
      const { team } = yield* settings.getSettings;
      if (team.threadId === threadId) {
        const snapshot = yield* teamLedger.ledger.pipe(Effect.option);
        if (snapshot._tag === "Some") {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          return yield* api.sendMessage({
            chatId,
            text: TeamLedger.formatLedgerStatus(snapshot.value, now),
          });
        }
      }
      const status =
        shell.pendingRuntimeRequest !== null
          ? "waiting for your answer"
          : (shell.activityRunStatus ?? shell.status);
      yield* api.sendMessage({ chatId, text: `${threadTitle(shell.title)}\nStatus: ${status}` });
    });

    const forward = Effect.fn("TelegramBridge.forward")(function* (
      chatId: string,
      updateId: number,
      text: string,
      threadId: string,
    ) {
      const shell = yield* mappedThread(threadId);
      if (shell === undefined) {
        return yield* sendPicker(chatId, "Pick a thread for your messages first:");
      }
      // Deterministic, so an update Telegram delivers again after a restart sends nothing new.
      const id = `telegram:${bot.id}:${updateId}`;
      yield* threads
        .sendToThread({
          projectId: shell.projectId,
          threadId: shell.id,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          text,
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "telegram",
        })
        .pipe(
          Effect.tapError(() =>
            api.sendMessage({ chatId, text: `Couldn't send that to ${threadTitle(shell.title)}.` }),
          ),
        );
      yield* api.sendChatAction(chatId);
    });

    const forwardVoice = Effect.fn("TelegramBridge.forwardVoice")(function* (
      chatId: string,
      updateId: number,
      fileId: string,
      threadId: string,
    ) {
      yield* api.sendChatAction(chatId);
      const heard = yield* api.downloadFile(fileId).pipe(
        Effect.flatMap(transcriber.transcribeOggOpus),
        Effect.map((text) => ({ text: text.trim() })),
        Effect.catch((error) =>
          error._tag === "VoiceInputUnavailableError"
            ? Effect.succeed({ failure: VOICE_UNAVAILABLE })
            : Effect.logWarning("Telegram voice note could not be transcribed", {
                error: error._tag,
              }).pipe(Effect.as({ failure: VOICE_UNREADABLE })),
        ),
      );
      if ("failure" in heard) return yield* api.sendMessage({ chatId, text: heard.failure });
      if (heard.text === "") return yield* api.sendMessage({ chatId, text: VOICE_SILENT });
      for (const part of splitReply(`🎙 ${heard.text}`)) {
        yield* api.sendMessage({ chatId, text: part });
      }
      yield* forward(chatId, updateId, heard.text, threadId);
    });

    const onCallback = Effect.fn("TelegramBridge.onCallback")(function* (input: {
      readonly callbackQueryId: string;
      readonly key: string;
      readonly chatId: string;
      readonly messageId: number | undefined;
      readonly messageText: string;
    }) {
      const entry = callbacks.get(input.key);
      if (entry === undefined) {
        return yield* api.answerCallbackQuery({
          callbackQueryId: input.callbackQueryId,
          text: REQUEST_EXPIRED,
        });
      }
      const edit = (text: string) =>
        input.messageId === undefined
          ? Effect.void
          : api.editMessageText({ chatId: input.chatId, messageId: input.messageId, text });
      if (entry.kind === "thread") {
        yield* settings.updateSettings({ telegram: { threadId: entry.threadId } });
        yield* api.answerCallbackQuery({ callbackQueryId: input.callbackQueryId });
        return yield* edit(`Now talking to ${entry.title}.`);
      }
      if (entry.kind === "approval") {
        const answered = yield* autonomy
          .respond({ id: entry.approvalId, decision: entry.decision, via: "telegram" })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Telegram could not answer an approval", { cause }).pipe(
                Effect.as(false),
              ),
            ),
          );
        for (const [key, other] of callbacks) {
          if (other.kind === "approval" && other.approvalId === entry.approvalId) {
            callbacks.delete(key);
          }
        }
        yield* api.answerCallbackQuery({
          callbackQueryId: input.callbackQueryId,
          ...(answered ? {} : { text: REQUEST_EXPIRED }),
        });
        return answered ? yield* edit(`${input.messageText}\n\n→ ${entry.label}`) : undefined;
      }
      const responded = yield* threads
        .dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`telegram:cb:${input.callbackQueryId}`),
          threadId: entry.threadId,
          requestId: entry.requestId,
          ...(entry.decision === undefined ? {} : { decision: entry.decision }),
          ...(entry.answers === undefined ? {} : { answers: entry.answers }),
        })
        .pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("Telegram could not answer a request", {
              requestId: entry.requestId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
      if (!responded) {
        return yield* api.answerCallbackQuery({
          callbackQueryId: input.callbackQueryId,
          text: REQUEST_EXPIRED,
        });
      }
      for (const [key, other] of callbacks) {
        if (other.kind === "respond" && other.requestId === entry.requestId) callbacks.delete(key);
      }
      yield* api.answerCallbackQuery({ callbackQueryId: input.callbackQueryId });
      yield* edit(`${input.messageText}\n\n→ ${entry.label}`);
    });

    const handleUpdate = Effect.fn("TelegramBridge.handleUpdate")(
      function* (updateId: number, update: TelegramApi.TelegramUpdate) {
        const current = yield* readTelegram;
        const action = translateUpdate(update, current);
        switch (action.type) {
          case "ignore":
            return;
          case "reply":
            return yield* api.sendMessage({ chatId: action.chatId, text: action.text });
          case "link":
            yield* settings.updateSettings({
              telegram: {
                allowedUserIds: [...new Set([...current.allowedUserIds, action.userId])],
                linkCode: "",
              },
            });
            return yield* api.sendMessage({ chatId: action.chatId, text: "Linked." });
          case "link-rejected":
            yield* settings.updateSettings({ telegram: { linkCode: "" } });
            return yield* api.sendMessage({ chatId: action.chatId, text: LINK_REJECTED });
          case "threads":
            return yield* sendPicker(action.chatId, "Pick a thread:");
          case "status":
            return yield* sendStatus(action.chatId, current.threadId);
          case "audit": {
            const text = yield* autonomy.snapshot.pipe(
              Effect.map((snapshot) => auditText(snapshot.entries)),
              Effect.orElseSucceed(() => "The autonomy audit is temporarily unavailable."),
            );
            return yield* api.sendMessage({ chatId: action.chatId, text });
          }
          case "send":
            return yield* forward(action.chatId, updateId, action.text, current.threadId);
          case "voice":
            return yield* forwardVoice(action.chatId, updateId, action.fileId, current.threadId);
          case "callback":
            return yield* onCallback(action);
          case "callback-denied":
            return yield* api.answerCallbackQuery({ callbackQueryId: action.callbackQueryId });
        }
      },
      (effect) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Telegram update could not be handled", { cause }),
          ),
        ),
    );

    const poll = Effect.gen(function* () {
      const updates = yield* api.getUpdates(nextOffset).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Telegram polling failed", { error: error.message }),
        ),
        Effect.retry(backoff),
      );
      for (const { updateId, update } of updates) {
        // Telegram confirms an update by the next poll's offset, so anything older is a replay.
        if (updateId < nextOffset) continue;
        nextOffset = updateId + 1;
        if (update !== undefined) yield* handleUpdate(updateId, update);
      }
    });

    const deliverReply = Effect.fn("TelegramBridge.deliverReply")(function* (
      threadId: ThreadId,
      run: OrchestrationV2Run,
    ) {
      const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: [run.id],
        turnItemTypes: ["assistant_message", "error"],
      });
      for (const part of splitReply(replyText(turnItems, run.status))) {
        yield* sendToAllowed(part);
      }
    });

    const promptRequest = Effect.fn("TelegramBridge.promptRequest")(function* (
      threadId: ThreadId,
      request: OrchestrationV2RuntimeRequest,
    ) {
      const { thread, turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
        turnItemRequestIds: [request.id],
        turnItemTypes: ["approval_request", "user_input_request"],
      });
      const item = turnItems.find(
        (candidate) =>
          (candidate.type === "approval_request" || candidate.type === "user_input_request") &&
          candidate.requestId === request.id,
      );
      const prompt = requestPrompt(threadTitle(thread.title), item);
      yield* sendToAllowed(
        prompt.text,
        prompt.choices.length === 0
          ? undefined
          : prompt.choices.map((choice) => [
              {
                text: truncate(choice.label, BUTTON_TEXT_LIMIT),
                data: register({
                  kind: "respond",
                  threadId,
                  requestId: request.id,
                  label: choice.label,
                  ...(choice.decision === undefined ? {} : { decision: choice.decision }),
                  ...(choice.answers === undefined ? {} : { answers: choice.answers }),
                }),
              },
            ]),
      );
    });

    const promptApproval = Effect.fn("TelegramBridge.promptApproval")(function* (
      entry: AutonomyAuditEntry,
    ) {
      const shell = entry.threadId === null ? undefined : yield* mappedThread(entry.threadId);
      const choices = [
        { label: "Allow", decision: "allow" as const },
        { label: "Deny", decision: "deny" as const },
      ];
      yield* sendToAllowed(approvalPrompt(entry, shell && threadTitle(shell.title)), [
        choices.map((choice) => ({
          text: choice.label,
          data: register({
            kind: "approval",
            approvalId: entry.id,
            decision: choice.decision,
            label: choice.label === "Allow" ? "Allowed" : "Denied",
          }),
        })),
      ]);
    });

    const inTeam = Effect.fnUntraced(function* (threadId: ThreadId) {
      const { team } = yield* settings.getSettings;
      if (team.threadId === "") return false;
      if (threadId === team.threadId) return true;
      const shell = yield* threads.getThreadShell(threadId);
      return shell?.lineage.rootThreadId === team.threadId;
    });

    // Runs for every domain event; most return before any work is needed.
    const onEvent = Effect.fnUntraced(
      function* (event: OrchestrationV2DomainEvent) {
        if (event.type === "run.updated") {
          const run = event.payload;
          if (!isTelegramReplyStatus(run.status)) return;
          // In the Team thread every Lead turn answers, including wakes from finished members.
          if (!run.userMessageId.startsWith("telegram:")) {
            const current = yield* settings.getSettings;
            if (
              current.team.threadId === "" ||
              event.threadId !== current.team.threadId ||
              event.threadId !== current.telegram.threadId
            ) {
              return;
            }
            // A turn the owner did not start is a proactive message; quiet hours hold it back.
            if (yield* autonomy.quietHoursActive) return;
          }
          if (!remember(replied, run.id)) return;
          return yield* deliverReply(event.threadId, run);
        }
        if (event.type !== "runtime-request.updated") return;
        const request = event.payload;
        if (request.status !== "pending" || request.responseCapability.type === "not_resumable") {
          return;
        }
        if (event.threadId !== (yield* readTelegram).threadId && !(yield* inTeam(event.threadId))) {
          return;
        }
        if (!remember(prompted, request.id)) return;
        yield* promptRequest(event.threadId, request);
      },
      (effect) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Telegram could not relay a thread event", { cause }),
          ),
        ),
    );

    active = api;
    yield* Effect.all(
      [
        Effect.forever(poll),
        Stream.runForEach(engine.streamDomainEvents, onEvent).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Telegram thread event stream failed", { cause }),
          ),
        ),
        Stream.runForEach(autonomy.opened, (entry) =>
          promptApproval(entry).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Telegram could not send an approval", { cause }),
            ),
          ),
        ),
      ],
      { concurrency: "unbounded", discard: true },
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (active === api) active = undefined;
        }),
      ),
    );
  });

  // Untraced like `serve`, which it runs.
  const connect = Effect.fnUntraced(function* (token: SettingsSecretValue) {
    const secret = yield* requireSettingsSecret(resolver, token).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Telegram bot token could not be read", { error: error.message }),
      ),
      Effect.option,
    );
    if (Option.isSome(secret) && secret.value !== "") yield* serve(secret.value);
  });

  const telegramKey = (value: ServerSettingsValue) =>
    JSON.stringify([value.telegram.enabled, value.telegram.botToken]);

  const start: TelegramBridge["Service"]["start"] = () =>
    forkParked(
      // Subscribing before the snapshot keeps a change made between them.
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* settings.subscribeChanges;
          const current = yield* settings.getSettings;
          return Stream.concat(Stream.make(current), changes);
        }),
      ).pipe(
        Stream.changesWith((left, right) => telegramKey(left) === telegramKey(right)),
        Stream.switchMap((value) =>
          value.telegram.enabled
            ? Stream.fromEffect(connect(value.telegram.botToken))
            : Stream.empty,
        ),
        Stream.runDrain,
        Effect.catchCause((cause) => Effect.logWarning("Telegram bridge stopped", { cause })),
      ),
    );

  const notify: TelegramBridge["Service"]["notify"] = Effect.fn("TelegramBridge.notify")(
    function* (text) {
      const unavailable = () => new TelegramNotifyError({ reason: "unavailable" });
      const telegram = yield* readTelegram.pipe(Effect.mapError(unavailable));
      if (!telegram.enabled) return yield* new TelegramNotifyError({ reason: "off" });
      if (yield* autonomy.quietHoursActive) {
        return yield* new TelegramNotifyError({ reason: "quiet-hours" });
      }
      const api = active;
      if (api === undefined) return yield* unavailable();
      if (telegram.allowedUserIds.length === 0) {
        return yield* new TelegramNotifyError({ reason: "not-linked" });
      }
      for (const part of splitReply(text)) {
        yield* Effect.forEach(
          telegram.allowedUserIds,
          (chatId) => api.sendMessage({ chatId, text: part }),
          { discard: true },
        ).pipe(Effect.mapError(unavailable));
      }
    },
  );

  return TelegramBridge.of({ start, notify });
});

export const layer = Layer.effect(TelegramBridge, make);
