import {
  isProviderAvailable,
  type EnvironmentId,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
  type TeamMember,
  type TeamMemberRole,
  type TeamTarget,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { isLocalRunnerModel } from "@t3tools/shared/usageLimits";

const TEAM_HANDLE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export type TeamIssue =
  | { readonly kind: "handle-invalid"; readonly memberId: string }
  | { readonly kind: "handle-duplicate"; readonly memberId: string }
  | { readonly kind: "chain-empty"; readonly memberId: string }
  | { readonly kind: "lead-count"; readonly count: number };

/** What stops the roster from working: bad or repeated handles, an empty chain outside an external member, not exactly one Lead. */
export function validateTeam(
  members: ReadonlyArray<
    Pick<TeamMember, "id" | "role"> & { readonly chain: ReadonlyArray<unknown> }
  >,
): ReadonlyArray<TeamIssue> {
  const issues: TeamIssue[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    if (!TEAM_HANDLE_PATTERN.test(member.id)) {
      issues.push({ kind: "handle-invalid", memberId: member.id });
    } else if (seen.has(member.id)) {
      issues.push({ kind: "handle-duplicate", memberId: member.id });
    }
    seen.add(member.id);
    if (member.chain.length === 0 && member.role !== "external") {
      issues.push({ kind: "chain-empty", memberId: member.id });
    }
  }
  const leads = members.filter((member) => member.role === "lead").length;
  if (leads !== 1) issues.push({ kind: "lead-count", count: leads });
  return issues;
}

/** A handle for `base` that no member in `taken` has, such as `builder` then `builder-2`. */
export function uniqueTeamHandle(base: string, taken: ReadonlyArray<string>): string {
  const stem =
    base
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z]+/, "")
      .replace(/-+$/, "")
      .slice(0, 28) || "member";
  if (!taken.includes(stem)) return stem;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${stem}-${suffix}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

/** Whether `handle` can name `memberId`: well formed and not another member's. */
export function teamHandleProblem(
  handle: string,
  memberId: string,
  members: ReadonlyArray<Pick<TeamMember, "id">>,
): "invalid" | "duplicate" | null {
  if (!TEAM_HANDLE_PATTERN.test(handle)) return "invalid";
  return members.some((member) => member.id === handle && member.id !== memberId)
    ? "duplicate"
    : null;
}

export const TEAM_ROLE_LABELS: Readonly<Record<TeamMemberRole, string>> = {
  lead: "Lead",
  builder: "Builder",
  research: "Research",
  runner: "Runner",
  external: "External (email)",
};

const REASONING_OPTION_ID = /effort|thought|thinking|reasoning/i;

function reasoningDescriptor(model: ServerProviderModel) {
  return model.capabilities?.optionDescriptors?.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || REASONING_OPTION_ID.test(descriptor.id)),
  );
}

function highEffort(model: ServerProviderModel): ModelSelection["options"] {
  const descriptor = reasoningDescriptor(model);
  const high = descriptor?.options.find(
    (option) => /^high$/i.test(option.id) || /^high$/i.test(option.label),
  );
  return descriptor && high ? [{ id: descriptor.id, value: high.id }] : undefined;
}

function usable(provider: ServerProvider) {
  return (
    provider.enabled &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    isProviderAvailable(provider)
  );
}

export interface SuggestedTeam {
  readonly members: ReadonlyArray<TeamMember>;
  /** Suggested targets that could not be found, to tell the user. */
  readonly missing: ReadonlyArray<string>;
}

/**
 * The starting roster uses local OpenCode models for the Runner, with Gemini as a fallback.
 */
export function buildSuggestedTeam(
  providers: ReadonlyArray<ServerProvider>,
  linkedProviders: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly providers: ReadonlyArray<ServerProvider>;
  }> = [],
): SuggestedTeam {
  const missing: string[] = [];
  const pick = (
    driver: string,
    label: string,
    choose: (models: ReadonlyArray<ServerProviderModel>) => ServerProviderModel | undefined,
    options: (model: ServerProviderModel) => ModelSelection["options"] = () => undefined,
  ): ModelSelection | null => {
    for (const provider of providers) {
      if (provider.driver !== driver || !usable(provider)) continue;
      const model = choose(provider.models);
      if (model) return createModelSelection(provider.instanceId, model.slug, options(model));
    }
    missing.push(label);
    return null;
  };
  const defaultOrFirst = (models: ReadonlyArray<ServerProviderModel>) =>
    models.find((model) => model.isDefault) ?? models[0];

  const opus = pick("claudeAgent", "Claude Opus", (models) =>
    models.find((model) => /opus/i.test(model.slug)),
  );
  const codex = pick("codex", "Codex", defaultOrFirst);
  const neon = pick(
    "antigravity",
    "Antigravity Gemini 4 Neon",
    (models) => models.find((model) => /gemini-4-neon/i.test(model.slug)),
    highEffort,
  );
  const gemini = pick("antigravity", "Antigravity Gemini", (models) => {
    const gemini = models.filter((model) => /^gemini-/i.test(model.slug));
    return gemini.find((model) => model.isDefault) ?? gemini[0];
  });
  const localRunners = (providers: ReadonlyArray<ServerProvider>, environmentId?: EnvironmentId) =>
    providers.filter(usable).flatMap((provider) => {
      const local = provider.models.filter((model) =>
        isLocalRunnerModel(provider.driver, model.slug),
      );
      const model = defaultOrFirst(local);
      return model
        ? [
            {
              ...createModelSelection(provider.instanceId, model.slug),
              ...(environmentId === undefined ? {} : { environmentId }),
            },
          ]
        : [];
    });

  const chain = (...selections: ReadonlyArray<ModelSelection | null>) =>
    selections.filter((selection): selection is ModelSelection => selection !== null);
  const build = (
    member: Omit<TeamMember, "chain">,
    selections: ReadonlyArray<TeamTarget>,
  ): TeamMember[] => {
    const [first, ...rest] = selections;
    return first ? [{ ...member, chain: [first, ...rest] }] : [];
  };
  const members = [
    ...build(
      {
        id: "lead",
        label: "Lead",
        role: "lead",
        instructions: "Plan the work, hand it out to the team, and check what comes back.",
        unattended: false,
      },
      chain(opus),
    ),
    ...build(
      {
        id: "builder",
        label: "Builder",
        role: "builder",
        instructions: "Implement the task you are given, run the checks, and report what changed.",
        unattended: false,
      },
      chain(codex, neon),
    ),
    ...build(
      {
        id: "research",
        label: "Research",
        role: "research",
        instructions: "Look things up and read code. Report findings; do not change files.",
        unattended: false,
      },
      chain(gemini),
    ),
    ...build(
      {
        id: "runner",
        label: "Runner",
        role: "runner",
        instructions: "Do routine and scheduled work without supervision, and report briefly.",
        unattended: true,
      },
      [
        ...localRunners(providers),
        ...linkedProviders.flatMap(({ environmentId, providers }) =>
          localRunners(providers, environmentId),
        ),
        ...chain(gemini),
      ],
    ),
  ];
  return { members, missing: [...new Set(missing)] };
}
