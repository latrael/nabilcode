import type { CabinetCaptureInput } from "@t3tools/contracts";

const TITLE_LIMIT = 80;

export function truncateCaptureTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  if (flat.length <= TITLE_LIMIT) return flat;
  return `${flat.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
}

export function buildMessageCapture(input: {
  readonly text: string;
  readonly threadTitle: string | null | undefined;
  readonly projectRef: string | undefined;
}): CabinetCaptureInput {
  const title = truncateCaptureTitle(input.threadTitle ?? "");
  return {
    kind: "note",
    text: input.text,
    via: "nabilcode",
    ...(title ? { title } : {}),
    ...(input.projectRef ? { projectId: input.projectRef } : {}),
  };
}

export function buildLinkCapture(input: {
  readonly url: string;
  readonly linkText: string | null | undefined;
  readonly projectRef: string | undefined;
}): CabinetCaptureInput {
  const linkText = truncateCaptureTitle(input.linkText ?? "");
  return {
    kind: "link",
    url: input.url,
    via: "nabilcode",
    ...(linkText && linkText !== input.url ? { title: linkText } : {}),
    ...(input.projectRef ? { projectId: input.projectRef } : {}),
  };
}
