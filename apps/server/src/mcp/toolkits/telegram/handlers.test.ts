import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TelegramBridge from "../../../telegram/TelegramBridge.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as TelegramHandlers from "./handlers.ts";
import { TelegramToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:telegram");

it.effect("sends the text through the bridge and returns its refusal to the agent", () =>
  Effect.gen(function* () {
    const sent: Array<string> = [];
    const layerDependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:telegram"),
        requestNamespace: "provider:telegram",
        thread: {
          threadId,
          providerSessionId: "provider:telegram",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
      }),
      Layer.mock(TelegramBridge.TelegramBridge)({
        notify: (text) =>
          text === "while off"
            ? Effect.fail(new TelegramBridge.TelegramNotifyError({ reason: "off" }))
            : Effect.sync(() => sent.push(text)),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* TelegramToolkit;
      const call = (text: string) =>
        toolkit.handle("t3_telegram_send", { text }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );

      expect(yield* call("The migration finished.")).toEqual({ sent: true });
      expect(sent).toEqual(["The migration finished."]);
      expect(yield* call("while off")).toMatchObject({
        code: "invalid_request",
        message: "Telegram is off. The owner can turn it on in Settings → Telegram.",
      });
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(TelegramHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);
