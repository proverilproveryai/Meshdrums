import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { exportLoop } from '../src/export.ts';
import { createLoop } from '../src/pattern.ts';

// The test mixer implements the mono Web Audio primitives used by export. The WAV
// assets, Faust WASM processor, export scheduler and final PCM encoding are real.
class DryMixer {
  private readonly mix: Float32Array;
  readonly destination = {};
  constructor(channels: number, frames: number, privateRate: number) {
    assert.equal(channels, 1);
    assert.equal(privateRate, 44_100);
    this.mix = new Float32Array(frames);
  }

  async decodeAudioData(wav: ArrayBuffer) {
    const view = new DataView(wav);
    assert.equal(view.getUint16(20, true), 1);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(24, true), 44_100);
    let data = 12;
    while (data + 8 <= view.byteLength && view.getUint32(data) !== 0x64617461) {
      const size = view.getUint32(data + 4, true);
      data += 8 + size + size % 2;
    }
    const length = view.getUint32(data + 4, true) / 2;
    return Float32Array.from({ length }, (_, index) => view.getInt16(data + 8 + index * 2, true) / 32768);
  }

  createConstantSource() {
    return {
      offset: { value: 0, setValueAtTime() {} },
      start() {},
      connect() {},
      disconnect() {},
    };
  }

  createGain() {
    const node = { gain: { value: 1 }, connect: () => this.destination };
    return node;
  }

  createBufferSource() {
    let gain: ReturnType<DryMixer['createGain']>;
    const source = {
      buffer: new Float32Array(),
      detune: {},
      connect(destination: typeof gain) {
        gain = destination;
        return gain;
      },
      start: (when: number) => {
        const offset = Math.round(when * 44_100);
        for (let sample = 0; sample < source.buffer.length && offset + sample < this.mix.length; sample++) {
          this.mix[offset + sample] += gain.gain.value * source.buffer[sample];
        }
      },
    };
    return source;
  }

  async startRendering() {
    return { getChannelData: () => this.mix };
  }
}

test('WAV export uses the real Faust DSP, retains prior-loop tails and encodes exactly one cycle', async t => {
  const baseURI = new URL('../public/', import.meta.url).href;
  t.mock.method(globalThis, 'fetch', async (url: URL) => new Response(await readFile(url)));
  Object.defineProperties(globalThis, {
    document: { value: { baseURI }, configurable: true },
    OfflineAudioContext: { value: DryMixer, configurable: true },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'OfflineAudioContext');
  });
  const loop = createLoop();
  loop.pages[0].pattern.forEach(row => row.fill(0));
  loop.pages[0].pattern[4][15] = 1;

  async function render() {
    const blob = await exportLoop(loop);
    assert.equal(blob.type, 'audio/wav');
    return Buffer.from(await blob.arrayBuffer());
  }

  const pcm = await render();
  assert.equal(pcm.toString('ascii', 0, 4), 'RIFF');
  assert.equal(pcm.toString('ascii', 8, 12), 'WAVE');
  assert.equal(pcm.readUInt16LE(22), 2);
  assert.equal(pcm.readUInt32LE(24), 44_100);
  assert.equal(pcm.readUInt16LE(34), 16);
  assert.equal(pcm.readUInt32LE(40), 88_200 * 4);
  assert.equal(pcm.length, 44 + 88_200 * 4);
  assert(pcm.subarray(44, 44 + 256).some(sample => sample !== 0), 'hat tail at start');
  assert(pcm.subarray(44 + 44_100 * 2, 44 + 44_100 * 2 + 256).every(sample => sample === 0), 'quiet after tail');

  loop.pages[0].curves.dist.fill(0.85);
  loop.pages[0].enabled.dist = true;
  const distorted = await render();
  assert.notDeepEqual(distorted, pcm);
  for (const length of [32, 64] as const) {
    loop.length = length;
    loop.pages[length / 16 - 1].pattern[0][0] = 0.7;
    const multiPage = await render();
    assert.equal(multiPage.readUInt32LE(40), length / 16 * 88_200 * 4);
    const lastPage = 44 + (length / 16 - 1) * 88_200 * 4;
    assert(multiPage.subarray(lastPage, lastPage + 4096).some(Boolean), 'last page is rendered');
  }
  loop.length = 16;
  loop.tracks[4].source = 'synth';
  loop.pages[0].curves.shimmerMix.fill(0.8);
  loop.pages[0].enabled.shimmerMix = true;
  loop.compressor = true;
  loop.pages[0].manual.threshold = 0.3;
  loop.bpm = 137;
  const otherTempo = await render();
  assert.equal(otherTempo.readUInt32LE(40), Math.round(240 / 137 * 44_100) * 4);
  let differentChannels = false;
  for (let offset = 44; offset < otherTempo.length; offset += 4) {
    if (otherTempo.readInt16LE(offset) !== otherTempo.readInt16LE(offset + 2)) {
      differentChannels = true;
      break;
    }
  }
  assert(differentChannels, 'synth reaches the stereo Shimmer stage');
});
