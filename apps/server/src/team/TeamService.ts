import {
  EnvironmentId,
  ProviderInstanceId,
  type ServerSettingsError,
  type TeamMember,
  TeamMemberRole,
  type ThreadId,
} from "@t3tools/contracts";
import { selectTeamTarget } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { externalHandoff } from "../gmail/gmailMessages.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageAwareness from "../usage/UsageAwareness.ts";

const INSTRUCTIONS_SUMMARY_LENGTH = 160;

export const TeamRosterMember = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  role: TeamMemberRole,
  unattended: Schema.Boolean,
  instructions: Schema.String,
  /** The target the member would get right now; absent when every target is out. */
  target: Schema.optionalKey(
    Schema.Struct({
      instanceId: ProviderInstanceId,
      model: Schema.String,
      /** Set for a target on a linked environment, named by `linkedEnvironment`. */
      environmentId: Schema.optionalKey(EnvironmentId),
      /** Set when an earlier chain entry was skipped. */
      fellBackFrom: Schema.optionalKey(
        Schema.Struct({
          instanceId: ProviderInstanceId,
          model: Schema.String,
          environmentId: Schema.optionalKey(EnvironmentId),
        }),
      ),
    }),
  ),
  /** How to reach an external member, which runs outside T3. */
  handoff: Schema.optionalKey(Schema.String),
  /** When every target is out, the earliest known reset. */
  nextResetAt: Schema.optionalKey(Schema.String),
  /** The linked environment's name when the target runs there. */
  linkedEnvironment: Schema.optionalKey(Schema.String),
  /** Usage windows of the target's account that limit its model; empty means unknown. */
  windows: UsageAwareness.ProviderInstanceUsage.fields.windows,
});
export type TeamRosterMember = typeof TeamRosterMember.Type;

export const TeamRoster = Schema.Struct({
  reservePercent: Schema.Number,
  members: Schema.Array(TeamRosterMember),
});
export type TeamRoster = typeof TeamRoster.Type;

const rosterLines = (roster: TeamRoster) =>
  roster.members.map((member) => {
    if (member.handoff !== undefined) {
      return `- ${member.id} (${member.label}, external): ${member.handoff}.${member.instructions === "" ? "" : ` ${member.instructions}`}`;
    }
    const target =
      member.target === undefined
        ? `no model left${member.nextResetAt === undefined ? "" : ` until ${member.nextResetAt}`}`
        : `${member.target.instanceId} ${member.target.model}${member.linkedEnvironment === undefined ? "" : ` on ${member.linkedEnvironment}`}${member.target.fellBackFrom === undefined ? "" : ` (fallback)`}`;
    const usage = member.windows
      .map((window) => `${window.label} ${window.usedPercent}%`)
      .join(", ");
    return `- ${member.id} (${member.label}, ${member.role}): ${target}${usage === "" ? "" : `; ${usage}`}.${member.instructions === "" ? "" : ` ${member.instructions}`}`;
  });

/** First-turn text for the Lead: the roster and how to hand work out. */
const buildLeadPriming = (roster: TeamRoster) =>
  [
    "You are the Team Lead in this thread. Hand work to members with t3_team_assign; each result wakes you when it finishes, so end your turn after assigning. To run a team in one project, assign the lead member there with asProjectLead; it reports back when its members finish. t3_team_roster shows live usage.",
    "Members:",
    ...rosterLines(roster),
  ].join("\n");

/** What a project lead reads before its task: its project, the roster, and to report back. */
export const buildProjectLeadBrief = (roster: TeamRoster, projectTitle: string) =>
  [
    `You lead the team for project "${projectTitle}". Hand parts of this task to members with t3_team_assign; they run in this project and their results wake you. End your turn after assigning. When the work is done, reply with a summary for the Team Lead.`,
    "Members:",
    ...rosterLines(roster),
  ].join("\n");

interface TeamLocations {
  readonly environmentId: EnvironmentId;
  readonly reachableEnvironments: ReadonlyMap<EnvironmentId, string>;
}

