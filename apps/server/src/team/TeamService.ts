import {
  ProviderInstanceId,
  type ServerSettingsError,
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
      /** Set when an earlier chain entry was skipped. */
      fellBackFrom: Schema.optionalKey(
        Schema.Struct({ instanceId: ProviderInstanceId, model: Schema.String }),
      ),
    }),
  ),
  /** When every target is out, the earliest known reset. */
  nextResetAt: Schema.optionalKey(Schema.String),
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
    const target =
      member.target === undefined
        ? `no model left${member.nextResetAt === undefined ? "" : ` until ${member.nextResetAt}`}`
        : `${member.target.instanceId} ${member.target.model}${member.target.fellBackFrom === undefined ? "" : ` (fallback)`}`;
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

export class TeamService extends Context.Service<
  TeamService,
  {
    /** Every member with the target it would get now at the reserve threshold. */
    readonly roster: Effect.Effect<TeamRoster, ServerSettingsError>;
    /** The Lead's first-turn priming when `threadId` is the Team thread. */
    readonly priming: (threadId: ThreadId) => Effect.Effect<string | undefined>;
  }
>()("t3/team/TeamService") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const usage = yield* UsageAwareness.UsageAwareness;

  const roster = Effect.gen(function* () {
    const { team } = yield* settings.getSettings;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const providers = yield* registry.getProviders;
    const instances = yield* usage.instances;
    const members = team.members.map((member): TeamRosterMember => {
      const selected = selectTeamTarget(member, providers, now, {
        thresholdPercent: team.reservePercent,
      });
      // With no target the first choice's windows show why.
      const shown = selected.type === "selected" ? selected.selection : member.chain[0];
      const windows =
        instances
          .find((instance) => instance.instanceId === shown.instanceId)
          ?.windows.filter(
            (window) => window.models === undefined || window.models.includes(shown.model),
          ) ?? [];
      const summary = member.instructions.trim();
      return {
        id: member.id,
        label: member.label,
        role: member.role,
        unattended: member.unattended,
        instructions:
          summary.length > INSTRUCTIONS_SUMMARY_LENGTH
            ? `${summary.slice(0, INSTRUCTIONS_SUMMARY_LENGTH)}...`
            : summary,
        ...(selected.type === "selected"
          ? {
              target: {
                instanceId: selected.selection.instanceId,
                model: selected.selection.model,
                ...(selected.fellBackFrom === undefined
                  ? {}
                  : {
                      fellBackFrom: {
                        instanceId: selected.fellBackFrom.instanceId,
                        model: selected.fellBackFrom.model,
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

  const priming = Effect.fn("TeamService.priming")(function* (threadId: ThreadId) {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (Option.isNone(current) || current.value.team.threadId !== threadId) return undefined;
    const team = yield* roster.pipe(Effect.option);
    return Option.isNone(team) ? undefined : buildLeadPriming(team.value);
  });

  return TeamService.of({ roster, priming });
});

export const layer = Layer.effect(TeamService, make);
