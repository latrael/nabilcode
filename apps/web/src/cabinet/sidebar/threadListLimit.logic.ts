export const THREAD_LIST_LIMIT = 5;

/** The first few threads of a group, plus any `keep` thread (the open one) past the cut. */
export function limitThreadList<T>(
  threads: readonly T[],
  options: { readonly showAll: boolean; readonly keep: (thread: T) => boolean },
): { readonly shown: readonly T[]; readonly canToggle: boolean } {
  if (threads.length <= THREAD_LIST_LIMIT) return { shown: threads, canToggle: false };
  if (options.showAll) return { shown: threads, canToggle: true };
  return {
    shown: threads.filter((thread, index) => index < THREAD_LIST_LIMIT || options.keep(thread)),
    canToggle: true,
  };
}
