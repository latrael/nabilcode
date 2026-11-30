import { assert, it } from "@effect/vitest";
import type { EnvironmentSpeechStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { VOICE_NOTE_OGG } from "./oggOpus.testkit.ts";
import * as SpeechService from "./SpeechService.ts";
import * as VoiceNoteTranscriber from "./VoiceNoteTranscriber.ts";

const transcribeWith = (state: "ready" | "missing-model") => {
  const calls: Array<{ readonly engine: string; readonly samples: number }> = [];
  const layer = VoiceNoteTranscriber.layer.pipe(
    Layer.provide(
      Layer.mock(SpeechService.SpeechService)({
        status: Effect.succeed({ supported: true, state } as EnvironmentSpeechStatus),
        transcribe: (pcm) =>
          Effect.sync(() => calls.push({ engine: "local", samples: pcm.byteLength / 4 })).pipe(
            Effect.as("local text"),
          ),
      }),
    ),
  );
  return VoiceNoteTranscriber.VoiceNoteTranscriber.pipe(
    Effect.flatMap((transcriber) => transcriber.transcribeOggOpus(VOICE_NOTE_OGG)),
    Effect.catch((error) => Effect.succeed(error._tag)),
    Effect.provide(layer),
    Effect.map((outcome) => ({ outcome, calls })),
  );
};

it.effect("transcribes with the local model only, and says when it isn't downloaded", () =>
  Effect.gen(function* () {
    const local = yield* transcribeWith("ready");
    assert.equal(local.outcome, "local text");
    assert.equal(local.calls[0]?.engine, "local");
    // Half a second at 16 kHz.
    assert.approximately(local.calls[0]?.samples ?? 0, 8_000, 100);

    const none = yield* transcribeWith("missing-model");
    assert.equal(none.outcome, "VoiceInputUnavailableError");
    assert.deepEqual(none.calls, []);
  }),
);
