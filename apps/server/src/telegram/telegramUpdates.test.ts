import { describe, expect, it } from "vite-plus/test";

import type { TelegramUpdate } from "./TelegramApi.ts";
import {
  AUDIO_UNSUPPORTED,
  LINK_REJECTED,
  splitReply,
  translateUpdate,
  VOICE_TOO_LONG,
} from "./telegramUpdates.ts";

const OWNER = 7;
const STRANGER = 9;
const access = { allowedUserIds: [String(OWNER)], linkCode: "abc123" };

const message = (from: number, fields: object, chatType = "private"): TelegramUpdate => ({
  update_id: 1,
  message: { message_id: 1, chat: { id: from, type: chatType }, from: { id: from }, ...fields },
});

describe("translateUpdate", () => {
  it.each([
    ["a stranger's text is ignored", message(STRANGER, { text: "hello" }), { type: "ignore" }],
    [
      "a stranger linking with the code is linked",
      message(STRANGER, { text: "/link abc123" }),
      { type: "link", chatId: "9", userId: "9" },
    ],
    [
      "a command addressed to the bot by name still links",
      message(STRANGER, { text: "/link@nabil_bot abc123" }),
      { type: "link", chatId: "9", userId: "9" },
    ],
    [
      "a wrong code is rejected and cancels the pending code",
      message(STRANGER, { text: "/link nope" }),
      { type: "link-rejected", chatId: "9" },
    ],
    [
      "a group chat is ignored, even with the code",
      message(STRANGER, { text: "/link abc123" }, "group"),
      { type: "ignore" },
    ],
    [
      "the owner's text is sent",
      message(OWNER, { text: "  ship it  " }),
      { type: "send", chatId: "7", text: "ship it" },
    ],
    [
      "the owner's voice note is transcribed",
      message(OWNER, { voice: { file_id: "x", duration: 300 } }),
      { type: "voice", chatId: "7", fileId: "x" },
    ],
    [
      "a voice note over five minutes is refused before it downloads",
      message(OWNER, { voice: { file_id: "x", duration: 301 } }),
      { type: "reply", chatId: "7", text: VOICE_TOO_LONG },
    ],
    [
      "an audio file gets a voice-or-text reply",
      message(OWNER, { audio: { file_id: "x" } }),
      { type: "reply", chatId: "7", text: AUDIO_UNSUPPORTED },
    ],
    [
      "a stranger's voice note is ignored",
      message(STRANGER, { voice: { file_id: "x", duration: 3 } }),
      { type: "ignore" },
    ],
    [
      "/threads opens the picker",
      message(OWNER, { text: "/threads" }),
      { type: "threads", chatId: "7" },
    ],
    [
      "a stranger's button tap is refused",
      { update_id: 2, callback_query: { id: "cb", from: { id: STRANGER }, data: "k" } },
      { type: "callback-denied", callbackQueryId: "cb" },
    ],
  ] as const)("%s", (_name, update, action) => {
    expect(translateUpdate(update, access)).toEqual(action);
  });

  it("rejects every code while none is set", () => {
    expect(
      translateUpdate(message(STRANGER, { text: "/link" }), { ...access, linkCode: "" }),
    ).toEqual({ type: "reply", chatId: "9", text: LINK_REJECTED });
  });
});

describe("splitReply", () => {
  it("splits at Telegram's limit and stops after three messages", () => {
    expect(splitReply("short")).toEqual(["short"]);
    expect(splitReply("a".repeat(5000)).map((part) => part.length)).toEqual([4096, 904]);
    const parts = splitReply("b".repeat(20_000));
    expect(parts).toHaveLength(3);
    expect(parts.every((part) => part.length <= 4096)).toBe(true);
    expect(parts[2]?.endsWith("…continued in nabilcode")).toBe(true);
  });
});
