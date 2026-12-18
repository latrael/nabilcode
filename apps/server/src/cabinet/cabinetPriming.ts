/** The whole block, header included; the same cap Cabinet applies to the profile it serves. */
export const CABINET_PROFILE_MAX_BYTES = 1_500;

const HEADER = "## About the user (from Cabinet)";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** Cuts at a code point boundary so a multi-byte character is never split. */
function truncateUtf8(text: string, maxBytes: number): string {
  let used = 0;
  let end = 0;
  for (const char of text) {
    const size = bytes(char);
    if (used + size > maxBytes) break;
    used += size;
    end += char.length;
  }
  return text.slice(0, end).trimEnd();
}

/** First-turn block carrying the owner's Cabinet profile; undefined when there is none. */
export function buildCabinetProfilePriming(profile: string | undefined): string | undefined {
  const text = profile?.trim() ?? "";
  if (text === "") return undefined;
  const room = CABINET_PROFILE_MAX_BYTES - bytes(HEADER) - 1;
  return `${HEADER}\n${truncateUtf8(text, room)}`;
}
