import { cn } from "~/lib/utils";
import {
  type Artifact,
  ARTIFACT_TYPE_LABELS,
  type ArtifactType,
  artifactChangeLabel,
} from "./artifacts.logic";

const BADGE_TONE: Record<ArtifactType, string> = {
  pdf: "bg-[#B44A3F]",
  html: "bg-accent-ink",
  docx: "bg-[#2F5C99]",
  xlsx: "bg-[#2E7550]",
  pptx: "bg-[#B5603A]",
  md: "bg-[#59656A]",
  mmd: "bg-[#59656A]",
  csv: "bg-[#2E7550]",
  svg: "bg-[#6A5BD0]",
  png: "bg-[#6A5BD0]",
  jpg: "bg-[#6A5BD0]",
  gif: "bg-[#6A5BD0]",
};

function ArtifactTypeBadge(props: { readonly type: ArtifactType }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid h-[38px] w-8 shrink-0 place-items-center rounded-md text-3xs font-bold tracking-wide text-white dark:text-white/95",
        BADGE_TONE[props.type],
      )}
    >
      {ARTIFACT_TYPE_LABELS[props.type]}
    </span>
  );
}

export function ArtifactCard(props: {
  readonly name: string;
  readonly type: ArtifactType;
  readonly meta: string;
  readonly onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className="flex min-w-0 max-w-full cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-surface py-2 pr-3 pl-2.5 text-left font-sans outline-none hover:border-accent-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-w-[220px]"
    >
      <ArtifactTypeBadge type={props.type} />
      <span className="min-w-0">
        <span className="block truncate text-13 font-semibold text-ink">{props.name}</span>
        <span className="block truncate text-xs text-ink-muted">{props.meta}</span>
      </span>
    </button>
  );
}

/** The cards under the reply that ended a run. */
export function ArtifactCards(props: {
  readonly artifacts: ReadonlyArray<Artifact>;
  readonly onOpen: (artifact: Artifact) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap gap-2.5" data-artifact-cards>
      {props.artifacts.map((artifact) => (
        <ArtifactCard
          key={artifact.path}
          name={artifact.name}
          type={artifact.type}
          meta={`${artifactChangeLabel(artifact.change)} · ${ARTIFACT_TYPE_LABELS[artifact.type]} · Open`}
          onOpen={() => props.onOpen(artifact)}
        />
      ))}
    </div>
  );
}
