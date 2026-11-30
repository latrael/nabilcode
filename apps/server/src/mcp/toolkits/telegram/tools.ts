import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TelegramBridge from "../../../telegram/TelegramBridge.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const TelegramSendTool = Tool.make("t3_telegram_send", {
  description:
    "Message the user on Telegram, for something worth their attention away from the computer: a long task finished or failed, or you need them. Keep it brief, plain text. Not for routine progress.",
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  success: Schema.Struct({
    sent: Schema.Boolean,
    /** Why it was not sent, such as the owner's quiet hours. */
    reason: Schema.optionalKey(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TelegramBridge.TelegramBridge,
  ],
})
  .annotate(Tool.Title, "Message the user on Telegram")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const TelegramToolkit = Toolkit.make(TelegramSendTool);
