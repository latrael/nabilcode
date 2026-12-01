import type {
  AutonomyAuditEntry,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
} from "@t3tools/contracts";

import type { TelegramUpdate } from "./TelegramApi.ts";

export const LINK_REJECTED = "Ask the owner for a link code in Settings → Telegram.";
export const AUDIO_UNSUPPORTED = "Send a voice note or text. Audio files aren't supported.";
export const VOICE_TOO_LONG = "That voice note is over 5 minutes. Send a shorter one.";
export const VOICE_UNAVAILABLE =
  "Download the local voice model in Settings → Voice to send voice notes.";
export const VOICE_UNREADABLE = "Couldn't transcribe that voice note. Try again or send text.";
export const VOICE_SILENT = "Couldn't hear anything in that voice note.";
const MAX_VOICE_SECONDS = 5 * 60;
export const REQUEST_EXPIRED = "This request expired. Open nabilcode.";
const HELP =
  "Messages you send here go to your nabilcode thread. /threads picks the thread, /status shows what it is doing, and /audit shows recent agent actions.";
const MESSAGE_LIMIT = 4096;
const MAX_PARTS = 3;
const CONTINUED = "\n\n…continued in nabilcode";

export type TelegramAction =
  | { readonly type: "ignore" }
  | { readonly type: "reply"; readonly chatId: string; readonly text: string }
  | { readonly type: "link"; readonly chatId: string; readonly userId: string }
  | { readonly type: "link-rejected"; readonly chatId: string }
  | { readonly type: "threads"; readonly chatId: string }
  | { readonly type: "status"; readonly chatId: string }
  | { readonly type: "audit"; readonly chatId: string }
  | { readonly type: "send"; readonly chatId: string; readonly text: string }
  | { readonly type: "voice"; readonly chatId: string; readonly fileId: string }
  | {
      readonly type: "callback";
      readonly callbackQueryId: string;
      readonly key: string;
      readonly chatId: string;
      readonly messageId: number | undefined;
      readonly messageText: string;
    }
  | { readonly type: "callback-denied"; readonly callbackQueryId: string };

const COMMAND = /^\/(link|threads|status|audit|start|help)(?:@\S+)?(?:\s+([\s\S]*))?$/;

/** What the bridge does with one update. Only private chats are handled. */
export function translateUpdate(
  update: TelegramUpdate,
  access: { readonly allowedUserIds: ReadonlyArray<string>; readonly linkCode: string },
): TelegramAction {
  const callback = update.callback_query;
  if (callback !== undefined) {
    if (!access.allowedUserIds.includes(String(callback.from.id))) {
      return { type: "callback-denied", callbackQueryId: callback.id };
    }
    if (callback.data === undefined) return { type: "ignore" };
    return {
      type: "callback",
      callbackQueryId: callback.id,
      key: callback.data,
      chatId: String(callback.message?.chat.id ?? callback.from.id),
      messageId: callback.message?.message_id,
      messageText: callback.message?.text ?? "",
    };
  }

  const message = update.message;
  if (message === undefined || message.chat.type !== "private" || message.from === undefined) {
    return { type: "ignore" };
  }
  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const command = message.text?.trim().match(COMMAND);
  if (command?.[1] === "link") {
    const code = command[2]?.trim() ?? "";
    if (access.linkCode === "") return { type: "reply", chatId, text: LINK_REJECTED };
    // A wrong guess cancels the pending code, so it can't be brute-forced.
    return code === access.linkCode
      ? { type: "link", chatId, userId }
      : { type: "link-rejected", chatId };
  }
  if (!access.allowedUserIds.includes(userId)) return { type: "ignore" };
  if (message.voice !== undefined) {
    return message.voice.duration > MAX_VOICE_SECONDS
      ? { type: "reply", chatId, text: VOICE_TOO_LONG }
      : { type: "voice", chatId, fileId: message.voice.file_id };
  }
  if (message.audio !== undefined) return { type: "reply", chatId, text: AUDIO_UNSUPPORTED };
  switch (command?.[1]) {
    case "threads":
      return { type: "threads", chatId };
    case "status":
      return { type: "status", chatId };
    case "audit":
      return { type: "audit", chatId };
    case "start":
    case "help":
      return { type: "reply", chatId, text: HELP };
  }
  const text = message.text?.trim() ?? "";
  return text === "" ? { type: "ignore" } : { type: "send", chatId, text };
}

const TERMINAL_RUN_FALLBACK: Partial<Record<OrchestrationV2Run["status"], string>> = {
  completed: "Done.",
  failed: "The run failed.",
  interrupted: "The run was interrupted.",
  cancelled: "The run was cancelled.",
};

