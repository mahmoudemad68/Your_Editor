/** What FFmpeg 7 writes for the `asr` preset: a filler, the format, a metadata chunk, the samples. */
export function ffmpegWav(samples: number, value: (index: number) => number = (i) => i % 32_000) {
  const file = Buffer.alloc(114 + samples * 2);
  file.write("RIFF", 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEJUNK", 8);
  file.writeUInt32LE(28, 16);
  file.write("fmt ", 48);
  file.writeUInt32LE(16, 52);
  file.writeUInt16LE(1, 56);
  file.writeUInt16LE(1, 58);
  file.writeUInt32LE(16_000, 60);
  file.writeUInt32LE(32_000, 64);
  file.writeUInt16LE(2, 68);
  file.writeUInt16LE(16, 70);
  file.write("LIST", 72);
  file.writeUInt32LE(26, 76);
  file.write("data", 106);
  file.writeUInt32LE(samples * 2, 110);
  for (let i = 0; i < samples; i++) file.writeInt16LE(value(i), 114 + 2 * i);
  return file;
}
