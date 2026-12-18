export const DEFAULT_COMPOSER_PLACEHOLDER = "Ask anything, or describe what to build…";

export function composerPlaceholder(noteMode: boolean): string {
  return noteMode
    ? "Write a note for yourself. No model will reply."
    : DEFAULT_COMPOSER_PLACEHOLDER;
}
