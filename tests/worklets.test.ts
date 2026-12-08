import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('Looper holds a stable section, reads it backwards, and returns to dry on release', async () => {
  const worklets = await getWorklets();
  const looper = worklets.get('mesh-djfx')!();
  const signal = Float32Array.from({ length: 240 }, (_, index) => index / 300);
  assert.deepEqual(looper.render([signal])[0], signal);

  looper.send({ type: 'press', seconds: 0.1, speed: -1 });
  const captured = looper.render([new Float32Array(107).fill(-1)])[0];
  assert(Math.abs(captured[12] - signal[227]) < 1e-6);
  assert(captured[12] > captured[36]);
  assert(Math.abs(captured[100] - signal[140]) < 1e-6);
  assert(Math.abs(captured[106] - signal[233]) < 1e-6);
  looper.send({ type: 'release' });
  const released = looper.render([new Float32Array(10).fill(-0.2)])[0];
  assert.equal(released.at(-1), Math.fround(-0.2));
  assert(released[0] > released.at(-1)!);
});

test('recorder passes stereo unchanged and flushes its partial chunk on scheduled stop', async () => {
  const worklets = await getWorklets();
  const recorder = worklets.get('mesh-recorder')!();
  recorder.send({ type: 'start' });
  const left = new Float32Array(4100).fill(0.5);
  const right = new Float32Array(4100).fill(-0.25);
  const output = recorder.render([left, right]);
  assert.deepEqual(output, [left, right]);
  recorder.send({ type: 'stop', tailFrames: 3 });
  recorder.render([new Float32Array(10), new Float32Array(10)]);
  const messages = recorder.messages;
  assert.deepEqual(messages.map(message => message.type), ['pcm', 'pcm', 'done']);
  assert.equal(messages[0].bytes?.byteLength, 4096 * 4);
  assert.equal(messages[1].bytes?.byteLength, 7 * 4);
  const pcm = new DataView(messages[0].bytes!);
  assert.equal(pcm.getInt16(0, true), 16384);
  assert.equal(pcm.getInt16(2, true), -8192);
});

type Message = { type: string; bytes?: ArrayBuffer; [key: string]: unknown };
type Processor = { process(input: Float32Array[][], output: Float32Array[][]): boolean };
type Worklet = {
  send: (message: Message) => void;
  render: (channels: Float32Array[]) => Float32Array[];
  messages: Message[];
};

async function getWorklets(): Promise<Map<string, () => Worklet>> {
  const worklets = new Map<string, () => Worklet>();
  class AudioWorkletProcessor {
    readonly messages: Message[] = [];
    readonly port = {
      onmessage: (_event: { data: Message }) => {},
      postMessage: (message: Message) => { this.messages.push(message); },
    };
  }
  runInNewContext(await readFile(new URL('../public/mesh-worklets.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor,
    sampleRate: 1000,
    registerProcessor(name: string, Factory: new () => Processor & AudioWorkletProcessor) {
      worklets.set(name, () => {
        const processor = new Factory();
        return {
          send: data => processor.port.onmessage({ data }),
          render: input => {
            const output = [new Float32Array(input[0].length), new Float32Array(input[0].length)];
            processor.process([input], [output]);
            return output;
          },
          messages: processor.messages,
        };
      });
    },
  });
  return worklets;
}