export const isTelegramReplyStatus = (status: OrchestrationV2Run["status"]) =>
  TERMINAL_RUN_FALLBACK[status] !== undefined;

/** The final answer of a run: its last finished final answer, else its last message, else its error. */
export function replyText(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  status: OrchestrationV2Run["status"],
): string {
  const ordered = items.toSorted((left, right) => left.ordinal - right.ordinal);
  const messages = ordered.flatMap((item) =>
    item.type === "assistant_message" && item.text.trim() !== "" ? [item] : [],
  );
  const answer =
    messages.findLast((item) => item.phase === "final_answer" && !item.streaming) ??
    messages.at(-1);
  if (answer !== undefined) return answer.text;
  const error = ordered.findLast((item) => item.type === "error");
  if (error?.type === "error") return `The run failed: ${error.failure.message}`;
  return TERMINAL_RUN_FALLBACK[status] ?? "Done.";
}

/** Telegram's message limit, at most three messages; the last says where the rest is. */
export function splitReply(text: string): ReadonlyArray<string> {
  const parts: Array<string> = [];
  let rest = text;
  while (rest.length > 0 && parts.length < MAX_PARTS) {
    const last = parts.length === MAX_PARTS - 1;
    if (rest.length <= MESSAGE_LIMIT) {
      parts.push(rest);
      return parts;
    }
    const size = last ? MESSAGE_LIMIT - CONTINUED.length : MESSAGE_LIMIT;
    parts.push(last ? `${rest.slice(0, size)}${CONTINUED}` : rest.slice(0, size));
    rest = rest.slice(size);
  }
  return parts;
}

export interface RequestChoice {
  readonly label: string;
  readonly decision?: ProviderApprovalDecision;
  readonly answers?: Readonly<Record<string, string>>;
}

/** How a pending request reads in Telegram, and the choices it offers as buttons. */
export function requestPrompt(
  threadTitle: string,
  item: OrchestrationV2TurnItem | undefined,
): { readonly text: string; readonly choices: ReadonlyArray<RequestChoice> } {
  if (item?.type === "approval_request") {
    const text = [`${threadTitle} needs approval.`, item.prompt, item.reason]
      .filter((line) => line !== undefined && line.trim() !== "")
      .join("\n\n");
    const options = item.options ?? [];
    return {
      text,
      choices:
        options.length > 0
          ? options.map((option) => ({ label: option.label, decision: option.decision }))
          : [
              { label: "Approve", decision: "accept" },
              { label: "Deny", decision: "decline" },
            ],
    };
  }
  if (item?.type === "user_input_request") {
    const [question] = item.questions;
    if (
      item.questions.length === 1 &&
      question !== undefined &&
      question.multiSelect !== true &&
      question.options.length > 0
    ) {
      return {
        text: `${threadTitle} asks:\n\n${question.question}`,
        choices: question.options.map((option) => ({
          label: option.label,
          answers: { [question.id]: option.value ?? option.label },
        })),
      };
    }
    const questions = item.questions.map((entry) => entry.question).join("\n");
    return {
      text: `${threadTitle} asks:\n\n${questions}\n\nAnswer this in nabilcode.`,
      choices: [],
    };
  }
  return { text: `${threadTitle} needs your input. Answer this in nabilcode.`, choices: [] };
}

/** How an approval the autonomy policy holds reads in Telegram. */
export function approvalPrompt(
  entry: Pick<AutonomyAuditEntry, "summary" | "target" | "untrusted">,
  threadTitle: string | undefined,
): string {
  return [
    threadTitle === undefined ? "An agent needs approval." : `${threadTitle} needs approval.`,
    entry.summary,
    entry.target === "" ? undefined : `Target: ${entry.target}`,
    entry.untrusted
      ? "Started from untrusted input (a webhook, email or outside agent)."
      : undefined,
  ]
    .filter((line) => line !== undefined)
    .join("\n\n");
}

export function auditText(entries: ReadonlyArray<AutonomyAuditEntry>): string {
  return entries.length === 0
    ? "No agent actions or approvals recorded yet."
    : [
        "Recent agent activity",
        ...entries.slice(0, 10).map((entry) => {
          const summary = entry.summary.replaceAll(/\s+/g, " ").slice(0, 160);
          return `• ${entry.createdAt.slice(0, 16).replace("T", " ")} UTC · ${entry.status} · ${summary}`;
        }),
      ].join("\n");
}
