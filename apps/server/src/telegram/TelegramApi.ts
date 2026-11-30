import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const API_ORIGIN = "https://api.telegram.org";
const LONG_POLL_SECONDS = 25;
const REQUEST_TIMEOUT = Duration.seconds(15);
const POLL_TIMEOUT = Duration.seconds(LONG_POLL_SECONDS + 10);
const DOWNLOAD_TIMEOUT = Duration.seconds(60);
/** The most a bot may download from Telegram. */
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

const TelegramUser = Schema.Struct({ id: Schema.Number });

const TelegramMessage = Schema.Struct({
  message_id: Schema.Number,
  chat: Schema.Struct({ id: Schema.Number, type: Schema.String }),
  from: Schema.optionalKey(TelegramUser),
  text: Schema.optionalKey(Schema.String),
  voice: Schema.optionalKey(Schema.Struct({ file_id: Schema.String, duration: Schema.Number })),
  audio: Schema.optionalKey(Schema.Unknown),
});

export const TelegramUpdate = Schema.Struct({
  update_id: Schema.Number,
  message: Schema.optionalKey(TelegramMessage),
  callback_query: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      from: TelegramUser,
      message: Schema.optionalKey(TelegramMessage),
      data: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type TelegramUpdate = typeof TelegramUpdate.Type;

const Envelope = Schema.Struct({
  ok: Schema.Boolean,
  result: Schema.optionalKey(Schema.Unknown),
  error_code: Schema.optionalKey(Schema.Number),
});
const readEnvelope = HttpClientResponse.schemaBodyJson(Envelope);
const decodeBotIdentity = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.Number }));
const decodeUpdateIds = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ update_id: Schema.Number })),
);
const decodeUpdate = Schema.decodeUnknownOption(TelegramUpdate);
const decodeFile = Schema.decodeUnknownEffect(
  Schema.Struct({ file_path: Schema.optionalKey(Schema.String) }),
);

// Never carries the request or its URL: the bot token is part of the path.
export class TelegramApiError extends Schema.TaggedError<TelegramApiError>()("TelegramApiError", {
  method: Schema.String,
  status: Schema.optional(Schema.Number),
  errorCode: Schema.optional(Schema.Number),
}) {
  override get message(): string {
    return this.status === undefined
      ? `Telegram ${this.method} could not be reached.`
      : `Telegram ${this.method} failed with HTTP ${this.status}.`;
  }
}

export interface TelegramButton {
  readonly text: string;
  readonly data: string;
}

/** An update that failed to decode keeps its id, so polling still moves past it. */
export interface PolledUpdate {
  readonly updateId: number;
  readonly update: TelegramUpdate | undefined;
}

export interface TelegramApi {
  readonly getMe: Effect.Effect<{ readonly id: number }, TelegramApiError>;
  readonly getUpdates: (
    offset: number,
  ) => Effect.Effect<ReadonlyArray<PolledUpdate>, TelegramApiError>;
  readonly sendMessage: (input: {
    readonly chatId: string;
    readonly text: string;
    readonly buttons?: ReadonlyArray<ReadonlyArray<TelegramButton>>;
  }) => Effect.Effect<void, TelegramApiError>;
  readonly editMessageText: (input: {
    readonly chatId: string;
    readonly messageId: number;
    readonly text: string;
  }) => Effect.Effect<void, TelegramApiError>;
  readonly answerCallbackQuery: (input: {
    readonly callbackQueryId: string;
    readonly text?: string;
  }) => Effect.Effect<void, TelegramApiError>;
  readonly sendChatAction: (chatId: string) => Effect.Effect<void, TelegramApiError>;
  /** A file a message carries, such as a voice note, by its `file_id`. */
  readonly downloadFile: (fileId: string) => Effect.Effect<Uint8Array, TelegramApiError>;
}

