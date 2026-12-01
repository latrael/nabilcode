import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RunAdmission from "./RunAdmission.ts";

const primary = { instanceId: ProviderInstanceId.make("primary"), model: "cloud" };
const fallback = { instanceId: ProviderInstanceId.make("fallback"), model: "local" };
const target = { modelSelection: primary, role: "builder" } as const;
const layerDependencies = Layer.merge(Sqlite.layerMemory, ServerSettings.layerTest());
const layer = RunAdmission.layer.pipe(Layer.provideMerge(layerDependencies));
const localTime = (hour: number, minute: number) =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(
      { year: 2026, month: 11, day: 30, hour, minute },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    ),
  );

it.effect("reserves provider and role capacity atomically and once per run", () =>
  Effect.gen(function* () {
    const admission = yield* RunAdmission.RunAdmission;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* TestClock.setTime(localTime(23, 59));
    yield* settings.updateSettings({
      autonomy: {
        dailyProviderRunCaps: [{ instanceId: primary.instanceId, maxRuns: 1 }],
        dailyRoleRunCaps: [{ role: "builder", maxRuns: 1 }],
      },
    });
    const outcomes = yield* Effect.forEach(
      ["first", "second"],
      (id) => admission.reserve({ ...target, runId: RunId.make(id) }).pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const first = outcomes.findIndex((outcome) => outcome._tag === "Success");
    assert.isAtLeast(first, 0);
    const failed = outcomes[1 - first];
    assert.equal(failed?._tag, "Failure");
    if (failed?._tag === "Failure") {
      assert.include(failed.failure, { _tag: "RunAdmissionBlocked", reason: "provider-cap" });
    }
    const firstRunId = RunId.make(first === 0 ? "first" : "second");
    yield* admission.reserve({ ...target, runId: firstRunId });
    yield* admission.reserve({ ...target, modelSelection: fallback, runId: firstRunId });
    const roleBlocked = yield* admission
      .check({ ...target, modelSelection: fallback })
      .pipe(Effect.flip);
    assert.include(roleBlocked, { _tag: "RunAdmissionBlocked", reason: "role-cap" });

    yield* TestClock.adjust("1 minute");
    const nextDay = yield* Effect.forEach(
      [primary, fallback],
      (modelSelection) =>
        admission
          .reserve({
            ...target,
            modelSelection,
            runId: RunId.make(`tomorrow-${modelSelection.instanceId}`),
          })
          .pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    assert.equal(nextDay.filter((outcome) => outcome._tag === "Success").length, 1);
    const rejected = nextDay.find((outcome) => outcome._tag === "Failure");
    assert.include(rejected?.failure, { _tag: "RunAdmissionBlocked", reason: "role-cap" });
  }).pipe(Effect.provide(Layer.fresh(layer))),
);

it.effect("rechecks the exact provider and model after quiet hours begin", () =>
  Effect.gen(function* () {
    const admission = yield* RunAdmission.RunAdmission;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* TestClock.setTime(localTime(21, 59));
    yield* settings.updateSettings({
      autonomy: {
        quietHours: { enabled: true, start: "22:00", end: "08:00" },
        quietHoursModels: [fallback],
      },
    });
    const runId = RunId.make("queued-run");
    yield* admission.reserve({ ...target, runId });
    yield* TestClock.adjust("1 minute");
    const blocked = yield* admission.reserve({ ...target, runId }).pipe(Effect.flip);
    assert.include(blocked, { _tag: "RunAdmissionBlocked", reason: "quiet-hours" });
    const wrongProvider = yield* admission
      .check({ ...target, modelSelection: { ...primary, model: fallback.model } })
      .pipe(Effect.flip);
    assert.include(wrongProvider, { _tag: "RunAdmissionBlocked", reason: "quiet-hours" });
    yield* admission.reserve({ ...target, modelSelection: fallback, runId });
  }).pipe(Effect.provide(Layer.fresh(layer))),
);
