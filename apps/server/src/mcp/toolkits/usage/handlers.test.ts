import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ProviderRegistry } from "../../../provider/ProviderRegistry.ts";
import * as UsageAwareness from "../../../usage/UsageAwareness.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as UsageHandlers from "./handlers.ts";
import { UsageToolkit } from "./tools.ts";

const checkedAt = "2026-09-03T11:00:00.000Z";
const localModel = "ollama/qwen3:8b";

const provider = (
  instanceId: string,
  driver: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

it.effect("lists live windows, unknown limits and models that have no service quota", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
    const toolkit = yield* UsageToolkit;
    const result = yield* toolkit.handle("t3_usage_read", {}).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
    expect(result).toEqual({
      providers: [
        {
          instanceId: "codex",
          provider: "codex",
          name: "Codex",
          windows: [
            {
              label: "Session",
              usedPercent: 73,
              resetsAt: "2026-09-03T14:10:00.000Z",
              resetsIn: "2h 10m",
            },
            { label: "Weekly · Opus", usedPercent: 10, models: ["opus"] },
          ],
        },
        {
          instanceId: "claude",
          provider: "claudeAgent",
          name: "claudeAgent",
          windows: [],
          notice: "Every window reset since the last check.",
        },
        {
          instanceId: "kiro",
          provider: "kiro",
          name: "kiro",
          windows: [],
          notice: "No limits reported.",
        },
        {
          instanceId: "opencode",
          provider: "acpRegistry",
          name: "acpRegistry",
          windows: [],
          unlimitedModels: [localModel],
          notice: "Local models have no service quota.",
        },
      ],
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(UsageHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:usage"),
              requestNamespace: "provider:usage",
              thread: undefined,
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            UsageAwareness.layer.pipe(
              Layer.provide(
                Layer.mock(ProviderRegistry)({
                  getProviders: Effect.succeed([
                    provider("codex", "codex", {
                      displayName: "Codex",
                      usageLimits: {
                        checkedAt,
                        windows: [
                          {
                            id: "primary",
                            kind: "session",
                            label: "Session",
                            usedPercent: 72.6,
                            resetsAt: "2026-09-03T14:10:00.000Z",
                          },
                          {
                            id: "opus",
                            kind: "weekly",
                            label: "Weekly · Opus",
                            usedPercent: 10,
                            modelIds: ["opus"],
                          },
                        ],
                      },
                    }),
                    provider("claude", "claudeAgent", {
                      usageLimits: {
                        checkedAt,
                        windows: [
                          {
                            id: "five_hour",
                            kind: "session",
                            label: "Session",
                            usedPercent: 100,
                            resetsAt: "2026-09-03T11:30:00.000Z",
                          },
                        ],
                      },
                    }),
                    provider("kiro", "kiro"),
                    provider("opencode", "acpRegistry", {
                      models: [
                        { slug: localModel, name: "Qwen", isCustom: false, capabilities: null },
                      ],
                      usageLimits: {
                        checkedAt,
                        windows: [
                          { id: "account", kind: "weekly", label: "Week", usedPercent: 100 },
                        ],
                      },
                    }),
                    provider("grok", "grok", { enabled: false }),
                  ]),
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  ),
);