export class TeamService extends Context.Service<
  TeamService,
  {
    /** Every member with the target it would get now at the reserve threshold. */
    readonly roster: Effect.Effect<TeamRoster, ServerSettingsError>;
    readonly locations: (members: ReadonlyArray<TeamMember>) => Effect.Effect<TeamLocations>;
    /**
     * The Lead's first-turn priming when `threadId` is the Team thread and the session runs a
     * model from the Lead's list, so an @mentioned member never reads that it is the Lead.
     */
    readonly priming: (
      threadId: ThreadId,
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<string | undefined>;
  }
>()("t3/team/TeamService") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const usage = yield* UsageAwareness.UsageAwareness;
  const links = yield* PeerLinks.PeerLinks;
  const environment = yield* ServerEnvironment.ServerEnvironment;

  const locations = Effect.fn("TeamService.locations")(function* (
    members: ReadonlyArray<TeamMember>,
  ) {
    const environmentId = yield* environment.getEnvironmentId;
    const named = new Set(
      members.flatMap((member) =>
        member.chain.flatMap((target) =>
          target.environmentId === undefined || target.environmentId === environmentId
            ? []
            : [target.environmentId],
        ),
      ),
    );
    const reachableEnvironments = new Map<EnvironmentId, string>();
    if (named.size > 0 && (yield* links.enabled)) {
      const available = yield* links.list.pipe(Effect.orElseSucceed(() => []));
      for (const link of available) {
        if (
          link.status === "reachable" &&
          link.access !== "read-only" &&
          named.has(link.environmentId)
        ) {
          reachableEnvironments.set(link.environmentId, link.label);
        }
      }
    }
    return { environmentId, reachableEnvironments };
  });

  const roster = Effect.gen(function* () {
    const { team, gmail } = yield* settings.getSettings;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const providers = yield* registry.getProviders;
    const instances = yield* usage.instances;
    const locationOptions = yield* locations(team.members);
    const members = team.members.map((member): TeamRosterMember => {
      const summary = member.instructions.trim();
      const instructions =
        summary.length > INSTRUCTIONS_SUMMARY_LENGTH
          ? `${summary.slice(0, INSTRUCTIONS_SUMMARY_LENGTH)}...`
          : summary;
      const first = member.chain[0];
      if (first === undefined) {
        return {
          id: member.id,
          label: member.label,
          role: member.role,
          unattended: member.unattended,
          instructions,
          handoff: externalHandoff(member.id, gmail.account),
          windows: [],
        };
      }
      const selected = selectTeamTarget(member, providers, now, {
        thresholdPercent: team.reservePercent,
        ...locationOptions,
      });
      // With no target the first choice's windows show why.
      const shown = selected.type === "unavailable" ? first : selected.selection;
      const instance = instances.find((entry) => entry.instanceId === shown.instanceId);
      const windows =
        (shown.environmentId !== undefined &&
          shown.environmentId !== locationOptions.environmentId) ||
        instance?.unlimitedModels?.includes(shown.model)
          ? []
          : (instance?.windows.filter(
              (window) => window.models === undefined || window.models.includes(shown.model),
            ) ?? []);
      return {
        id: member.id,
        label: member.label,
        role: member.role,
        unattended: member.unattended,
        instructions,
        ...(selected.type !== "unavailable"
          ? {
              ...(selected.type === "linked" ? { linkedEnvironment: selected.label } : {}),
              target: {
                instanceId: selected.selection.instanceId,
                model: selected.selection.model,
                ...(selected.type === "linked"
                  ? { environmentId: selected.selection.environmentId }
                  : {}),
                ...(selected.fellBackFrom === undefined
                  ? {}
                  : {
                      fellBackFrom: {
                        instanceId: selected.fellBackFrom.instanceId,
                        model: selected.fellBackFrom.model,
                        ...(selected.fellBackFrom.environmentId === undefined
                          ? {}
                          : { environmentId: selected.fellBackFrom.environmentId }),
                      },
                    }),
              },
            }
          : selected.nextResetAt === undefined
            ? {}
            : { nextResetAt: selected.nextResetAt }),
        windows,
      };
    });
    return { reservePercent: team.reservePercent, members };
  }).pipe(Effect.withSpan("TeamService.roster"));

  const priming = Effect.fn("TeamService.priming")(function* (
    threadId: ThreadId,
    instanceId: ProviderInstanceId,
  ) {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (Option.isNone(current) || current.value.team.threadId !== threadId) return undefined;
    const lead = current.value.team.members.find((member) => member.role === "lead");
    if (lead?.chain.some((target) => target.instanceId === instanceId) !== true) return undefined;
    const team = yield* roster.pipe(Effect.option);
    return Option.isNone(team) ? undefined : buildLeadPriming(team.value);
  });

  return TeamService.of({ roster, locations, priming });
});

export const layer = Layer.effect(TeamService, make);
