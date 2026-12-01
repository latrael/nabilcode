import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});

const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.Unknown),
  instanceId: Schema.optional(Schema.Unknown),
  model: Schema.Unknown,
  options: Schema.optional(Schema.Unknown),
});

function normalizeModelSelection(raw: typeof ModelSelectionSource.Type) {
  return {
    instanceId:
      raw.instanceId !== undefined
        ? raw.instanceId
        : typeof raw.provider === "string"
          ? raw.provider
          : undefined,
    model: raw.model,
    ...(raw.options == null ? {} : { options: raw.options }),
  } as typeof ModelSelectionWire.Encoded;
}

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(
    ModelSelectionWire,
    SchemaTransformation.transformEffect({
      decode: (raw) => Effect.succeed(normalizeModelSelection(raw)),
      encode: Effect.succeed,
    }),
  ),
);
export type ModelSelection = typeof ModelSelection.Type;

/** A roster entry defaults to the environment that owns the roster. */
export const TeamTarget = Schema.Struct({
  ...ModelSelectionSource.fields,
  environmentId: Schema.optionalKey(Schema.toEncoded(EnvironmentId)),
}).pipe(
  Schema.decodeTo(
    Schema.Struct({
      ...ModelSelectionWire.fields,
      environmentId: Schema.optionalKey(EnvironmentId),
    }),
    SchemaTransformation.transformEffect({
      decode: (raw) =>
        Effect.succeed({
          ...normalizeModelSelection(raw),
          ...(raw.environmentId === undefined ? {} : { environmentId: raw.environmentId }),
        }),
      encode: Effect.succeed,
    }),
  ),
);
export type TeamTarget = typeof TeamTarget.Type;
