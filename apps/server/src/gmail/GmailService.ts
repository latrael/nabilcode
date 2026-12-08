// @effect-diagnostics nodeBuiltinImport:off - OAuth loopback listener uses Node APIs.
import * as NodeHttp from "node:http";

import {
  type AutonomyAuditError,
  CommandId,
  GmailError,
  type GmailConnectResult,
  type GmailSettings,
  type GmailStatus,
  MessageId,
  type ServerSettings as ServerSettingsValue,
  plusAddress,
  type TeamMember,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as AutonomyPolicy from "../autonomy/AutonomyPolicy.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { codexAuthCallbackPage } from "../provider/CodexAuthCallbackPage.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamLedger from "../team/TeamLedger.ts";
import * as GmailApi from "./GmailApi.ts";
import {
  bodyText,
  externalNotice,
  header,
  inboxNotice,
  isOwnerAddress,
  parseAddresses,
  pollFloorSeconds,
  parseTaskTag,
  pollQuery,
  rawMessage,
  recipients,
} from "./gmailMessages.ts";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];
const CALLBACK_PATH = "/auth/callback";
const SIGN_IN_TIMEOUT = Duration.minutes(10);
const POLL_INTERVAL = Duration.minutes(5);
/** At most this many new messages reach the team per check; the rest wait for the next. */
const POLL_BATCH = 10;
const REMEMBERED = 1_000;

const NOT_CONNECTED = "Gmail is not connected. The owner can connect it in Settings → Gmail.";
export const NO_TEAM_THREAD =
  "No Team thread, so new mail has nowhere to go. Create one in Settings → Team.";

export type GmailCaller = Pick<
  AutonomyPolicy.GatedAction,
  "threadId" | "providerInstanceId" | "providerSessionId"
>;

export interface ThreadSummary {
  readonly threadId: string;
  readonly subject: string;
  readonly from: string;
  readonly date: string;
  readonly snippet: string;
  readonly labels: ReadonlyArray<string>;
  readonly messages: number;
}

export interface ThreadMessage {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly date: string;
  readonly subject: string;
  readonly labels: ReadonlyArray<string>;
  readonly text: string;
}

export type SendDraftError =
  | GmailError
  | AutonomyPolicy.AutonomyApprovalDenied
  | AutonomyPolicy.AutonomyCallerInactive
  | AutonomyAuditError;

export class GmailService extends Context.Service<
  GmailService,
  {
    /** Follows the Gmail settings: checks the inbox on an interval while connected. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly status: Stream.Stream<GmailStatus>;
    /** Starts a Google sign-in and returns its consent page. */
    readonly connect: Effect.Effect<GmailConnectResult, GmailError>;
    /** Finishes the sign-in with the redirect address, for a browser on another device. */
    readonly completeConnect: (callbackUrl: string) => Effect.Effect<void, GmailError>;
    /** Revokes the access at Google and forgets it. */
    readonly disconnect: Effect.Effect<void>;
    /** Posts new matching inbox mail into the Team thread, once each, as untrusted input. */
    readonly checkInbox: Effect.Effect<void>;
    readonly search: (input: {
      readonly query: string;
      readonly max: number;
    }) => Effect.Effect<ReadonlyArray<ThreadSummary>, GmailError>;
    readonly readThread: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<ThreadMessage>, GmailError>;
    readonly label: (input: {
      readonly threadId: string;
      readonly add: ReadonlyArray<string>;
      readonly remove: ReadonlyArray<string>;
    }) => Effect.Effect<void, GmailError>;
    readonly createDraft: (input: {
      readonly to: ReadonlyArray<string>;
      readonly cc?: ReadonlyArray<string>;
      readonly subject: string;
      readonly body: string;
      readonly threadId?: string;
    }) => Effect.Effect<{ readonly draftId: string }, GmailError>;
    /**
     * Sends a draft once the owner approves it. Mail only to the owner's own address needs no
     * approval, unless the caller's run holds untrusted input such as an email.
     */
    readonly sendDraft: (input: {
      readonly draftId: string;
      readonly caller: GmailCaller;
    }) => Effect.Effect<
      { readonly messageId: string; readonly threadId: string; readonly approved: boolean },
      SendDraftError
    >;
  }
>()("t3/gmail/GmailService") {}

const isConnected = (gmail: GmailSettings) =>
  gmail.clientId !== "" &&
  gmail.clientSecret !== "" &&
  gmail.refreshToken !== "" &&
  gmail.account !== "";

