import { type RunId, type ThreadId } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CabinetService from "./CabinetService.ts";

const MIN_COMBINED_CHARS = 120;
const MIN_ASSISTANT_CHARS = 60;
const EXTRACTION_TIMEOUT = Duration.seconds(45);
const CABINET_REMEMBER_TOOL_RE = /(?:^|[_.:/-])remember$/i;

const normalizeTitle = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ");

export class CabinetMemoryExtractor extends Context.Service<
  CabinetMemoryExtractor,
  {
    readonly extractAfterRun: (input: {
      readonly cwd: string;
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }) => Effect.Effect<void>;
  }
>()("t3/cabinet/CabinetMemoryExtractor") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const cabinet = yield* CabinetService.CabinetService;

  const extractAfterRun: CabinetMemoryExtractor["Service"]["extractAfterRun"] = Effect.fn(
    "CabinetMemoryExtractor.extractAfterRun",
  )(function* ({ cwd, threadId, runId }) {
    const rawSettings = yield* settingsService.getSettings.pipe(Effect.option);
    if (Option.isNone(rawSettings)) return;
    const { cabinet: cabinetConfig } = rawSettings.value;
    if (!cabinetConfig.enabled || !cabinetConfig.autoProposeMemories) return;

    const records = yield* projections
      .getThreadRecords(threadId, ["runs", "messages", "turnItems"], {
        turnItemRunIds: [runId],
      })
      .pipe(Effect.option);
    if (Option.isNone(records)) return;

    const { thread, runs, messages, turnItems } = records.value;
    if (thread.lineage.relationshipToParent === "subagent") return;

    const run = runs.find((candidate) => candidate.id === runId);
    if (run === undefined || run.status !== "completed") return;

    // Avoid duplicating proposals when the agent already called Cabinet's `remember` tool directly.
    const alreadyRemembered = turnItems.some(
      (item) =>
        item.type === "dynamic_tool" &&
        item.toolName !== null &&
        CABINET_REMEMBER_TOOL_RE.test(item.toolName),
    );
    if (alreadyRemembered) return;

    const messageById = new Map(messages.map((message) => [message.id, message]));
    const userMessage = messageById.get(run.userMessageId)?.text.trim() ?? "";
    const assistantParts = turnItems.flatMap((item) => {
      if (item.type !== "assistant_message" || item.streaming) return [];
      const text = (messageById.get(item.messageId)?.text ?? item.text).trim();
      return text.length > 0 ? [text] : [];
    });
    const assistantMessage = assistantParts.join("\n\n").trim();

    if (
      assistantMessage.length < MIN_ASSISTANT_CHARS ||
      userMessage.length + assistantMessage.length < MIN_COMBINED_CHARS
    ) {
      return;
    }

    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.orElseSucceed(Option.none));
    const cabinetProjectRef =
      rawSettings.value.projectSettingsOverrides[thread.projectId]?.cabinetProjectRef;

    const [projectProposals, threadProposals] = yield* Effect.all(
      [
        cabinetProjectRef === undefined
          ? Effect.succeedNone
          : cabinet
              .listProposals({ project: cabinetProjectRef, status: "all", limit: 30 })
              .pipe(Effect.option),
        cabinet.listProposals({ thread: threadId, status: "all", limit: 20 }).pipe(Effect.option),
      ],
      { concurrency: "unbounded" },
    );

    const existingTitles = [
      ...(Option.isSome(projectProposals)
        ? projectProposals.value.proposals.map((proposal) => proposal.title)
        : []),
      ...(Option.isSome(threadProposals)
        ? threadProposals.value.proposals.map((proposal) => proposal.title)
        : []),
    ];
    const existingSet = new Set(existingTitles.map(normalizeTitle));

    const resolvedSettings = resolveProjectSettings(rawSettings.value, thread.projectId).settings;
    const extracted = yield* textGeneration
      .extractCabinetMemories({
        cwd,
        userMessage,
        assistantMessage,
        projectTitle: Option.isSome(project) ? project.value.title : undefined,
        existingTitles,
        modelSelection: resolvedSettings.textGenerationModelSelection,
        projectId: thread.projectId,
      })
      .pipe(
        Effect.timeout(EXTRACTION_TIMEOUT),
        Effect.catch((error) =>
          Effect.logWarning("failed to extract Cabinet memory proposals after run", {
            threadId,
            runId,
            error,
          }).pipe(Effect.as({ proposals: [] })),
        ),
      );

    let index = 0;
    for (const proposal of extracted.proposals) {
      const key = normalizeTitle(proposal.title);
      if (key === "" || existingSet.has(key)) continue;
      existingSet.add(key);
      const sourceUrl = `urn:t3code:auto-memory:${encodeURIComponent(runId)}:${index}`;
      index += 1;
      yield* cabinet
        .proposeMemory({
          threadId,
          project: proposal.scope === "project" ? cabinetProjectRef : undefined,
          title: proposal.title,
          fact: proposal.fact,
          tags: proposal.tags,
          sourceUrl,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to submit extracted Cabinet memory proposal", {
              threadId,
              runId,
              title: proposal.title,
              error,
            }),
          ),
        );
    }
  });

  return CabinetMemoryExtractor.of({ extractAfterRun });
});

export const layer = Layer.effect(CabinetMemoryExtractor, make);
