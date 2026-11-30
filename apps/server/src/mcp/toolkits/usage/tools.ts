import { OrchestratorMcpEnvironmentTarget, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as UsageAwareness from "../../../usage/UsageAwareness.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const UsageReadTool = Tool.make("t3_usage_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, UsageAwareness.UsageAwareness],
  description:
    "Read every enabled provider's usage limits: percent used per window, when it resets, and which models it covers. Check before handing off work to pick an agent with room. No windows means unknown, not empty.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({ providers: Schema.Array(UsageAwareness.ProviderInstanceUsage) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const UsageToolkit = Toolkit.make(UsageReadTool);
