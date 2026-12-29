import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

interface MoveThreadToProjectRequest {
  readonly threadRef: ScopedThreadRef;
  /** Keys the dialog, so each opening starts from the thread's own state. */
  readonly session: number;
}

export const useMoveThreadToProjectRequest = create<{
  request: MoveThreadToProjectRequest | null;
}>(() => ({ request: null }));

let session = 0;

/** The thread menu and the command palette both close as they run, so one host renders the dialog. */
export function openMoveThreadToProject(threadRef: ScopedThreadRef): void {
  session += 1;
  useMoveThreadToProjectRequest.setState({ request: { threadRef, session } });
}

export function closeMoveThreadToProject(): void {
  useMoveThreadToProjectRequest.setState({ request: null });
}
