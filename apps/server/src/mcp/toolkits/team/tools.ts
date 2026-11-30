import { OrchestratorMcpEnvironmentTarget, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as TeamService from "../../../team/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TeamRosterTool = Tool.make("t3_team_roster", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, TeamService.TeamService],
  description:
    "List the team's members: role, what each is for, the model each would get right now, and that account's usage. A target marked fellBackFrom stands in for the first choice, which is at the reserve. No target means every choice is out until nextResetAt.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: TeamService.TeamRoster,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const TeamToolkit = Toolkit.make(TeamRosterTool);
