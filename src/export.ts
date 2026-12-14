import {
  BLOCK, constant, decodeSamples, drumFx, getResources, path, playSample, postFx, type Resources,
} from './audio-resources.ts';
import { kit, STEPS, notesAt, parameterAt, pitchCents, wrap, stepSeconds, synthControls, VOICE_SLOTS, type Loop } from './pattern.ts';
import { encodeWav } from './wav.ts';

const EXPORT_RATE = 44_100;
const WARMUP_SECONDS = 16;
const yieldToBrowser = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function frameOfStep(step: number, frames: number, length: number): number {
  return Math.ceil(step * frames / length / BLOCK) * BLOCK;
}

async function renderSamples(
  resources: Resources, loop: Loop, frames: number, cycles: number,
): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, frames * cycles, EXPORT_RATE);
  const buffers = await decodeSamples(context, resources.sampleFiles);
  const pitch = constant(context);
  const tuning = loop.tracks.map(track => constant(context, track.tuning * 100));
  const activePages = loop.pages.slice(0, loop.length / STEPS);
  if (activePages.some(page => page.enabled.pitch || page.manual.pitch !== activePages[0].manual.pitch)) {
    for (let frame = 0; frame < frames * cycles; frame += BLOCK) {
      const phase = wrap(frame * loop.length / frames, loop.length);
      pitch.offset.setValueAtTime(pitchCents(parameterAt(loop, 'pitch', phase)), frame / EXPORT_RATE);
    }
  } else {
    pitch.offset.value = pitchCents(activePages[0].manual.pitch);
  }
  for (let step = 0; step < cycles * loop.length; step++) {
    const at = frameOfStep(step, frames, loop.length) / EXPORT_RATE;
    const { pattern, offset } = notesAt(loop, step % loop.length);
    pattern.forEach((row, track) => {
      const level = row[offset] * kit[track].level;
      if (level && loop.tracks[track].source === 'sample') {
        playSample(context, context.destination, buffers[track], level, at, [pitch, tuning[track]]);
      }
    });
  }
  return (await context.startRendering()).getChannelData(0);
}

async function applyOffline(
  { generator, factories }: Resources, dry: Float32Array, loop: Loop, frames: number,
): Promise<Float32Array[]> {
  const input = new Float32Array(BLOCK);
  const bus = new Float32Array(BLOCK);
  const hits = new Float32Array(BLOCK);
  const output = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const result = [new Float32Array(frames), new Float32Array(frames)];
  const start = dry.length - frames;
  const slot = kit.map(() => 0);
  const synthTracks = loop.tracks.flatMap(({ source }, track) =>
    source === 'synth' && loop.pages.slice(0, loop.length / STEPS).some(page => page.pattern[track].some(Boolean)) ? [track] : []);
  const processors: Awaited<ReturnType<typeof generator.createOfflineProcessor>>[] = [];

  try {
    async function offline(name: keyof typeof factories) {
      const processor = await generator.createOfflineProcessor(EXPORT_RATE, BLOCK, factories[name]);
      processors.push(processor);
      processor.start();
      return processor;
    }
    const drumBus = await offline('meshdrums');
    const postBus = await offline('post');
    postBus.setParamValue(path('post', 'compMix'), Number(loop.compressor));
    const drums = synthTracks.length ? await offline('drums') : undefined;
    if (drums) {
      drums.setParamValue(path('drums', 'run'), 1);
      for (const track of synthTracks) {
        for (const key of synthControls) drums.setParamValue(path('drums', key + track), loop.tracks[track][key]);
      }
    }
    let nextStep = 0;
    let lastStrikes: number[] = [];

    for (let sample = 0; sample < dry.length; sample += BLOCK) {
      const phase = wrap(sample * loop.length / frames, loop.length);
      input.fill(0);
      input.set(dry.subarray(sample, sample + BLOCK));
      if (drums) {
        const pitch = pitchCents(parameterAt(loop, 'pitch', phase));
        for (const track of synthTracks) {
          drums.setParamValue(path('drums', 'pitch' + track), pitch + loop.tracks[track].tuning * 100);
        }
        for (const strike of lastStrikes) drums.setParamValue(path('drums', 'strike' + strike), 0);
        lastStrikes = [];
        if (sample >= frameOfStep(nextStep, frames, loop.length)) {
          const { pattern, offset } = notesAt(loop, nextStep % loop.length);
          for (const track of synthTracks) {
            const level = pattern[track][offset] * kit[track].level;
            if (!level) continue;
            const strike = track * VOICE_SLOTS + slot[track]++ % VOICE_SLOTS;
            lastStrikes.push(strike);
            drums.setParamValue(path('drums', 'strike' + strike), level);
          }
          nextStep++;
        }
        drums.compute([], [hits]);
        for (let index = 0; index < BLOCK; index++) input[index] += hits[index];
      }

      for (const { id } of drumFx) drumBus.setParamValue(path('meshdrums', id), parameterAt(loop, id, phase));
      drumBus.compute([input], [bus]);
      for (const { id } of postFx) postBus.setParamValue(path('post', id), parameterAt(loop, id, phase));
      postBus.compute([bus, bus], output);
      const first = Math.max(start, sample);
      const end = Math.min(dry.length, sample + BLOCK);
      if (end > first) {
        for (let channel = 0; channel < 2; channel++) {
          result[channel].set(output[channel].subarray(first - sample, end - sample), first - start);
        }
      }
      // Yield during long offline passes so the live lookahead and gestures keep running.
      if (sample && sample % (BLOCK * 48) === 0) await yieldToBrowser();
    }
    return result;
  } finally {
    for (const processor of processors) processor.destroy();
  }
}

export async function exportLoop(loop: Loop): Promise<Blob> {
  const resources = await getResources();
  const frames = Math.round(loop.length * stepSeconds(loop.bpm) * EXPORT_RATE);
  const cycles = 1 + Math.ceil(WARMUP_SECONDS * EXPORT_RATE / frames);
  const dry = await renderSamples(resources, loop, frames, cycles);
  return encodeWav(await applyOffline(resources, dry, loop, frames), EXPORT_RATE);
}