const gmailKey = (value: ServerSettingsValue) =>
  JSON.stringify([
    value.gmail.clientId,
    value.gmail.clientSecret,
    value.gmail.refreshToken,
    value.gmail.account,
    value.gmail.connectedAt,
    value.gmail.filter,
  ]);

const failed = (detail: string) => new GmailError({ detail });
const fromApi = (error: GmailApi.GmailApiError) =>
  failed(
    error.rejected === true
      ? "Google refused the saved Gmail access. Connect again in Settings → Gmail."
      : error.message,
  );

/** The sign-in a Google redirect belongs to, checked before any code is used. */
export const callbackCode = (
  callbackUrl: string,
  expected: { readonly state: string; readonly redirectUri: string },
): { readonly code: string } | { readonly error: string } => {
  const url = URL.parse(callbackUrl);
  const redirect = new URL(expected.redirectUri);
  if (url === null || url.origin !== redirect.origin || url.pathname !== redirect.pathname)
    return {
      error:
        "That address isn't the Gmail sign-in redirect. Paste the full address from the page Google opened.",
    };
  if (url.searchParams.get("state") !== expected.state)
    return { error: "That redirect belongs to another sign-in. Press Connect again." };
  if (url.searchParams.has("error"))
    return {
      error:
        url.searchParams.get("error") === "access_denied"
          ? "Google sign-in was declined."
          : "Google sign-in couldn't finish. Press Connect again.",
    };
  const code = url.searchParams.get("code");
  return code === null || code === ""
    ? { error: "The redirect carries no sign-in code." }
    : { code };
};

interface External {
  readonly member: TeamMember;
  readonly address: string;
}

interface PendingSignIn {
  readonly state: string;
  readonly redirectUri: string;
  readonly redirected: Deferred.Deferred<string>;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const api = yield* GmailApi.GmailApi;
  const policy = yield* AutonomyPolicy.AutonomyPolicy;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const teamLedger = yield* TeamLedger.TeamLedger;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const signIn = yield* FiberHandle.make<void, never>();
  const state = yield* SubscriptionRef.make<GmailStatus>({
    account: null,
    connecting: false,
    lastCheckedAt: null,
    problem: null,
  });

  let pending: PendingSignIn | undefined;
  let cachedToken:
    | { readonly refreshToken: string; readonly accessToken: string; readonly expiresAt: number }
    | undefined;
  let seen = new Set<string>();
  let seenFor = "";

  const patchStatus = (patch: Partial<GmailStatus>) =>
    SubscriptionRef.update(state, (current) => ({ ...current, ...patch }));
  const readGmail = settings.getSettings.pipe(
    Effect.map((value) => value.gmail),
    Effect.mapError(() => failed("Gmail settings could not be read.")),
  );
  const nowMillis = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
  const client = (gmail: GmailSettings) => ({
    clientId: gmail.clientId,
    clientSecret: gmail.clientSecret,
  });

  const accessToken = Effect.gen(function* () {
    const gmail = yield* readGmail;
    if (!isConnected(gmail)) return yield* failed(NOT_CONNECTED);
    const now = yield* nowMillis;
    if (cachedToken?.refreshToken === gmail.refreshToken && cachedToken.expiresAt - now > 60_000) {
      return cachedToken.accessToken;
    }
    const fresh = yield* api
      .refresh(client(gmail), gmail.refreshToken)
      .pipe(Effect.mapError(fromApi));
    cachedToken = {
      refreshToken: gmail.refreshToken,
      accessToken: fresh.accessToken,
      expiresAt: now + fresh.expiresIn * 1000,
    };
    return fresh.accessToken;
  });

  const remember = (account: string, id: string) => {
    if (seenFor !== account) {
      seen = new Set();
      seenFor = account;
    }
    seen.add(id);
    if (seen.size > REMEMBERED) seen.delete(seen.values().next().value as string);
  };
  const wasSeen = (account: string, id: string) => seenFor === account && seen.has(id);

