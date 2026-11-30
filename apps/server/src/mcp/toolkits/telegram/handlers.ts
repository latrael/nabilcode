import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as TelegramBridge from "../../../telegram/TelegramBridge.ts";
import { autonomyPolicy } from "../../autonomyGate.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TelegramToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(
  TelegramToolkit,
  Effect.map(autonomyPolicy, (autonomy) => ({
    // A thread working for a linked environment reports to the same owner.
    t3_telegram_send: McpToolAccess.writes(
      ({ text }) =>
        Effect.gen(function* () {
          // Dropped, not held: a late "build finished" helps no one, and the agent hears why.
          if (Option.isSome(autonomy) && (yield* autonomy.value.quietHoursActive)) {
            return {
              sent: false,
              reason: "Not sent: the owner's quiet hours are on. Put it in your reply instead.",
            };
          }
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
  })),
);
