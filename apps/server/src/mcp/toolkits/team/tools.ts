import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  TeamLedgerSnapshot,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStoreV2 from "../../../orchestration-v2/ProjectionStore.ts";
import * as TeamHandoffService from "../../../team/TeamHandoffService.ts";
import * as TeamLedger from "../../../team/TeamLedger.ts";
import * as TeamService from "../../../team/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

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

const TeamAssignTool = Tool.make("t3_team_assign", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TeamHandoffService.TeamHandoffService,
  ],
  description:
    "Team Lead and project leads only: give members tasks by handle, optionally in another projectId; asProjectLead makes the lead member run a team there. Each runs on the member's current model and its result wakes you, so end your turn after assigning. Reuse clientRequestId to retry. task_status and task_cancel take each taskId.",
  parameters: TeamHandoffService.TeamAssignInput,
  success: TeamHandoffService.TeamAssignResult,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const TeamLedgerTool = Tool.make("t3_team_ledger", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, TeamLedger.TeamLedger],
  description: "Read team approvals, active tasks, recent results and decisions.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: TeamLedgerSnapshot,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const TeamTaskTool = Tool.make("t3_team_task", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TeamHandoffService.TeamHandoffService,
    OrchestratorMcpService.OrchestratorMcpService,
    ProjectionStoreV2.ProjectionStoreV2,
  ],
  description:
    "Team leads only. Use taskId to cancel, reopen (optional follow-up text), or reassign (member handle). Use decision with text to note it in Team. Reuse clientRequestId on retry.",
  parameters: TeamHandoffService.TeamTaskInput,
  success: TeamHandoffService.TeamTaskResult,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const TeamToolkit = Toolkit.make(
  TeamRosterTool,
  TeamAssignTool,
  TeamLedgerTool,
  TeamTaskTool,
);
