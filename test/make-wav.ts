/** A WAV file of one channel from samples between -32768 and 32767. With 24 bits, it keeps what is much fainter than 1. */
export function toWav(samples: ArrayLike<number>, rate: number, bits: 16 | 24 = 16): Buffer {
  const size = bits / 8;
  const file = Buffer.alloc(44 + samples.length * size);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + samples.length * size, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20); // plain samples
  file.writeUInt16LE(1, 22); // one channel
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * size, 28);
  file.writeUInt16LE(size, 32);
  file.writeUInt16LE(bits, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples.length * size, 40);
  for (let i = 0; i < samples.length; i++) file.writeIntLE(Math.round(Math.max(-32768, Math.min(32767, samples[i])) * 2 ** (bits - 16)), 44 + i * size, size);
  return file;
}

/** A tone that changes its loudness, given as seconds and a fraction of the maximum. */
export function makeWav(parts: [seconds: number, loudness: number][], rate = 16_000): Buffer {
  return toWav(parts.flatMap(([seconds, loudness]) => Array.from({ length: seconds * rate }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / rate) * loudness * 32_767)), rate);
}
