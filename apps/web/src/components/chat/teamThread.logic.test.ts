import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type TeamMember,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { deriveTeamThread, matchTeamMemberItems, providersObservedAt } from "./teamThread.logic";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };

const provider = (instanceId: string, usedPercent?: number): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(instanceId),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-03T11:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...(usedPercent === undefined
    ? {}
    : {
        usageLimits: {
          checkedAt: "2026-09-03T11:00:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent }],
        },
      }),
});

const member = (id: string, role: TeamMember["role"], target: TeamMember["chain"][number]) => ({
  id,
  label: id.toUpperCase(),
  role,
  instructions: "",
  chain: [target] as const,
  unattended: false,
});

const team = {
  threadId: "thread:team",
  reservePercent: 85,
  members: [member("lead", "lead", claude), member("builder", "builder", codex)],
};

describe("deriveTeamThread", () => {
  it("only describes the Team thread", () => {
    const providers = [provider("claudeAgent"), provider("codex", 20)];
    expect(deriveTeamThread(team, "thread:other", providers, now)).toBeNull();
    expect(deriveTeamThread(team, null, providers, now)).toBeNull();
    expect(deriveTeamThread({ ...team, threadId: "" }, "", providers, now)).toBeNull();
    expect(deriveTeamThread(team, "thread:team", providers, now)).not.toBeNull();
  });

  it("sends a message with no @ to the Lead's target", () => {
    const context = deriveTeamThread(team, "thread:team", [provider("claudeAgent")], now);
    expect(context?.leadSelection).toEqual(claude);
  });

  it("resolves an @mention at 100%, so a member past the reserve still runs", () => {
    const context = deriveTeamThread(
      team,
      "thread:team",
      [provider("claudeAgent"), provider("codex", 90)],
      now,
    );
    expect(context?.promptMembers.find((entry) => entry.id === "builder")?.selection).toEqual(
      codex,
    );
  });

  it("leaves a spent member without a target, and still routes the Lead when it is spent", () => {
    const context = deriveTeamThread(
      team,
      "thread:team",
      [provider("claudeAgent", 100), provider("codex", 100)],
      now,
    );
    expect(context?.promptMembers.map((entry) => entry.selection)).toEqual([null, null]);
    expect(context?.leadSelection).toEqual(claude);
  });
});

describe("matchTeamMemberItems", () => {
  const providers = [provider("claudeAgent"), provider("codex", 90)];
  const context = deriveTeamThread(team, "thread:team", providers, now)!;
  const instanceEntries = deriveProviderInstanceEntries(providers);
  const labels = (query: string) =>
    matchTeamMemberItems({ usage: context.usage, instanceEntries, query }).map(
      (item) => item.label,
    );

  it("lists every member for a bare @ and narrows by handle or label", () => {
    expect(labels("")).toEqual(["@lead", "@builder"]);
    expect(labels("bu")).toEqual(["@builder"]);
    expect(labels("LEA")).toEqual(["@lead"]);
    expect(labels("zzz")).toEqual([]);
  });

  it("says how much is left on the target the mention would run", () => {
    const [builder] = matchTeamMemberItems({ usage: context.usage, instanceEntries, query: "bu" });
    expect(builder).toMatchObject({
      type: "team-member",
      memberId: "builder",
      instanceId: codex.instanceId,
    });
    expect(builder?.description).toContain("10% left");
  });
});

describe("providersObservedAt", () => {
  it("is the newest check, preferring a usage reading over the health check", () => {
    const stale = { ...provider("codex"), checkedAt: "2026-09-03T10:00:00.000Z" };
    const fresh = {
      ...provider("claudeAgent"),
      checkedAt: "2026-09-03T09:00:00.000Z",
      usageLimits: { checkedAt: "2026-09-03T11:30:00.000Z", windows: [] },
    };
    expect(providersObservedAt([stale, fresh])).toBe(Date.parse("2026-09-03T11:30:00.000Z"));
    expect(providersObservedAt([])).toBe(0);
  });
});
