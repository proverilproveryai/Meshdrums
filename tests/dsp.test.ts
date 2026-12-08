import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { FaustMonoDspGenerator } from '../public/faust/faustwasm.js';

const RATE = 44_100;
const BLOCK = 128;
const assets = new URL('../public/faust/', import.meta.url);
const energy = (samples: Float32Array) => samples.reduce((total, value) => total + value * value, 0);

async function renderer(name: string) {
  const generator = new FaustMonoDspGenerator();
  const dsp = await generator.createOfflineProcessor(RATE, BLOCK, {
    json: await readFile(new URL(name + '.json', assets), 'utf8'),
    module: await WebAssembly.compile(await readFile(new URL(name + '.wasm', assets))),
    soundfiles: {},
  });
  dsp.start();
  return dsp;
}

test('all eight Faust models respond to a strike and tail controls respond after the strike', async () => {
  const dsp = await renderer('drums');
  const audio = new Float32Array(BLOCK);
  const output = [audio];
  const set = (id: string, value: number) => dsp.setParamValue('/drums/' + id, value);
  try {
    for (let track = 0; track < 8; track++) {
      dsp.instanceClear();
      set('run', 1);
      set('strike' + track * 4, 0.85);
      dsp.compute([], output);
      assert(energy(audio) > 0.02 && audio.every(Number.isFinite), 'model ' + track);
      set('strike' + track * 4, 0);
    }

    function ride(decay: number, pitch: number) {
      dsp.instanceClear();
      set('decay7', 0.5);
      set('pitch7', 0);
      set('strike28', 0.8);
      dsp.compute([], output);
      set('strike28', 0);
      for (let block = 0; block < 30; block++) dsp.compute([], output);
      set('decay7', decay);
      set('pitch7', pitch);
      for (let block = 0; block < 28; block++) dsp.compute([], output);
      return audio.slice();
    }
    const neutral = ride(0.5, 0);
    const short = ride(0, 0);
    const transposed = ride(0.5, 1200);
    assert(energy(short) < energy(neutral) * 0.65, 'live decay shortens the ringing ride');
    assert.notDeepEqual(transposed, neutral, 'live Pitch changes the ringing ride');
  } finally {
    dsp.destroy();
  }
});

test('the post compressor attenuates peaks on both channels together', async () => {
  const dsp = await renderer('post');
  const dry = [new Float32Array(BLOCK).fill(0.7), new Float32Array(BLOCK).fill(0.2)];
  const wet = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  try {
    dsp.setParamValue('/post/threshold', 0.3);
    dsp.setParamValue('/post/ratio', 0.6);
    dsp.setParamValue('/post/compMix', 1);
    for (let block = 0; block < 500; block++) dsp.compute(dry, wet);
    assert(wet[0][127] < 0.25);
    assert(Math.abs(wet[0][127] / wet[1][127] - 3.5) < 0.05);
    dsp.setParamValue('/post/compMix', 0);
    for (let block = 0; block < 500; block++) dsp.compute(dry, wet);
    assert(Math.abs(wet[0][127] - 0.7) < 0.001);
  } finally {
    dsp.destroy();
  }
});
