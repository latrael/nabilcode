import { OpusDecoder } from "opus-decoder";

const SAMPLE_RATE = 16_000;
// About five seconds of 20 ms packets: long recordings decode in slices so the event loop keeps serving.
const PACKETS_PER_SLICE = 250;

const isPageStart = (bytes: Uint8Array, at: number) =>
  bytes[at] === 0x4f && bytes[at + 1] === 0x67 && bytes[at + 2] === 0x67 && bytes[at + 3] === 0x53;

/** The packets of a single-stream Ogg file, in order. */
function oggPackets(bytes: Uint8Array): ReadonlyArray<Uint8Array> {
  const packets: Array<Uint8Array> = [];
  let pending: Array<Uint8Array> = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 27 > bytes.length || !isPageStart(bytes, at)) throw new Error("Not an Ogg file.");
    const segments = bytes[at + 26]!;
    let body = at + 27 + segments;
    for (let index = 0; index < segments; index++) {
      const length = bytes[at + 27 + index]!;
      if (body + length > bytes.length) throw new Error("Truncated Ogg page.");
      pending.push(bytes.subarray(body, body + length));
      body += length;
      // A lacing value under 255 ends the packet; 255 continues it in the next segment.
      if (length < 255) {
        packets.push(pending.length === 1 ? pending[0]! : Buffer.concat(pending));
        pending = [];
      }
    }
    at = body;
  }
  return packets;
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Decodes an Ogg/Opus recording, such as a Telegram voice note, to 16 kHz mono samples in [-1, 1]. */
export async function decodeOggOpus(bytes: Uint8Array): Promise<Float32Array> {
  const [head, , ...audio] = oggPackets(bytes);
  if (head === undefined || new TextDecoder().decode(head.subarray(0, 8)) !== "OpusHead") {
    throw new Error("Not an Opus recording.");
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const channels = head[9]!;
  // Channel mapping family 0 is mono or stereo in one stream, which is what voice recorders write.
  if (head[18] !== 0 || channels < 1 || channels > 2) {
    throw new Error("Unsupported Opus channel layout.");
  }
  const decoder = new OpusDecoder({
    sampleRate: SAMPLE_RATE,
    channels,
    preSkip: view.getUint16(10, true),
  });
  try {
    await decoder.ready;
    const slices: Array<Float32Array> = [];
    let length = 0;
    for (let start = 0; start < audio.length; start += PACKETS_PER_SLICE) {
      if (start > 0) await nextTurn();
      const decoded = decoder.decodeFrames(audio.slice(start, start + PACKETS_PER_SLICE));
      if (decoded.errors.length > 0) throw new Error("Corrupt Opus audio.");
      const [left, right] = decoded.channelData;
      const mono = new Float32Array(decoded.samplesDecoded);
      for (let index = 0; index < mono.length; index++) {
        const sample = right === undefined ? left![index]! : (left![index]! + right[index]!) / 2;
        // Opus can overshoot full scale slightly; the transcribers reject samples outside [-1, 1].
        mono[index] = Math.max(-1, Math.min(1, sample));
      }
      slices.push(mono);
      length += mono.length;
    }
    const samples = new Float32Array(length);
    let offset = 0;
    for (const slice of slices) {
      samples.set(slice, offset);
      offset += slice.length;
    }
    return samples;
  } finally {
    decoder.free();
  }
}
