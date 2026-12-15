import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CabinetMemoryExtractor from "./CabinetMemoryExtractor.ts";
import * as CabinetService from "./CabinetService.ts";

const projectId = ProjectId.make("project-cabinet");
const threadId = ThreadId.make("thread-cabinet-auto");
const runId = RunId.make("run-auto-1");
const userMessageId = MessageId.make("msg-user-1");
const assistantMessageId = MessageId.make("msg-assistant-1");

function makeSetup(options?: {
  readonly autoProposeMemories?: boolean;
  readonly relationshipToParent?: "subagent" | null;
  readonly extraTurnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly assistantText?: string;
  readonly extracted?: ReadonlyArray<{
    readonly title: string;
    readonly fact: string;
    readonly tags: ReadonlyArray<string>;
    readonly scope: "project" | "general";
  }>;
}) {
  const proposed: Array<{
    readonly threadId: ThreadId;
    readonly project?: string | undefined;
    readonly title: string;
    readonly fact: string;
    readonly tags?: ReadonlyArray<string> | undefined;
    readonly sourceUrl: string;
  }> = [];
  let extractCalls = 0;

  const assistantText =
    options?.assistantText ??
    "We switched the deployment to Docker Compose behind Tailscale Serve so HTTPS terminates cleanly on port 443 and forwards to 127.0.0.1:4747.";
  const userText =
    "Let's keep Cabinet bound to loopback and let Tailscale Serve handle TLS on our Linux home server.";

  const turnItems = [
    {
      id: TurnItemId.make("item-assistant-1"),
      threadId,
      runId,
      type: "assistant_message",
      messageId: assistantMessageId,
      text: assistantText,
      streaming: false,
    },
    ...(options?.extraTurnItems ?? []),
  ] as unknown as ReadonlyArray<OrchestrationV2TurnItem>;

  const layer = CabinetMemoryExtractor.layer.pipe(
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        cabinet: {
          enabled: true,
          baseUrl: "http://cabinet.test",
          agentToken: "cab_agent",
          autoProposeMemories: options?.autoProposeMemories ?? true,
        },
        projectSettingsOverrides: { [projectId]: { cabinetProjectRef: "01CABINETPROJ" } },
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId,
              lineage: {
                parentThreadId: null,
                relationshipToParent: options?.relationshipToParent ?? null,
              },
            },
            runs: [{ id: runId, status: "completed", userMessageId }],
            messages: [
              { id: userMessageId, role: "user", text: userText, streaming: false },
              { id: assistantMessageId, role: "assistant", text: assistantText, streaming: false },
            ],
            turnItems,
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: () =>
          Effect.succeedSome({
            id: projectId,
            title: "cabinet",
            workspaceRoot: "/workspace/cabinet",
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(TextGeneration.TextGeneration)({
        extractCabinetMemories: () => {
          extractCalls += 1;
          return Effect.succeed({
            proposals: options?.extracted ?? [
              {
                title: "Already saved fact",
                fact: "Duplicate that should be filtered out.",
                tags: ["dup"],
                scope: "project",
              },
              {
                title: "Loopback bind behind Tailscale Serve",
                fact: "Cabinet stays bound to 127.0.0.1:4747 while Tailscale Serve terminates HTTPS on the home server.",
                tags: ["tailscale", "deploy"],
                scope: "project",
              },
              {
                title: "Prefer private HTTPS over Tailscale",
                fact: "The owner prefers exposing personal services over Tailscale private HTTPS rather than public ports.",
                tags: ["networking"],
                scope: "general",
              },
            ],
          });
        },
      }),
    ),
    Layer.provide(
      Layer.mock(CabinetService.CabinetService)({
        listProposals: () =>
          Effect.succeed({
            proposals: [
              {
                id: "01EXISTING",
                slug: "already-saved-fact",
                path: "memories/already-saved-fact.md",
                title: "Already saved fact",
                text: "Already saved.",
                status: "approved",
                hash: "h",
                agent: "claude",
                proposed_by: "agent:claude",
                proposed_at: "2026-12-06T00:00:00Z",
                thread_id: null,
                project_ids: ["01CABINETPROJ"],
                sources: [],
                decided_by: "you",
                decided_at: "2026-12-06T00:01:00Z",
                reject_reason: null,
                original_text: null,
              },
            ],
            total: 1,
          }),
        proposeMemory: (input) =>
          Effect.sync(() => {
            proposed.push(input);
          }),
      }),
    ),
  );

  return { layer, proposed, getExtractCalls: () => extractCalls };
}

it.effect("extracts, deduplicates, and scopes project vs general proposals after a turn", () => {
  const { layer, proposed, getExtractCalls } = makeSetup();
  return Effect.gen(function* () {
    const extractor = yield* CabinetMemoryExtractor.CabinetMemoryExtractor;
    yield* extractor.extractAfterRun({ cwd: "/workspace/cabinet", threadId, runId });
    assert.equal(getExtractCalls(), 1);
    assert.deepEqual(proposed, [
      {
        threadId,
        project: "01CABINETPROJ",
        title: "Loopback bind behind Tailscale Serve",
        fact: "Cabinet stays bound to 127.0.0.1:4747 while Tailscale Serve terminates HTTPS on the home server.",
        tags: ["tailscale", "deploy"],
        sourceUrl: `urn:t3code:auto-memory:${encodeURIComponent(runId)}:0`,
      },
      {
        threadId,
        project: undefined,
        title: "Prefer private HTTPS over Tailscale",
        fact: "The owner prefers exposing personal services over Tailscale private HTTPS rather than public ports.",
        tags: ["networking"],
        sourceUrl: `urn:t3code:auto-memory:${encodeURIComponent(runId)}:1`,
      },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "skips extraction when disabled, for subagents, short turns, or when agent already called remember",
  () =>
    Effect.gen(function* () {
      for (const opts of [
        { autoProposeMemories: false },
        { relationshipToParent: "subagent" as const },
        { assistantText: "Done." },
        {
          extraTurnItems: [
            {
              id: TurnItemId.make("item-tool-remember"),
              threadId,
              runId,
              type: "dynamic_tool",
              toolName: "mcp__cabinet__remember",
              input: {},
            } as unknown as OrchestrationV2TurnItem,
          ],
        },
      ]) {
        const { layer, proposed, getExtractCalls } = makeSetup(opts);
        yield* Effect.gen(function* () {
          const extractor = yield* CabinetMemoryExtractor.CabinetMemoryExtractor;
          yield* extractor.extractAfterRun({ cwd: "/workspace/cabinet", threadId, runId });
        }).pipe(Effect.provide(layer));
        assert.equal(getExtractCalls(), 0);
        assert.lengthOf(proposed, 0);
      }
    }),
);
