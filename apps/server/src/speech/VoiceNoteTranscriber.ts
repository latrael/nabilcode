import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { decodeOggOpus } from "./oggOpus.ts";
import * as SpeechService from "./SpeechService.ts";

/** No local voice model is downloaded on this server. */
export class VoiceInputUnavailableError extends Schema.TaggedError<VoiceInputUnavailableError>()(
  "VoiceInputUnavailableError",
  {},
) {}

export type VoiceNoteTranscriptionError = VoiceInputUnavailableError | SpeechService.SpeechError;

export class VoiceNoteTranscriber extends Context.Service<
  VoiceNoteTranscriber,
  {
    /**
     * Transcribes an Ogg/Opus recording of at most five minutes with the local model only:
     * consent to send audio to a cloud provider is given per device, and there is no device here.
     */
    readonly transcribeOggOpus: (
      ogg: Uint8Array,
    ) => Effect.Effect<string, VoiceNoteTranscriptionError>;
  }
>()("t3/speech/VoiceNoteTranscriber") {}

const make = Effect.gen(function* () {
  const speech = yield* SpeechService.SpeechService;

  const transcribeOggOpus = Effect.fn("VoiceNoteTranscriber.transcribeOggOpus")(function* (
    ogg: Uint8Array,
  ) {
    const status = yield* speech.status;
    if (!status.supported || status.state === "missing-model") {
      return yield* new VoiceInputUnavailableError();
    }

    const samples = yield* Effect.tryPromise({
      try: () => decodeOggOpus(ogg),
      catch: () =>
        new SpeechService.SpeechInvalidAudioError({
          byteLength: ogg.byteLength,
          message: "The voice note is not Ogg/Opus audio.",
        }),
    });
    const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    return yield* speech.transcribe(pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
  });

  return VoiceNoteTranscriber.of({ transcribeOggOpus });
});

export const layer = Layer.effect(VoiceNoteTranscriber, make);
