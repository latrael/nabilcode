import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId, type TeamMember } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageAwareness from "../usage/UsageAwareness.ts";
import * as TeamService from "./TeamService.ts";

const target = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const members: ReadonlyArray<TeamMember> = [
  {
    id: "lead",
    label: "Lead",
    role: "lead",
    instructions: "",
    chain: [target("claudeAgent", "opus")],
    unattended: false,
  },
  {
    id: "builder",
    label: "Builder",
    role: "builder",
    instructions: "",
    chain: [target("codex", "gpt-6.1-sol")],
    unattended: true,
  },
];

const layer = TeamService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ServerSettings.ServerSettingsService.layerTest({
        team: { threadId: "thread:team", members: [...members] },
      } as never),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(UsageAwareness.UsageAwareness)({ instances: Effect.succeed([]) }),
      Layer.mock(PeerLinks.PeerLinks)({ enabled: Effect.succeed(false) }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:team")),
      }),
    ),
  ),
);

it.effect("primes only a session running the Lead's model in the Team thread", () =>
  Effect.gen(function* () {
    const team = yield* TeamService.TeamService;
    const prime = (thread: string, instance: string) =>
      team.priming(ThreadId.make(thread), ProviderInstanceId.make(instance));
    expect(yield* prime("thread:team", "claudeAgent")).toContain("You are the Team Lead");
    // An @mentioned member runs its own model there and must not read that it is the Lead.
    expect(yield* prime("thread:team", "codex")).toBeUndefined();
    expect(yield* prime("thread:other", "claudeAgent")).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);
