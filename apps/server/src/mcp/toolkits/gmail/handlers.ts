import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as GmailService from "../../../gmail/GmailService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GmailToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const toFailure = (error: GmailService.SendDraftError) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "AutonomyApprovalDenied" || error._tag === "AutonomyCallerInactive"
        ? "capability_denied"
        : error._tag === "GmailError"
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(GmailToolkit, {
  t3_gmail_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      if (input.threadId !== undefined) {
        return { messages: yield* gmail.readThread(input.threadId) };
      }
      return { threads: yield* gmail.search({ query: input.query ?? "", max: input.max ?? 10 }) };
    }).pipe(Effect.mapError(toFailure)),
  ),
  t3_gmail_write: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const gmail = yield* GmailService.GmailService;
      switch (input.action) {
        case "label":
        case "archive": {
          if (input.threadId === undefined) return yield* invalid("Give the threadId to change.");
          yield* gmail.label({
            threadId: input.threadId,
            add: input.action === "archive" ? [] : (input.addLabels ?? []),
            remove: input.action === "archive" ? ["INBOX"] : (input.removeLabels ?? []),
          });
          return {};
        }
        case "draft": {
          if (input.to === undefined || input.subject === undefined || input.body === undefined) {
            return yield* invalid("A draft needs to, subject and body.");
          }
          return yield* gmail.createDraft({
            to: input.to,
            subject: input.subject,
            body: input.body,
            ...(input.cc === undefined ? {} : { cc: input.cc }),
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
          });
        }
        case "send": {
          if (input.draftId === undefined) return yield* invalid("Give the draftId to send.");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const sent = yield* gmail.sendDraft({
            draftId: input.draftId,
            caller:
              scope.thread === undefined
                ? { threadId: null }
                : {
                    threadId: scope.thread.threadId,
                    providerInstanceId: scope.thread.providerInstanceId,
                    providerSessionId: scope.thread.providerSessionId,
                  },
          });
          return { messageId: sent.messageId };
        }
      }
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "OrchestratorMcpFailure" ? error : toFailure(error),
      ),
    ),
  ),
});