export const make = Effect.fn("TelegramApi.make")(function* (token: string) {
  const http = yield* HttpClient.HttpClient;

  const execute = (request: HttpClientRequest.HttpClientRequest, method: string) =>
    http.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      // Spans and propagated headers would carry the URL, and the URL carries the token.
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(() => new TelegramApiError({ method })),
    );

  const call = Effect.fn("TelegramApi.call")(
    function* (method: string, body: object) {
      yield* Effect.annotateCurrentSpan("telegram.method", method);
      const response = yield* execute(
        HttpClientRequest.post(`${API_ORIGIN}/bot${token}/${method}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
        method,
      );
      const envelope = yield* readEnvelope(response).pipe(
        Effect.mapError(() => new TelegramApiError({ method, status: response.status })),
      );
      if (!envelope.ok) {
        return yield* new TelegramApiError({
          method,
          status: response.status,
          ...(envelope.error_code === undefined ? {} : { errorCode: envelope.error_code }),
        });
      }
      return envelope.result;
    },
    (effect, method) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: method === "getUpdates" ? POLL_TIMEOUT : REQUEST_TIMEOUT,
          orElse: () => Effect.fail(new TelegramApiError({ method })),
        }),
      ),
  );

  const download = Effect.fn("TelegramApi.downloadFile")(
    function* (fileId: string) {
      const file = yield* call("getFile", { file_id: fileId }).pipe(
        Effect.flatMap((result) =>
          decodeFile(result).pipe(
            Effect.mapError(() => new TelegramApiError({ method: "getFile", status: 200 })),
          ),
        ),
      );
      if (file.file_path === undefined) {
        return yield* new TelegramApiError({ method: "getFile", status: 200 });
      }
      const response = yield* execute(
        HttpClientRequest.get(`${API_ORIGIN}/file/bot${token}/${file.file_path}`),
        "downloadFile",
      );
      const failed = () =>
        new TelegramApiError({ method: "downloadFile", status: response.status });
      if (response.status !== 200) return yield* failed();
      const bytes = yield* response.arrayBuffer.pipe(Effect.mapError(failed));
      if (bytes.byteLength > MAX_DOWNLOAD_BYTES) return yield* failed();
      return new Uint8Array(bytes);
    },
    Effect.timeoutOrElse({
      duration: DOWNLOAD_TIMEOUT,
      orElse: () => Effect.fail(new TelegramApiError({ method: "downloadFile" })),
    }),
  );

  return {
    getMe: call("getMe", {}).pipe(
      Effect.flatMap((result) =>
        decodeBotIdentity(result).pipe(
          Effect.mapError(() => new TelegramApiError({ method: "getMe", status: 200 })),
        ),
      ),
    ),
    getUpdates: (offset) =>
      call("getUpdates", {
        offset,
        timeout: LONG_POLL_SECONDS,
        allowed_updates: ["message", "callback_query"],
      }).pipe(
        Effect.flatMap((result) =>
          decodeUpdateIds(result).pipe(
            Effect.mapError(() => new TelegramApiError({ method: "getUpdates", status: 200 })),
            Effect.map((ids) =>
              ids.map(({ update_id }, index) => {
                const update = decodeUpdate((result as ReadonlyArray<unknown>)[index]);
                return { updateId: update_id, update: Option.getOrUndefined(update) };
              }),
            ),
          ),
        ),
      ),
    sendMessage: ({ chatId, text, buttons }) =>
      call("sendMessage", {
        chat_id: chatId,
        text,
        ...(buttons === undefined
          ? {}
          : {
              reply_markup: {
                inline_keyboard: buttons.map((row) =>
                  row.map((button) => ({ text: button.text, callback_data: button.data })),
                ),
              },
            }),
      }).pipe(Effect.asVoid),
    editMessageText: ({ chatId, messageId, text }) =>
      call("editMessageText", { chat_id: chatId, message_id: messageId, text }).pipe(Effect.asVoid),
    answerCallbackQuery: ({ callbackQueryId, text }) =>
      call("answerCallbackQuery", {
        callback_query_id: callbackQueryId,
        ...(text === undefined ? {} : { text }),
      }).pipe(Effect.asVoid),
    sendChatAction: (chatId) =>
      call("sendChatAction", { chat_id: chatId, action: "typing" }).pipe(Effect.asVoid),
    downloadFile: download,
  } satisfies TelegramApi;
});
