import { assert, it } from "@effect/vitest";
import type { CloudSpeechKeys, EnvironmentSpeechStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CloudSpeech from "./CloudSpeech.ts";
import { VOICE_NOTE_OGG } from "./oggOpus.testkit.ts";
import * as SpeechService from "./SpeechService.ts";
import * as VoiceNoteTranscriber from "./VoiceNoteTranscriber.ts";

const transcribeWith = (state: "ready" | "missing-model", keys: Partial<CloudSpeechKeys>) => {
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
    Layer.provide(
      Layer.mock(CloudSpeech.CloudSpeech)({
        configured: Effect.succeed({ openai: false, xai: false, openrouter: false, ...keys }),
        transcribe: (provider, pcm) =>
          Effect.sync(() => calls.push({ engine: provider, samples: pcm.byteLength / 4 })).pipe(
            Effect.as(`${provider} text`),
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

it.effect(
  "prefers the local model, then an OpenAI or xAI key, and says when neither is set up",
  () =>
    Effect.gen(function* () {
      const local = yield* transcribeWith("ready", { openai: true });
      assert.equal(local.outcome, "local text");
      assert.equal(local.calls[0]?.engine, "local");
      // Half a second at 16 kHz.
      assert.approximately(local.calls[0]?.samples ?? 0, 8_000, 100);

      const cloud = yield* transcribeWith("missing-model", { xai: true, openrouter: true });
      assert.equal(cloud.outcome, "xai text");

      const none = yield* transcribeWith("missing-model", { openrouter: true });
      assert.equal(none.outcome, "VoiceInputUnavailableError");
      assert.deepEqual(none.calls, []);
    }),
);
