import { SPEECH_SAMPLE_RATE, speechSamples, type SpeechRange } from "./speech-slice";

/** The file that the speech route answers for a range. Every sample is its place in the source. */
export function speechFile(range: SpeechRange, missing = 0): Buffer<ArrayBuffer> {
  const { first, samples } = speechSamples(range)!;
  const file = Buffer.alloc(44 + 2 * (samples - missing));
  file.write("RIFF", 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(SPEECH_SAMPLE_RATE, 24);
  file.writeUInt32LE(SPEECH_SAMPLE_RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(file.length - 44, 40);
  for (let i = 0; i < samples - missing; i++) file.writeInt16LE((first + i) % 32_000, 44 + 2 * i);
  return file;
}
export const speechResponse = (body: BodyInit, change: Record<string, string> = {}, status = 200) =>
  new Response(body, { status, headers: { "content-type": "audio/wav", ...change } });
