import type { ModelSelection, ServerProvider, TeamSettings } from "@t3tools/contracts";
import type { PromptTeamMember } from "@t3tools/client-runtime/composer-model-mentions";
import { teamMemberUsage, type TeamMemberUsage } from "@t3tools/shared/usageLimits";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { getDisplayModelName } from "./providerIconUtils";

/**
 * The time the usage numbers describe: the newest provider check. Reading the wall clock in
 * render would make the strip depend on when React happens to render.
 */
export function providersObservedAt(providers: ReadonlyArray<ServerProvider>): number {
  let latest = 0;
  for (const provider of providers) {
    latest = Math.max(
      latest,
      Date.parse(provider.usageLimits?.checkedAt ?? provider.checkedAt) || 0,
    );
  }
  return latest;
}

export interface TeamThreadContext {
  readonly usage: ReadonlyArray<TeamMemberUsage>;
  /** What an @mention resolves against: each member's target when the user picks it directly. */
  readonly promptMembers: ReadonlyArray<PromptTeamMember>;
  /** Where a message with no @ goes, or null when the roster has no Lead. */
  readonly leadSelection: ModelSelection | null;
}

/** The Team thread's view of the roster, or null in any other thread. */
export function deriveTeamThread(
  team: Pick<TeamSettings, "threadId" | "reservePercent" | "members">,
  threadId: string | null,
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): TeamThreadContext | null {
  if (threadId === null || team.threadId === "" || team.threadId !== threadId) return null;
  if (team.members.length === 0) return null;
  const usage = teamMemberUsage(team, providers, now);
  const leadId = team.members.find((member) => member.role === "lead")?.id;
  const lead = usage.find((entry) => entry.memberId === leadId);
  return {
    usage,
    promptMembers: usage.map((entry) => ({
      id: entry.memberId,
      label: entry.label,
      selection: entry.direct,
    })),
    // A Lead that is out of usage still gets the message, so the provider can say so.
    leadSelection: lead === undefined ? null : (lead.direct ?? lead.shown),
  };
}

export function teamMemberStateLabel(usage: Pick<TeamMemberUsage, "state">): string {
  return usage.state === "working" ? "working" : usage.state === "reserve" ? "reserve" : "unknown";
}

export function teamMemberUsageText(usage: Pick<TeamMemberUsage, "remainingPercent">): string {
  return usage.remainingPercent === null ? "?" : `${usage.remainingPercent}%`;
}

type TeamMemberItem = Extract<ComposerCommandItem, { type: "team-member" }>;

/** Roster members for the `@` menu, ahead of models: a handle is the more specific pick. */
export function matchTeamMemberItems(input: {
  readonly usage: ReadonlyArray<TeamMemberUsage>;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly query: string;
}): TeamMemberItem[] {
  const query = input.query.trim().toLowerCase();
  const items: TeamMemberItem[] = [];
  for (const entry of input.usage) {
    if (
      query !== "" &&
      !entry.memberId.startsWith(query) &&
      !entry.label.toLowerCase().includes(query)
    ) {
      continue;
    }
    const target = entry.direct ?? entry.shown;
    const provider = input.instanceEntries.find((item) => item.instanceId === target.instanceId);
    if (provider === undefined) continue;
    const model = provider.models.find((candidate) => candidate.slug === target.model);
    const modelName = model === undefined ? target.model : getDisplayModelName(model);
    items.push({
      id: `team-member:${entry.memberId}`,
      type: "team-member",
      memberId: entry.memberId,
      instanceId: target.instanceId,
      driverKind: provider.driverKind,
      providerDisplayName: provider.displayName,
      acpRegistryAgentId: provider.acpRegistryAgentId,
      acpRegistryIconUrl: provider.acpRegistryIconUrl,
      label: `@${entry.memberId}`,
      description:
        entry.direct === null
          ? `${entry.label} · out of usage`
          : `${entry.label} · ${modelName}${entry.remainingPercent === null ? "" : ` · ${entry.remainingPercent}% left`}`,
    });
  }
  return items;
}