  /** Mail to an external member's plus-address is its result; anything else is new mail. */
  const noticeFor = Effect.fn("GmailService.noticeFor")(function* (
    token: string,
    message: GmailApi.GmailMessage,
    externals: ReadonlyArray<External>,
  ) {
    const delivered = ["To", "Cc", "Delivered-To"].flatMap((name) =>
      parseAddresses(header(message, name)),
    );
    const external = externals.find((candidate) => delivered.includes(candidate.address));
    if (external === undefined) return inboxNotice(message);
    const full = yield* api
      .getThread(token, message.threadId, "full")
      .pipe(Effect.mapError(fromApi));
    const tag = parseTaskTag(header(message, "Subject"), external.member.id);
    const ledger = tag === undefined ? undefined : yield* teamLedger.ledger.pipe(Effect.option);
    const task =
      ledger?._tag === "Some"
        ? [...ledger.value.inFlight, ...ledger.value.recentlyDone].find(
            (candidate) => candidate.taskId === tag,
          )
        : undefined;
    return externalNotice({
      memberLabel: external.member.label,
      message,
      body: bodyText(full.find((candidate) => candidate.id === message.id) ?? message),
      tag,
      task,
    });
  });

  /** At most once a day per external member, found by searching what was already sent. */
  const sendTeamStatus = Effect.fn("GmailService.sendTeamStatus")(function* (
    token: string,
    account: string,
    externals: ReadonlyArray<External>,
    now: number,
  ) {
    if (externals.length === 0) return;
    const ledger = yield* teamLedger.ledger.pipe(
      Effect.mapError(() => failed("The team status could not be read.")),
    );
    for (const { member } of externals) {
      const tag = `[${member.id}:status]`;
      const sent = yield* api
        .listMessages(token, {
          query: `from:me to:${account} subject:"${member.id}:status" newer_than:1d`,
          max: 1,
        })
        .pipe(Effect.mapError(fromApi));
      if (sent.length > 0) continue;
      const draft = yield* api
        .createDraft(token, {
          raw: rawMessage({
            to: [account],
            subject: `${tag} Team status`,
            body: TeamLedger.formatLedgerStatus(ledger, now),
          }),
        })
        .pipe(Effect.mapError(fromApi));
      yield* api.sendDraft(token, draft.id).pipe(Effect.mapError(fromApi));
    }
  });

