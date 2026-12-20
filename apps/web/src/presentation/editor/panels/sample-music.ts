import type { DemoMusic } from "../../../contracts/demo-panels-port";

export const SAMPLE_MUSIC = {
  "blue-hour": {
    name: "Blue Hour",
    description: "Ambient",
    notes: [48, 55, 60, 64, 55, 60, 64, 67],
  },
  "market-morning": {
    name: "Market Morning",
    description: "Light percussion",
    notes: [48, 60, 48, 63, 51, 63, 46, 58],
  },
  "river-lights": {
    name: "River Lights",
    description: "Instrumental",
    notes: [60, 64, 67, 64, 62, 65, 69, 67],
  },
} as const satisfies Record<
  DemoMusic,
  { name: string; description: string; notes: readonly number[] }
>;

/** Encode the authored four-second sample score as mono PCM for native audio playback. */
export function sampleMusicUrl(id: DemoMusic) {
  const sampleRate = 8_000;
  const samples = sampleRate * 4;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const data = new DataView(buffer);
  const header = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) data.setUint8(offset + i, value.charCodeAt(i));
  };
  header(0, "RIFF");
  data.setUint32(4, buffer.byteLength - 8, true);
  header(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  header(36, "data");
  data.setUint32(40, samples * 2, true);

  const notes = SAMPLE_MUSIC[id].notes;
  const beatSamples = sampleRate / 2;
  for (let i = 0; i < samples; i++) {
    const note = notes[Math.floor(i / beatSamples)]!;
    const time = (i % beatSamples) / sampleRate;
    const decay = id === "market-morning" ? 11 : 5;
    const envelope =
      Math.min(time * 140, 1) * Math.exp(-time * decay) * Math.min((0.5 - time) * 35, 1);
    const phase = 2 * Math.PI * 440 * 2 ** ((note - 69) / 12) * time;
    const tone = Math.sin(phase) + Math.sin(phase * 2) * 0.22;
    data.setInt16(44 + i * 2, Math.round(tone * envelope * 8_000), true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}
