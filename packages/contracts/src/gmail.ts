import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const GmailStatus = Schema.Struct({
  /** The connected mailbox, or null while disconnected. */
  account: Schema.NullOr(Schema.String),
  /** A sign-in started by Connect is waiting for Google's redirect. */
  connecting: Schema.Boolean,
  lastCheckedAt: Schema.NullOr(IsoDateTime),
  /** Why new mail is not reaching the team right now, in words for the owner. */
  problem: Schema.NullOr(Schema.String),
});
export type GmailStatus = typeof GmailStatus.Type;

export const GmailConnectResult = Schema.Struct({
  /** Google's consent page; open it in a browser. */
  authUrl: Schema.String,
});
export type GmailConnectResult = typeof GmailConnectResult.Type;

export const GmailCompleteConnectInput = Schema.Struct({
  /** The address Google redirected to, pasted when that page could not load. */
  callbackUrl: TrimmedNonEmptyString,
});
export type GmailCompleteConnectInput = typeof GmailCompleteConnectInput.Type;

/** Never carries a token, a code or a request URL. */
export class GmailError extends Schema.TaggedError<GmailError>()("GmailError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** `owner+tag@domain`: where an external team member's results arrive. */
export const plusAddress = (owner: string, tag: string): string => {
  const [local = "", domain = ""] = owner.toLowerCase().split("@");
  return `${local.split("+")[0]}+${tag}@${domain}`;
};
