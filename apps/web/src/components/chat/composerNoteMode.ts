/** What each later agent in a group is sent; the request itself reaches it through the handoff. */
export const GROUP_TURN_TEXT =
  "↳ Your turn in the group: answer the message above, building on the earlier answers.";

/** Folds the short group-turn messages into the message they follow, so the queue shows it once. */
export function foldGroupTurns<T extends { readonly text: string }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<T & { readonly followers: number }> {
  const folded: Array<T & { followers: number }> = [];
  for (const item of items) {
    const previous = folded.at(-1);
    if (item.text === GROUP_TURN_TEXT && previous) previous.followers += 1;
    else folded.push({ ...item, followers: 0 });
  }
  return folded;
}
