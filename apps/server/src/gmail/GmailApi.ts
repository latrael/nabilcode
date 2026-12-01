import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const REQUEST_TIMEOUT = Duration.seconds(20);

interface GmailPartShape {
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  readonly body?: { readonly data?: string; readonly size?: number };
  readonly parts?: ReadonlyArray<GmailPartShape>;
}

const GmailPart: Schema.Codec<GmailPartShape> = Schema.Struct({
  mimeType: Schema.optionalKey(Schema.String),
  filename: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  ),
  body: Schema.optionalKey(
    Schema.Struct({
      data: Schema.optionalKey(Schema.String),
      size: Schema.optionalKey(Schema.Number),
    }),
  ),
  parts: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<GmailPartShape> => GmailPart)),
  ),
});
export type GmailPart = GmailPartShape;

export const GmailMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  snippet: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  internalDate: Schema.optionalKey(Schema.String),
  payload: Schema.optionalKey(GmailPart),
});
export type GmailMessage = typeof GmailMessage.Type;

const Tokens = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Number,
  refresh_token: Schema.optionalKey(Schema.String),
});
const TokenFailure = Schema.Struct({ error: Schema.String });
const Profile = Schema.Struct({ emailAddress: Schema.String });
const MessageList = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, threadId: Schema.String })),
  ),
});
const ThreadList = Schema.Struct({
  threads: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, snippet: Schema.optionalKey(Schema.String) })),
  ),
});
const Thread = Schema.Struct({
  id: Schema.String,
  messages: Schema.optionalKey(Schema.Array(GmailMessage)),
});
const Labels = Schema.Struct({
  labels: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  ),
});
const Draft = Schema.Struct({ id: Schema.String, message: GmailMessage });
const Sent = Schema.Struct({ id: Schema.String, threadId: Schema.String });

/**
 * Carries the operation and HTTP status only: never a token, a code, the request, or a body,
 * which Google sometimes echoes credentials into.
 */
export class GmailApiError extends Schema.TaggedError<GmailApiError>()("GmailApiError", {
  operation: Schema.String,
  status: Schema.optional(Schema.Number),
  /** Google refused the refresh token or code: it was revoked, expired, or is for another client. */
  rejected: Schema.optional(Schema.Boolean),
}) {
  override get message(): string {
    if (this.rejected === true) return `Google refused the saved Gmail access (${this.operation}).`;
    return this.status === undefined
      ? `Gmail ${this.operation} could not be reached.`
      : `Gmail ${this.operation} failed with HTTP ${this.status}.`;
  }
}

