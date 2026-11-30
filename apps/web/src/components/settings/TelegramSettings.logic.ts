const LINK_CODE_LENGTH = 6;

/** A random 6-digit code, zero-padded, redrawing values that would bias the modulo. */
export function generateLinkCode(draw: () => number): string {
  const limit = 0x100000000 - (0x100000000 % 10 ** LINK_CODE_LENGTH);
  let value = draw();
  while (value >= limit) value = draw();
  return String(value % 10 ** LINK_CODE_LENGTH).padStart(LINK_CODE_LENGTH, "0");
}

export const linkCommand = (code: string): string => `/link ${code}`;

export const removeLinkedUser = (
  allowedUserIds: ReadonlyArray<string>,
  userId: string,
): ReadonlyArray<string> => allowedUserIds.filter((id) => id !== userId);
