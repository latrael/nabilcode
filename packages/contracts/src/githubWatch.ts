import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ScheduledTaskRunStatus, ScheduledTaskWebhookEndpoint } from "./scheduledTask.ts";

const Repository = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z\d](?:[a-z\d-]{0,38})\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i),
);

export const GitHubWatchConfig = Schema.Struct({
  enabled: Schema.Boolean,
  repositories: Schema.Array(Repository).check(Schema.isMaxLength(20)),
  intervalMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  digestTime: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  webhookEnabled: Schema.Boolean,
});
export type GitHubWatchConfig = typeof GitHubWatchConfig.Type;

export const GitHubWatchInput = Schema.Struct({
  ...GitHubWatchConfig.fields,
  webhookSecret: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});

const WatchJob = Schema.Struct({
  lastRunAt: Schema.NullOr(IsoDateTime),
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunStatus: ScheduledTaskRunStatus,
  lastRunError: Schema.NullOr(Schema.String),
});

export const GitHubWatchStatus = Schema.Struct({
  config: GitHubWatchConfig,
  blocked: Schema.NullOr(Schema.String),
  poll: Schema.NullOr(WatchJob),
  digest: Schema.NullOr(WatchJob),
  webhook: Schema.NullOr(WatchJob),
  endpoint: Schema.NullOr(ScheduledTaskWebhookEndpoint),
  webhookPolicy: Schema.NullOr(Schema.String),
  timeZone: Schema.String,
});
export type GitHubWatchStatus = typeof GitHubWatchStatus.Type;
