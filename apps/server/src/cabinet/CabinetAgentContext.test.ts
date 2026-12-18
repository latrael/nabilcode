import { assert, it } from "@effect/vitest";
import {
  CabinetUnavailableError,
  type CabinetState,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as CabinetAgentContext from "./CabinetAgentContext.ts";
import * as CabinetService from "./CabinetService.ts";

const linked = ProjectId.make("project-linked");
const unlinked = ProjectId.make("project-unlinked");
const threadId = ThreadId.make("thread-cabinet");

function setup(
  state: CabinetState,
  cabinet: { readonly enabled?: boolean; readonly includeProfile?: boolean } = {},
  mcp: {
    readonly tools?: ReadonlyArray<string>;
    readonly profile?: Effect.Effect<string | undefined, CabinetUnavailableError>;
  } = {},
) {
  const probes: Array<string> = [];
  const toolListings: Array<number> = [];
  const layer = CabinetAgentContext.layer.pipe(
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        cabinet: {
          enabled: true,
          baseUrl: "http://cabinet.test",
          agentToken: "cab_agent",
          ...cabinet,
        },
        projectSettingsOverrides: { [linked]: { cabinetProjectRef: "reading-corner" } },
      }),
    ),
    Layer.provide(
      Layer.mock(CabinetService.CabinetService)({
        testConnection: (input) =>
          Effect.sync(() => {
            probes.push(input.baseUrl ?? "");
            return { state, baseUrl: input.baseUrl ?? "" };
          }),
        listMcpTools: Effect.sync(() => {
          toolListings.push(1);
          return mcp.tools ?? ["search", "get_profile"];
        }),
        getProfile: mcp.profile ?? Effect.succeed("Prefers small, simple tools."),
      }),
    ),
    Layer.provide(
      Layer.mock(SecretResolver.SecretResolver)({
        read: (references) => Effect.succeed(references.map(() => "")),
        label: () => Effect.succeed("Vault"),
      }),
    ),
  );
  return { probes, toolListings, layer };
}

it.effect("gives a thread Cabinet's tools and the profile from one cached probe", () => {
  const { probes, toolListings, layer } = setup("connected");
  return Effect.gen(function* () {
    const context = yield* CabinetAgentContext.CabinetAgentContext;
    const servers = yield* context.mcpServers({ threadId, projectId: linked, agent: "claude" });
    assert.deepEqual(servers, [
      {
        transport: "http",
        name: "cabinet",
        url: "http://cabinet.test/mcp",
        headers: {
          Authorization: "Bearer cab_agent",
          "X-Cabinet-Thread": threadId,
          "X-Cabinet-Project": "reading-corner",
        },
      },
    ]);
    assert.lengthOf(
      yield* context.mcpServers({ threadId, projectId: unlinked, agent: "codex" }),
      1,
    );
    const expected = "## About the user (from Cabinet)\nPrefers small, simple tools.";
    assert.equal(yield* context.firstTurnPriming(), expected);
    assert.equal(yield* context.firstTurnPriming(), expected);
    assert.deepEqual(probes, ["http://cabinet.test"]);
    assert.lengthOf(toolListings, 1);
  }).pipe(Effect.provide(layer));
});

it.effect("injects nothing without the get_profile tool, a profile, or the setting", () => {
  const cases = [
    setup("connected", {}, { tools: ["search"] }),
    setup("connected", {}, { profile: Effect.succeed("  ") }),
    setup(
      "connected",
      {},
      { profile: Effect.fail(new CabinetUnavailableError({ cause: new Error("down") })) },
    ),
    setup("connected", { includeProfile: false }),
  ];
  return Effect.forEach(cases, ({ layer }) =>
    Effect.gen(function* () {
      const context = yield* CabinetAgentContext.CabinetAgentContext;
      assert.isUndefined(yield* context.firstTurnPriming());
    }).pipe(Effect.provide(layer)),
  );
});

it.effect("skips tools and priming while Cabinet is unreachable", () => {
  const { layer } = setup("disconnected");
  return Effect.gen(function* () {
    const context = yield* CabinetAgentContext.CabinetAgentContext;
    assert.deepEqual(
      yield* context.mcpServers({ threadId, projectId: linked, agent: "claude" }),
      [],
    );
    assert.isUndefined(yield* context.firstTurnPriming());
  }).pipe(Effect.provide(layer));
});

it.effect("does not probe while Cabinet is off", () => {
  const { probes, layer } = setup("connected", { enabled: false });
  return Effect.gen(function* () {
    const context = yield* CabinetAgentContext.CabinetAgentContext;
    assert.deepEqual(
      yield* context.mcpServers({ threadId, projectId: linked, agent: "claude" }),
      [],
    );
    assert.isUndefined(yield* context.firstTurnPriming());
    assert.deepEqual(probes, []);
  }).pipe(Effect.provide(layer));
});
