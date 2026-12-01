import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AutonomyPolicy from "../autonomy/AutonomyPolicy.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * The policy a handler layer was built with. Optional so toolkits build in tests without it;
 * a gated tool without one refuses rather than acting unasked.
 */
export const autonomyPolicy = Effect.serviceOption(AutonomyPolicy.AutonomyPolicy);

/** Waits for the owner before an MCP tool does something approval-gated for its caller. */
export const askOwner = Effect.fn("McpAutonomyGate.askOwner")(function* (
  policy: Option.Option<AutonomyPolicy.AutonomyPolicy["Service"]>,
  scope: McpInvocationContext.McpInvocationScope,
  action: Pick<AutonomyPolicy.GatedAction, "kind" | "summary" | "target">,
) {
  if (Option.isNone(policy)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This action needs the owner's approval, which this environment cannot ask for.",
    });
  }
  yield* policy.value
    .requireApproval({
      ...action,
      ...(scope.thread === undefined
        ? { threadId: null }
        : {
            threadId: scope.thread.threadId,
            providerInstanceId: scope.thread.providerInstanceId,
            providerSessionId: scope.thread.providerSessionId,
          }),
    })
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: error._tag === "AutonomyAuditError" ? "orchestration_error" : "capability_denied",
            message: error.message,
          }),
      ),
    );
});
