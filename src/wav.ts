export function pcmWav(chunks: ArrayBuffer[], rate: number, channels: number): Blob {
  const bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  if (bytes > 0xffffffff - 36) throw new Error('Дубль превышает максимальный размер WAV');
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const string = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  string(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  string(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  string(36, 'data');
  view.setUint32(40, bytes, true);
  return new Blob([header, ...chunks], { type: 'audio/wav' });
}

export function encodeWav(samples: Float32Array[], rate: number): Blob {
  const channels = samples.length;
  const buffer = new ArrayBuffer(samples[0].length * channels * 2);
  const view = new DataView(buffer);
  for (let frame = 0; frame < samples[0].length; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.min(1, Math.max(-1, samples[channel][frame]));
      view.setInt16((frame * channels + channel) * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    }
  }
  return pcmWav([buffer], rate, channels);
}
