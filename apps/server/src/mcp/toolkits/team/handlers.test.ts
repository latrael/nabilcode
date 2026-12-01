import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ProviderRegistry } from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as TeamLedger from "../../../team/TeamLedger.ts";
import * as TeamService from "../../../team/TeamService.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as UsageAwareness from "../../../usage/UsageAwareness.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as TeamHandlers from "./handlers.ts";
import { TeamToolkit } from "./tools.ts";

const checkedAt = "2026-09-03T11:00:00.000Z";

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

const snapshot = {
  teamThreadId: ThreadId.make("thread:team"),
  needsYou: [],
  inFlight: [],
  recentlyDone: [],
  recentDecisions: [],
};

const target = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

it.effect("shows each member's target now, its fallback, and its usage", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-09-03T12:00:00.000Z"));
    const toolkit = yield* TeamToolkit;
    const result = yield* toolkit.handle("t3_team_roster", {}).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
    expect(result).toEqual({
      reservePercent: 85,
      members: [
        {
          id: "lead",
          label: "Lead",
          role: "lead",
          unattended: false,
          instructions: "Plans and hands work out.",
          target: { instanceId: "claude", model: "opus" },
          windows: [],
        },
        {
          id: "builder",
          label: "Builder",
          role: "builder",
          unattended: true,
          instructions: "",
          target: {
            instanceId: "antigravity",
            model: "gemini-4-neon",
            fellBackFrom: { instanceId: "codex", model: "gpt-6.1-sol" },
          },
          windows: [],
        },
        {
          id: "research",
          label: "Research",
          role: "research",
          unattended: false,
          instructions: "",
          nextResetAt: "2026-09-03T14:10:00.000Z",
          windows: [
            {
              label: "Session",
              usedPercent: 90,
              resetsAt: "2026-09-03T14:10:00.000Z",
              resetsIn: "2h 10m",
            },
          ],
        },
      ],
    });
    const ledger = yield* toolkit.handle("t3_team_ledger", {}).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
    expect(ledger).toEqual(snapshot);
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(TeamHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:team"),
              requestNamespace: "provider:team",
              thread: undefined,
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            Layer.mock(TeamLedger.TeamLedger)({ ledger: Effect.succeed(snapshot) }),
            TeamService.layer.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  Layer.mock(PeerLinks.PeerLinks)({}),
                  Layer.mock(ServerEnvironment.ServerEnvironment)({
                    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:team")),
                  }),
                  ServerSettings.ServerSettingsService.layerTest({
                    team: {
                      members: [
                        {
                          id: "lead",
                          label: "Lead",
                          role: "lead",
                          instructions: "Plans and hands work out.",
                          chain: [target("claude", "opus")],
                          unattended: false,
                        },
                        {
                          id: "builder",
                          label: "Builder",
                          role: "builder",
                          instructions: "",
                          chain: [
                            target("codex", "gpt-6.1-sol"),
                            target("antigravity", "gemini-4-neon"),
                          ],
                          unattended: true,
                        },
                        {
                          id: "research",
                          label: "Research",
                          role: "research",
                          instructions: "",
                          chain: [target("codex2", "gpt-6.1-sol")],
                          unattended: false,
                        },
                      ],
                    },
                  }),
                  UsageAwareness.layer,
                ),
              ),
              Layer.provide(
                Layer.mock(ProviderRegistry)({
                  getProviders: Effect.succeed([
                    provider("claude", "claudeAgent"),
                    provider("codex", "codex", {
                      usageLimits: {
                        checkedAt,
                        windows: [
                          {
                            id: "primary",
                            kind: "session",
                            label: "Session",
                            usedPercent: 86,
                            resetsAt: "2026-09-03T14:10:00.000Z",
                          },
                        ],
                      },
                    }),
                    provider("antigravity", "antigravity"),
                    provider("codex2", "codex", {
                      usageLimits: {
                        checkedAt,
                        windows: [
                          {
                            id: "primary",
                            kind: "session",
                            label: "Session",
                            usedPercent: 90,
                            resetsAt: "2026-09-03T14:10:00.000Z",
                          },
                        ],
                      },
                    }),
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