  const checkInbox: GmailService["Service"]["checkInbox"] = Effect.gen(function* () {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(() => failed("Gmail settings could not be read.")),
    );
    const gmail = current.gmail;
    if (!isConnected(gmail)) return;
    const teamThreadId = current.team.threadId;
    const shell =
      teamThreadId === ""
        ? null
        : yield* threads
            .getThreadShell(ThreadId.make(teamThreadId))
            .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
      return yield* patchStatus({ problem: NO_TEAM_THREAD });
    }
    const token = yield* accessToken;
    const now = yield* nowMillis;
    const externals = current.team.members
      .filter((member) => member.role === "external")
      .map((member) => ({ member, address: plusAddress(gmail.account, member.id) }));
    const refs = yield* api
      .listMessages(token, {
        query: pollQuery(
          gmail.filter,
          pollFloorSeconds(gmail.connectedAt, now),
          externals.map((external) => external.address),
        ),
        max: 50,
      })
      .pipe(Effect.mapError(fromApi));
    let posted = 0;
    // Gmail lists newest first; the team hears them in the order they arrived.
    for (const ref of refs.toReversed()) {
      if (posted >= POLL_BATCH) break;
      if (wasSeen(gmail.account, ref.id)) continue;
      const id = `gmail:${ref.id}`;
      // A restart forgets what was seen; the receipt of the first post remembers.
      if (yield* threads.hasReceipt(CommandId.make(id))) {
        remember(gmail.account, ref.id);
        continue;
      }
      const message = yield* api.getMessage(token, ref.id).pipe(Effect.mapError(fromApi));
      const text = yield* noticeFor(token, message, externals);
      yield* threads
        .sendToThread({
          projectId: shell.projectId,
          threadId: shell.id,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          text,
          attachments: [],
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
          untrusted: true,
          unattended: true,
        })
        .pipe(Effect.mapError(() => failed("New mail could not be posted to the Team thread.")));
      remember(gmail.account, ref.id);
      posted++;
    }
    if (gmail.teamStatusEmail) yield* sendTeamStatus(token, gmail.account, externals, now);
    yield* patchStatus({
      problem: null,
      lastCheckedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    });
  }).pipe(
    Effect.catch((error) => patchStatus({ problem: error.message })),
    Effect.withSpan("GmailService.checkInbox"),
  );

  const randomToken = (size: number) => random.randomBytes(size).pipe(Effect.map(Base64Url.encode));

  // Untraced: it lives for up to ten minutes waiting on the owner.
  const runSignIn = Effect.fnUntraced(function* (
    gmail: GmailSettings,
    flow: { readonly state: string; readonly verifier: string },
    port: Deferred.Deferred<number, GmailError>,
  ) {
    const redirected = yield* Deferred.make<string>();
    let response: NodeHttp.ServerResponse | undefined;
    const server = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          new Promise<NodeHttp.Server>((resolve, reject) => {
            const listener = NodeHttp.createServer((request, reply) => {
              const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
              if (
                request.method !== "GET" ||
                url?.pathname !== CALLBACK_PATH ||
                response !== undefined
              ) {
                reply.writeHead(404).end();
                return;
              }
              // A stray request leaves the sign-in waiting for the real redirect.
              if (url.searchParams.get("state") !== flow.state) {
                reply.writeHead(400).end("This response does not belong to the active sign-in.");
                return;
              }
              response = reply;
              Deferred.doneUnsafe(redirected, Exit.succeed(url.toString()));
            });
            listener.once("error", reject);
            listener.listen(0, "127.0.0.1", () => resolve(listener));
          }),
        catch: () => failed("Could not start the local sign-in callback."),
      }),
      (listener) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              listener.closeAllConnections();
              listener.close(() => resolve());
            }),
        ),
    ).pipe(Effect.tapError((error) => Deferred.fail(port, error)));
    const address = server.address();
    if (address === null || typeof address === "string") {
      return yield* Deferred.fail(port, failed("Could not start the local sign-in callback."));
    }
    const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`;
    pending = { state: flow.state, redirectUri, redirected };
    yield* Deferred.succeed(port, address.port);

    const result = yield* Effect.gen(function* () {
      const callbackUrl = yield* Deferred.await(redirected).pipe(
        Effect.timeoutOrElse({
          duration: SIGN_IN_TIMEOUT,
          orElse: () => Effect.fail(failed("Gmail sign-in timed out. Press Connect again.")),
        }),
      );
      const checked = callbackCode(callbackUrl, { state: flow.state, redirectUri });
      if ("error" in checked) return yield* failed(checked.error);
      const tokens = yield* api
        .exchangeCode(client(gmail), { code: checked.code, verifier: flow.verifier, redirectUri })
        .pipe(
          Effect.mapError((error) =>
            failed(
              error.rejected === true
                ? "Google rejected the sign-in code. Check the client id and secret, then connect again."
                : error.message,
            ),
          ),
        );
      if (tokens.refreshToken === undefined) {
        return yield* failed(
          "Google gave no lasting access. Remove nabilcode at myaccount.google.com/permissions, then connect again.",
        );
      }
      const profile = yield* api.profile(tokens.accessToken).pipe(Effect.mapError(fromApi));
      const now = yield* nowMillis;
      cachedToken = {
        refreshToken: tokens.refreshToken,
        accessToken: tokens.accessToken,
        expiresAt: now + tokens.expiresIn * 1000,
      };
      yield* settings
        .updateSettings({
          gmail: {
            refreshToken: tokens.refreshToken,
            account: profile.emailAddress.toLowerCase(),
            connectedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
          },
        })
        .pipe(Effect.mapError(() => failed("The Gmail connection could not be saved.")));
    }).pipe(Effect.exit);

    // A newer sign-in replaced this one; it owns the status now.
    if (pending?.state !== flow.state) return;
    pending = undefined;
    yield* patchStatus(
      Exit.isSuccess(result)
        ? { connecting: false, problem: null }
        : {
            connecting: false,
            problem: Exit.isFailure(result)
              ? `Gmail sign-in didn't finish: ${messageOf(result)}`
              : null,
          },
    );
    const page = response;
    if (page !== undefined && !page.destroyed) {
      const nonce = yield* randomToken(18);
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            page
              .writeHead(200, {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "referrer-policy": "no-referrer",
                "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
                "x-content-type-options": "nosniff",
              })
              .end(codexAuthCallbackPage(Exit.isSuccess(result), undefined, nonce), resolve);
          }),
      );
    }
  });

  const connect: GmailService["Service"]["connect"] = Effect.gen(function* () {
    const gmail = yield* readGmail;
    if (gmail.clientId === "" || gmail.clientSecret === "") {
      return yield* failed("Add the OAuth client id and secret first.");
    }
    const flow = { state: yield* randomToken(24), verifier: yield* randomToken(48) };
    const challenge = Base64Url.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(flow.verifier)),
    );
    const port = yield* Deferred.make<number, GmailError>();
    yield* patchStatus({ connecting: true, problem: null });
    yield* FiberHandle.run(
      signIn,
      Effect.scoped(runSignIn(gmail, flow, port)).pipe(
        Effect.catchCause(() =>
          pending === undefined || pending.state === flow.state
            ? patchStatus({ connecting: false })
            : Effect.void,
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (pending?.state === flow.state) pending = undefined;
          }),
        ),
      ),
    );
    const listening = yield* Deferred.await(port);
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: gmail.clientId,
      redirect_uri: `http://127.0.0.1:${listening}${CALLBACK_PATH}`,
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state: flow.state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return { authUrl: url.toString() };
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "GmailError" ? error : failed("Gmail sign-in could not start."),
    ),
    Effect.withSpan("GmailService.connect"),
  );

  const completeConnect: GmailService["Service"]["completeConnect"] = Effect.fn(
    "GmailService.completeConnect",
  )(function* (callbackUrl) {
    const current = pending;
    if (current === undefined)
      return yield* failed("No Gmail sign-in is waiting. Press Connect again.");
    const checked = callbackCode(callbackUrl, current);
    if ("error" in checked) return yield* failed(checked.error);
    yield* Deferred.succeed(current.redirected, callbackUrl);
  });

  const disconnect: GmailService["Service"]["disconnect"] = Effect.gen(function* () {
    yield* FiberHandle.clear(signIn);
    pending = undefined;
    const gmail = yield* readGmail.pipe(Effect.option);
    const refreshToken = gmail._tag === "Some" ? gmail.value.refreshToken : "";
    if (refreshToken !== "") {
      yield* api
        .revoke(refreshToken)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Gmail access could not be revoked", { error: error.message }),
          ),
        );
    }
    cachedToken = undefined;
    seen = new Set();
    yield* settings
      .updateSettings({ gmail: { refreshToken: "", account: "", connectedAt: "" } })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Gmail disconnect could not be saved", { cause }),
        ),
      );
    yield* patchStatus({ connecting: false, problem: null, lastCheckedAt: null });
  }).pipe(Effect.withSpan("GmailService.disconnect"));

  const summarize = (
    threadId: string,
    messages: ReadonlyArray<GmailApi.GmailMessage>,
  ): ThreadSummary => {
    const first = messages[0];
    const last = messages.at(-1);
    return {
      threadId,
      subject: first === undefined ? "" : header(first, "Subject"),
      from: last === undefined ? "" : header(last, "From"),
      date: last === undefined ? "" : header(last, "Date"),
      snippet: last?.snippet ?? "",
      labels: [...new Set(messages.flatMap((message) => message.labelIds ?? []))],
      messages: messages.length,
    };
  };

  const search: GmailService["Service"]["search"] = Effect.fn("GmailService.search")(
    function* (input) {
      const token = yield* accessToken;
      const refs = yield* api.listThreads(token, input).pipe(Effect.mapError(fromApi));
      return yield* Effect.forEach(
        refs,
        (ref) =>
          api.getThread(token, ref.id, "metadata").pipe(
            Effect.map((messages) => summarize(ref.id, messages)),
            Effect.mapError(fromApi),
          ),
        { concurrency: 5 },
      );
    },
  );

  const readThread: GmailService["Service"]["readThread"] = Effect.fn("GmailService.readThread")(
    function* (threadId) {
      const token = yield* accessToken;
      const messages = yield* api.getThread(token, threadId, "full").pipe(Effect.mapError(fromApi));
      return messages.map((message) => ({
        id: message.id,
        from: header(message, "From"),
        to: header(message, "To"),
        cc: header(message, "Cc"),
        date: header(message, "Date"),
        subject: header(message, "Subject"),
        labels: message.labelIds ?? [],
        text: bodyText(message),
      }));
    },
  );

  const label: GmailService["Service"]["label"] = Effect.fn("GmailService.label")(
    function* (input) {
      const token = yield* accessToken;
      const names = [...input.add, ...input.remove];
      const known =
        names.length === 0 ? [] : yield* api.listLabels(token).pipe(Effect.mapError(fromApi));
      const resolve = (name: string) =>
        known.find((entry) => entry.id === name || entry.name.toLowerCase() === name.toLowerCase())
          ?.id;
      const unknown = names.filter((name) => resolve(name) === undefined);
      if (unknown.length > 0) {
        return yield* failed(`Unknown Gmail label: ${unknown.join(", ")}.`);
      }
      yield* api
        .modifyThread(token, input.threadId, {
          add: input.add.map((name) => resolve(name)!),
          remove: input.remove.map((name) => resolve(name)!),
        })
        .pipe(Effect.mapError(fromApi));
    },
  );

  const createDraft: GmailService["Service"]["createDraft"] = Effect.fn("GmailService.createDraft")(
    function* (input) {
      const addresses = [...input.to, ...(input.cc ?? [])];
      if (
        input.to.length === 0 ||
        addresses.some((address) => parseAddresses(address).length !== 1)
      ) {
        return yield* failed("Give each recipient as one email address.");
      }
      const token = yield* accessToken;
      const replyTo =
        input.threadId === undefined
          ? undefined
          : (yield* api
              .getThread(token, input.threadId, "metadata")
              .pipe(Effect.mapError(fromApi))).at(-1);
      const messageId = replyTo === undefined ? "" : header(replyTo, "Message-ID");
      const draft = yield* api
        .createDraft(token, {
          raw: rawMessage({
            to: input.to,
            ...(input.cc === undefined ? {} : { cc: input.cc }),
            subject: input.subject,
            body: input.body,
            ...(messageId === "" ? {} : { inReplyTo: messageId, references: messageId }),
          }),
          ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        })
        .pipe(Effect.mapError(fromApi));
      return { draftId: draft.id };
    },
  );

  const sendDraft: GmailService["Service"]["sendDraft"] = Effect.fn("GmailService.sendDraft")(
    function* ({ draftId, caller }) {
      const gmail = yield* readGmail;
      const token = yield* accessToken;
      const draft = yield* api.getDraft(token, draftId).pipe(Effect.mapError(fromApi));
      const to = recipients(draft.message);
      if (to.length === 0) return yield* failed("The draft has no recipients.");
      const onlyOwner = to.every((address) => isOwnerAddress(address, gmail.account));
      // Mail to the owner reaches no one else, unless an email or other outside input asked for it.
      const ask = !onlyOwner || (yield* policy.trace(caller)).untrusted;
      if (ask) {
        const subject = header(draft.message, "Subject") || "(no subject)";
        yield* policy.requireApproval({
          ...caller,
          kind: "send-message",
          summary: `Send email "${subject}" to ${to.join(", ")}`,
          target: to.join(", "),
        });
        const approved = yield* api.getDraft(token, draftId).pipe(Effect.mapError(fromApi));
        if (approved.message.id !== draft.message.id) {
          return yield* failed("The draft changed while waiting for approval, so it was not sent.");
        }
      }
      const sent = yield* api.sendDraft(token, draftId).pipe(Effect.mapError(fromApi));
      return { messageId: sent.id, threadId: sent.threadId, approved: ask };
    },
  );

  const start: GmailService["Service"]["start"] = () =>
    forkParked(
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* settings.subscribeChanges;
          const current = yield* settings.getSettings;
          return Stream.concat(Stream.make(current), changes);
        }),
      ).pipe(
        Stream.changesWith((left, right) => gmailKey(left) === gmailKey(right)),
        Stream.switchMap((value) =>
          Stream.fromEffect(
            Effect.gen(function* () {
              const connected = isConnected(value.gmail);
              yield* patchStatus({
                account: connected ? value.gmail.account : null,
                ...(connected ? {} : { lastCheckedAt: null }),
              });
              if (connected) yield* Effect.repeat(checkInbox, Schedule.spaced(POLL_INTERVAL));
            }),
          ),
        ),
        Stream.runDrain,
        Effect.catchCause((cause) => Effect.logWarning("Gmail watcher stopped", { cause })),
      ),
    );

  return GmailService.of({
    start,
    status: SubscriptionRef.changes(state),
    connect,
    completeConnect,
    disconnect,
    checkInbox,
    search,
    readThread,
    label,
    createDraft,
    sendDraft,
  });
});

const messageOf = (exit: Exit.Exit<unknown, GmailError>) =>
  Exit.isFailure(exit)
    ? ((
        exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as GmailError | undefined
      )?.detail ?? "something went wrong.")
    : "";

export const layer = Layer.effect(GmailService, make);
