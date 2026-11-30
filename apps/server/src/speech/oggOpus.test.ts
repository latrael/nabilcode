import { expect, it } from "vite-plus/test";

import { decodeOggOpus } from "./oggOpus.ts";
import { VOICE_NOTE_OGG as voiceNote } from "./oggOpus.testkit.ts";

it("decodes an Ogg/Opus voice note to 16 kHz mono samples the transcribers accept", async () => {
  const samples = await decodeOggOpus(voiceNote);

  expect(samples.length).toBeGreaterThanOrEqual(7_900);
  expect(samples.length).toBeLessThanOrEqual(8_100);
  expect(samples.every((sample) => sample >= -1 && sample <= 1)).toBe(true);
  // A 440 Hz tone at 16 kHz crosses zero about 880 times a second.
  let crossings = 0;
  for (let index = 1; index < samples.length; index++) {
    if (samples[index - 1]! < 0 !== samples[index]! < 0) crossings++;
  }
  expect(crossings).toBeGreaterThan(400);
  expect(crossings).toBeLessThan(480);
});

it("rejects bytes that are not an Ogg/Opus recording", async () => {
  await expect(decodeOggOpus(new TextEncoder().encode("not audio"))).rejects.toThrow();
  await expect(decodeOggOpus(voiceNote.subarray(0, voiceNote.length - 10))).rejects.toThrow();
});