export interface OAuthClient {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface MessageRef {
  readonly id: string;
  readonly threadId: string;
}

export class GmailApi extends Context.Service<
  GmailApi,
  {
    readonly exchangeCode: (
      client: OAuthClient,
      input: { readonly code: string; readonly verifier: string; readonly redirectUri: string },
    ) => Effect.Effect<
      { readonly accessToken: string; readonly expiresIn: number; readonly refreshToken?: string },
      GmailApiError
    >;
    readonly refresh: (
      client: OAuthClient,
      refreshToken: string,
    ) => Effect.Effect<{ readonly accessToken: string; readonly expiresIn: number }, GmailApiError>;
    readonly revoke: (token: string) => Effect.Effect<void, GmailApiError>;
    readonly profile: (
      accessToken: string,
    ) => Effect.Effect<{ readonly emailAddress: string }, GmailApiError>;
    readonly listMessages: (
      accessToken: string,
      input: { readonly query: string; readonly max: number },
    ) => Effect.Effect<ReadonlyArray<MessageRef>, GmailApiError>;
    readonly getMessage: (
      accessToken: string,
      id: string,
    ) => Effect.Effect<GmailMessage, GmailApiError>;
    readonly listThreads: (
      accessToken: string,
      input: { readonly query: string; readonly max: number },
    ) => Effect.Effect<ReadonlyArray<MessageRef>, GmailApiError>;
    readonly getThread: (
      accessToken: string,
      id: string,
      format: "full" | "metadata",
    ) => Effect.Effect<ReadonlyArray<GmailMessage>, GmailApiError>;
    readonly modifyThread: (
      accessToken: string,
      id: string,
      labels: { readonly add: ReadonlyArray<string>; readonly remove: ReadonlyArray<string> },
    ) => Effect.Effect<void, GmailApiError>;
    readonly listLabels: (
      accessToken: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly id: string; readonly name: string }>,
      GmailApiError
    >;
    readonly createDraft: (
      accessToken: string,
      input: { readonly raw: string; readonly threadId?: string },
    ) => Effect.Effect<{ readonly id: string; readonly messageId: string }, GmailApiError>;
    readonly getDraft: (
      accessToken: string,
      id: string,
    ) => Effect.Effect<{ readonly id: string; readonly message: GmailMessage }, GmailApiError>;
    readonly sendDraft: (
      accessToken: string,
      id: string,
    ) => Effect.Effect<MessageRef, GmailApiError>;
  }
>()("t3/gmail/GmailApi") {}

const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Bcc",
  "Subject",
  "Date",
  "Delivered-To",
  "Message-ID",
];

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;

  const send = Effect.fnUntraced(function* <S extends Schema.Top>(
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
  ) {
    const response = yield* http.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      // Search text and message ids are private; keep them out of spans and propagated headers.
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(() => new GmailApiError({ operation })),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(new GmailApiError({ operation })),
      }),
    );
    if (response.status < 200 || response.status >= 300) {
      const refused =
        request.url === TOKEN_URL &&
        response.status === 400 &&
        (yield* HttpClientResponse.schemaBodyJson(TokenFailure)(response).pipe(
          Effect.map((body) => body.error === "invalid_grant"),
          Effect.orElseSucceed(() => false),
        ));
      return yield* new GmailApiError({
        operation,
        status: response.status,
        ...(refused || response.status === 401 ? { rejected: true } : {}),
      });
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(() => new GmailApiError({ operation, status: response.status })),
    ) as Effect.Effect<S["Type"], GmailApiError, S["DecodingServices"]>;
  });

  const get = (
    accessToken: string,
    path: string,
    params: ReadonlyArray<readonly [string, string]> = [],
  ) =>
    HttpClientRequest.get(`${API}${path}`).pipe(
      HttpClientRequest.appendUrlParams(params),
      HttpClientRequest.bearerToken(accessToken),
    );
  const post = (accessToken: string, path: string, body: object) =>
    HttpClientRequest.post(`${API}${path}`).pipe(
      HttpClientRequest.bearerToken(accessToken),
      HttpClientRequest.bodyJsonUnsafe(body),
    );
  const token = (body: Record<string, string>) =>
    HttpClientRequest.post(TOKEN_URL).pipe(HttpClientRequest.bodyUrlParams(body));
  const metadata = METADATA_HEADERS.map((name) => ["metadataHeaders", name] as const);
  const path = (prefix: string, id: string, suffix = "") =>
    `${prefix}/${encodeURIComponent(id)}${suffix}`;

  return GmailApi.of({
    exchangeCode: Effect.fn("GmailApi.exchangeCode")(function* (client, input) {
      const tokens = yield* send(
        "sign-in",
        token({
          client_id: client.clientId,
          client_secret: client.clientSecret,
          code: input.code,
          code_verifier: input.verifier,
          grant_type: "authorization_code",
          redirect_uri: input.redirectUri,
        }),
        Tokens,
      );
      return {
        accessToken: tokens.access_token,
        expiresIn: tokens.expires_in,
        ...(tokens.refresh_token === undefined ? {} : { refreshToken: tokens.refresh_token }),
      };
    }),
    refresh: Effect.fn("GmailApi.refresh")(function* (client, refreshToken) {
      const tokens = yield* send(
        "token refresh",
        token({
          client_id: client.clientId,
          client_secret: client.clientSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }),
        Tokens,
      );
      return { accessToken: tokens.access_token, expiresIn: tokens.expires_in };
    }),
    revoke: Effect.fn("GmailApi.revoke")(function* (revoked) {
      yield* send(
        "revoke",
        HttpClientRequest.post(REVOKE_URL).pipe(
          HttpClientRequest.bodyUrlParams({ token: revoked }),
        ),
        Schema.Unknown,
      );
    }),
    profile: Effect.fn("GmailApi.profile")(function* (accessToken) {
      return yield* send("profile", get(accessToken, "/profile"), Profile);
    }),
    listMessages: Effect.fn("GmailApi.listMessages")(function* (accessToken, input) {
      const list = yield* send(
        "search",
        get(accessToken, "/messages", [
          ["q", input.query],
          ["maxResults", String(input.max)],
        ]),
        MessageList,
      );
      return list.messages ?? [];
    }),
    getMessage: Effect.fn("GmailApi.getMessage")(function* (accessToken, id) {
      return yield* send(
        "read message",
        get(accessToken, path("/messages", id), [["format", "metadata"], ...metadata]),
        GmailMessage,
      );
    }),
    listThreads: Effect.fn("GmailApi.listThreads")(function* (accessToken, input) {
      const list = yield* send(
        "search",
        get(accessToken, "/threads", [
          ["q", input.query],
          ["maxResults", String(input.max)],
        ]),
        ThreadList,
      );
      return (list.threads ?? []).map((thread) => ({ id: thread.id, threadId: thread.id }));
    }),
    getThread: Effect.fn("GmailApi.getThread")(function* (accessToken, id, format) {
      const thread = yield* send(
        "read thread",
        get(accessToken, path("/threads", id), [
          ["format", format],
          ...(format === "metadata" ? metadata : []),
        ]),
        Thread,
      );
      return thread.messages ?? [];
    }),
    modifyThread: Effect.fn("GmailApi.modifyThread")(function* (accessToken, id, labels) {
      yield* send(
        "label",
        post(accessToken, path("/threads", id, "/modify"), {
          addLabelIds: labels.add,
          removeLabelIds: labels.remove,
        }),
        Schema.Unknown,
      );
    }),
    listLabels: Effect.fn("GmailApi.listLabels")(function* (accessToken) {
      const list = yield* send("list labels", get(accessToken, "/labels"), Labels);
      return list.labels ?? [];
    }),
    createDraft: Effect.fn("GmailApi.createDraft")(function* (accessToken, input) {
      const draft = yield* send(
        "create draft",
        post(accessToken, "/drafts", {
          message: {
            raw: input.raw,
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
          },
        }),
        Draft,
      );
      return { id: draft.id, messageId: draft.message.id };
    }),
    getDraft: Effect.fn("GmailApi.getDraft")(function* (accessToken, id) {
      return yield* send(
        "read draft",
        get(accessToken, path("/drafts", id), [["format", "metadata"]]),
        Draft,
      );
    }),
    sendDraft: Effect.fn("GmailApi.sendDraft")(function* (accessToken, id) {
      return yield* send("send", post(accessToken, "/drafts/send", { id }), Sent);
    }),
  });
});

export const layer = Layer.effect(GmailApi, make);
