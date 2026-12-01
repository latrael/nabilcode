import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as TelegramBridge from "../../../telegram/TelegramBridge.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TelegramToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TelegramToolkit, {
  // A thread working for a linked environment reports to the same owner.
  t3_telegram_send: McpToolAccess.writes(
    ({ text }) =>
      Effect.gen(function* () {
        const bridge = yield* TelegramBridge.TelegramBridge;
        yield* bridge.notify(text).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: error.reason === "unavailable" ? "orchestration_error" : "invalid_request",
                message: error.message,
              }),
          ),
        );
        return { sent: true };
      }),
    { linkedCallers: "allowed" },
  ),
});
