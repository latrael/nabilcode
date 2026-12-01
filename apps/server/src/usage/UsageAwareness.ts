import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import {
  formatDuration,
  formatUsageNote,
  isLocalRunnerModel,
  limitsNotice,
  liveUsageWindows,
} from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

export const ProviderInstanceUsage = Schema.Struct({
  instanceId: ProviderInstanceId,
  provider: ProviderDriverKind,
  name: Schema.String,
  windows: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      usedPercent: Schema.Number,
      resetsAt: Schema.optionalKey(Schema.String),
      resetsIn: Schema.optionalKey(Schema.String),
      /** Absent when the window limits every model of the instance. */
      models: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  /** These models are exempt from every account window. */
  unlimitedModels: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Why no windows are listed: the provider reports none, or its last check failed. */
  notice: Schema.optionalKey(Schema.String),
});
export type ProviderInstanceUsage = typeof ProviderInstanceUsage.Type;

export class UsageAwareness extends Context.Service<
  UsageAwareness,
  {
    /** Every enabled provider instance's usage windows, from the cached provider snapshots. */
    readonly instances: Effect.Effect<ReadonlyArray<ProviderInstanceUsage>>;
    /** One line on the instance's own usage for `model`; none when it reports no limits. */
    readonly turnNote: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
    }) => Effect.Effect<string | undefined>;
  }
>()("t3/usage/UsageAwareness") {}

function instanceUsage(provider: ServerProvider, now: number): ProviderInstanceUsage {
  const unlimitedModels =
    provider.driver === "acpRegistry"
      ? provider.models
          .filter(({ slug }) => isLocalRunnerModel(provider.driver, slug))
          .map(({ slug }) => slug)
      : [];
  const allModelsUnlimited =
    unlimitedModels.length > 0 && unlimitedModels.length === provider.models.length;
  const windows = (allModelsUnlimited ? [] : liveUsageWindows(provider, now)).map((window) => {
    const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
    return {
      label: window.label,
      usedPercent: Math.round(window.usedPercent),
      ...(Number.isFinite(resetsAt)
        ? { resetsAt: window.resetsAt!, resetsIn: formatDuration(resetsAt - now) }
        : {}),
      ...(window.modelIds === undefined ? {} : { models: window.modelIds }),
    };
  });
  const notice = allModelsUnlimited
    ? "Local models have no service quota."
    : provider.usageLimits === undefined
      ? "No limits reported."
      : (limitsNotice(provider.usageLimits) ??
        (windows.length === 0 ? "Every window reset since the last check." : undefined));
  return {
    instanceId: provider.instanceId,
    provider: provider.driver,
    name: provider.displayName?.trim() || String(provider.driver),
    windows,
    ...(unlimitedModels.length === 0 ? {} : { unlimitedModels }),
    ...(notice === undefined ? {} : { notice }),
  };
}

const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;

  const instances = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const providers = yield* registry.getProviders;
    return providers
      .filter((provider) => provider.enabled && provider.installed)
      .map((provider) => instanceUsage(provider, now));
  }).pipe(Effect.withSpan("UsageAwareness.instances"));

  // Runs before every provider turn; it only reads the cached snapshot.
  const turnNote = Effect.fnUntraced(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
  }) {
    const providers = yield* registry.getProviders;
    const provider = providers.find((candidate) => candidate.instanceId === input.instanceId);
    return formatUsageNote(provider, input.model, DateTime.toEpochMillis(yield* DateTime.now));
  });

  return UsageAwareness.of({ instances, turnNote });
});

export const layer = Layer.effect(UsageAwareness, make);

/** Turns read it to tell the agent its own usage. Runtimes built without providers get no note. */
export class UsageTurnNote extends Context.Reference<{
  readonly read: UsageAwareness["Service"]["turnNote"];
}>("t3/usage/UsageTurnNote", { defaultValue: () => ({ read: () => Effect.undefined }) }) {}

export const layerTurnNote = Layer.effect(
  UsageTurnNote,
  Effect.gen(function* () {
    const usage = yield* UsageAwareness;
    return { read: usage.turnNote };
  }),
);
