import {
  type CloudSpeechError,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as CloudSpeech from "./CloudSpeech.ts";
import { decodeOggOpus } from "./oggOpus.ts";
import * as SpeechService from "./SpeechService.ts";

/** Neither a local model is downloaded nor an OpenAI or xAI key is saved on this server. */
export class VoiceInputUnavailableError extends Schema.TaggedError<VoiceInputUnavailableError>()(
  "VoiceInputUnavailableError",
  {},
) {}

export type VoiceNoteTranscriptionError =
  | VoiceInputUnavailableError
  | SpeechService.SpeechError
  | CloudSpeechError
  | ServerSettingsError;

export class VoiceNoteTranscriber extends Context.Service<
  VoiceNoteTranscriber,
  {
    /**
     * Transcribes an Ogg/Opus recording of at most five minutes on this server. The voice
     * destination people pick in Settings is stored per device, so with no device to ask this
     * prefers the local model and falls back to a saved OpenAI, then xAI, key.
     */
    readonly transcribeOggOpus: (
      ogg: Uint8Array,
    ) => Effect.Effect<string, VoiceNoteTranscriptionError>;
  }
>()("t3/speech/VoiceNoteTranscriber") {}

const make = Effect.gen(function* () {
  const speech = yield* SpeechService.SpeechService;
  const cloud = yield* CloudSpeech.CloudSpeech;

  const transcribeOggOpus = Effect.fn("VoiceNoteTranscriber.transcribeOggOpus")(function* (
    ogg: Uint8Array,
  ) {
    const status = yield* speech.status;
    const local = status.supported && status.state !== "missing-model";
    const keys = local ? undefined : yield* cloud.configured;
    // OpenRouter also needs a model, which is chosen on a device.
    const provider = keys?.openai ? "openai" : keys?.xai ? "xai" : undefined;
    if (!local && provider === undefined) return yield* new VoiceInputUnavailableError();

    const samples = yield* Effect.tryPromise({
      try: () => decodeOggOpus(ogg),
      catch: () =>
        new SpeechService.SpeechInvalidAudioError({
          byteLength: ogg.byteLength,
          message: "The voice note is not Ogg/Opus audio.",
        }),
    });
    const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    return yield* local || provider === undefined
      ? speech.transcribe(pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
      : cloud.transcribe(provider, pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
  });

  return VoiceNoteTranscriber.of({ transcribeOggOpus });
});

export const layer = Layer.effect(VoiceNoteTranscriber, make);
