import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSuggestedTeam,
  teamHandleProblem,
  uniqueTeamHandle,
  validateTeam,
} from "./TeamSettings.logic";

const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const member = (id: string, role: "lead" | "builder", chain = [selection]) => ({
  id,
  role,
  chain,
});

describe("validateTeam", () => {
  it.each([
    ["a single lead", [member("lead", "lead")], []],
    ["no lead", [member("builder", "builder")], [{ kind: "lead-count", count: 0 }]],
    ["two leads", [member("a", "lead"), member("b", "lead")], [{ kind: "lead-count", count: 2 }]],
    [
      "a repeated handle",
      [member("lead", "lead"), member("lead", "builder")],
      [{ kind: "handle-duplicate", memberId: "lead" }],
    ],
    [
      "a malformed handle",
      [member("Lead!", "lead")],
      [{ kind: "handle-invalid", memberId: "Lead!" }],
    ],
    [
      "an empty chain",
      [{ id: "lead", role: "lead" as const, chain: [] as never }],
      [{ kind: "chain-empty", memberId: "lead" }],
    ],
  ])("%s", (_name, members, issues) => {
    expect(validateTeam(members)).toEqual(issues);
  });
});

describe("handles", () => {
  it("makes a unique lowercase handle", () => {
    expect(uniqueTeamHandle("Builder", [])).toBe("builder");
    expect(uniqueTeamHandle("Builder", ["builder", "builder-2"])).toBe("builder-3");
    expect(uniqueTeamHandle("  ", [])).toBe("member");
  });

  it("rejects a malformed or another member's handle but keeps a member's own", () => {
    const members = [{ id: "lead" }, { id: "builder" }];
    expect(teamHandleProblem("Lead", "lead", members)).toBe("invalid");
    expect(teamHandleProblem("builder", "lead", members)).toBe("duplicate");
    expect(teamHandleProblem("lead", "lead", members)).toBeNull();
    expect(teamHandleProblem("scout", "lead", members)).toBeNull();
  });
});

describe("buildSuggestedTeam", () => {
  const model = (slug: string, extra: Partial<ServerProviderModel> = {}): ServerProviderModel => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: { optionDescriptors: [] },
    ...extra,
  });
  const provider = (
    instanceId: string,
    driver: string,
    models: ServerProviderModel[],
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models,
    slashCommands: [],
    skills: [],
    ...overrides,
  });
  const neon = model("gemini-4-neon", {
    capabilities: {
      optionDescriptors: [
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  });
  const all = [
    provider("claude", "claudeAgent", [model("sonnet"), model("claude-opus-5")]),
    provider("codex", "codex", [model("gpt-a"), model("gpt-b", { isDefault: true })]),
    provider("agy", "antigravity", [model("gemini-4-argon", { isDefault: true }), neon]),
  ];

  it("resolves instances and models from the connected providers", () => {
    const { members, missing } = buildSuggestedTeam(all);
    expect(missing).toEqual([]);
    expect(members.map((entry) => [entry.id, entry.chain.map((item) => item.model)])).toEqual([
      ["lead", ["claude-opus-5"]],
      ["builder", ["gpt-b", "gemini-4-neon"]],
      ["research", ["gemini-4-argon"]],
      ["runner", ["gemini-4-argon"]],
    ]);
    expect(members[1]?.chain[1]?.options).toEqual([{ id: "thought_level", value: "high" }]);
    expect(members.find((entry) => entry.id === "runner")?.unattended).toBe(true);
    expect(validateTeam(members)).toEqual([]);
  });

  it("leaves out what is unavailable and says so", () => {
    const { members, missing } = buildSuggestedTeam([
      all[0]!,
      provider("agy", "antigravity", [neon], { enabled: false }),
    ]);
    expect(missing).toEqual(["Codex", "Antigravity Gemini 4 Neon", "Antigravity Gemini"]);
    expect(members.map((entry) => entry.id)).toEqual(["lead"]);
  });

  it("prefers available local OpenCode models for the Runner with Gemini as fallback", () => {
    const ollama = '["ollama","qwen3:8b"]';
    const lmStudio = "lmstudio/qwen/qwen3";
    const pc = EnvironmentId.make("pc");
    const { members } = buildSuggestedTeam(
      [
        ...all,
        provider("opencode", "acpRegistry", [
          model("ollama/qwen3:cloud", { isDefault: true }),
          model(ollama),
        ]),
        provider("opencode-disabled", "acpRegistry", [model("ollama/other")], { enabled: false }),
      ],
      [{ environmentId: pc, providers: [provider("opencode", "acpRegistry", [model(lmStudio)])] }],
    );
    expect(members.find((member) => member.role === "runner")?.chain).toEqual([
      { instanceId: "opencode", model: ollama },
      { instanceId: "opencode", model: lmStudio, environmentId: pc },
      { instanceId: "agy", model: "gemini-4-argon" },
    ]);
    expect(members.find((member) => member.role === "research")?.chain).toEqual([
      { instanceId: "agy", model: "gemini-4-argon" },
    ]);
    expect(
      buildSuggestedTeam([provider("opencode", "acpRegistry", [model(ollama)])]).members.map(
        (member) => member.role,
      ),
    ).toEqual(["runner"]);
  });
});
