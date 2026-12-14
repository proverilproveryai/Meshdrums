import type { FaustMonoAudioWorkletNode } from '@grame/faustwasm';
import {
  asset, bindParam, BLOCK, constant, decodeSamples, drumFx, getResources, liveDsp, playSample, postFx,
} from './audio-resources.ts';
import {
  fx, kit, locate, notesAt, parameterAt, pitchCents, synthControls, VOICE_SLOTS,
  type FxId, type KnobValues, type Loop,
} from './pattern.ts';
import { Recorder } from './recorder.ts';
import { PatternTimeline, Transport } from './transport.ts';

const INTERVAL_MS = 16;
const LOOKAHEAD = 0.065;
const LEAD_IN = 0.035;
const STOP_FADE = 0.012;

type TrackAudio = {
  tuning: ConstantSourceNode;
  controls: Record<typeof synthControls[number], AudioParam>;
  strikes: AudioParam[];
  slot: number;
};

function stereoProcessor(context: AudioContext, name: string): AudioWorkletNode {
  return new AudioWorkletNode(context, name, { outputChannelCount: [2] });
}

export class AudioEngine {
  private readonly transport = new Transport();
  private readonly timeline = new PatternTimeline();
  private readonly output: GainNode;
  private readonly recorder: Recorder;
  private readonly run: AudioParam;
  private readonly tracks: TrackAudio[];
  private readonly parameters: Record<FxId, AudioParam>;
  private readonly compMix: AudioParam;
  private readonly globalPitch: ConstantSourceNode;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private timer?: number;
  private nextStep = 0;
  private nextBlock = 0;

  private constructor(
    private readonly context: AudioContext,
    private readonly input: FaustMonoAudioWorkletNode,
    drums: FaustMonoAudioWorkletNode, post: FaustMonoAudioWorkletNode,
    private readonly djfx: AudioWorkletNode, recordNode: AudioWorkletNode,
    private readonly buffers: AudioBuffer[], private readonly loop: Loop, private readonly touch: KnobValues,
  ) {
    this.globalPitch = constant(context);
    this.parameters = {
      pitch: this.globalPitch.offset,
      ...Object.fromEntries(drumFx.map(({ id }) => [id, bindParam(input, 'meshdrums', id)])),
      ...Object.fromEntries(postFx.map(({ id }) => [id, bindParam(post, 'post', id)])),
    } as Record<FxId, AudioParam>;
    this.compMix = bindParam(post, 'post', 'compMix');
    this.run = bindParam(drums, 'drums', 'run');
    this.tracks = kit.map((_, track) => {
      const tuning = constant(context, loop.tracks[track].tuning * 100);
      const pitch = bindParam(drums, 'drums', 'pitch' + track);
      this.globalPitch.connect(pitch);
      tuning.connect(pitch);
      const controls = Object.fromEntries(synthControls.map(key => [
        key, bindParam(drums, 'drums', key + track),
      ])) as TrackAudio['controls'];
      const strikes = Array.from({ length: VOICE_SLOTS }, (_, slot) =>
        bindParam(drums, 'drums', 'strike' + (track * VOICE_SLOTS + slot)));
      return { tuning, controls, strikes, slot: 0 };
    });

    this.output = context.createGain();
    this.output.gain.value = 0;
    this.recorder = new Recorder(recordNode.port, context.sampleRate);
    drums.connect(input);
    input.connect(djfx).connect(post).connect(this.output).connect(recordNode).connect(context.destination);
  }

  static async open(loop: Loop, touch: KnobValues, onFailed: () => void): Promise<AudioEngine> {
    const context = new AudioContext({ latencyHint: 'interactive' });
    try {
      if (!context.audioWorklet) throw new Error('Для звука откройте приложение через HTTPS или localhost');
      const [, resources] = await Promise.all([
        context.resume(),
        getResources(),
        context.audioWorklet.addModule(asset('mesh-worklets.js').href).catch(error => {
          throw new Error('Не удалось загрузить DJFX Looper и запись дубля', { cause: error });
        }),
      ]);
      const [input, drums, post, buffers] = await Promise.all([
        liveDsp(context, resources, 'meshdrums'),
        liveDsp(context, resources, 'drums'),
        liveDsp(context, resources, 'post'),
        decodeSamples(context, resources.sampleFiles),
      ]);
      const djfx = stereoProcessor(context, 'mesh-djfx');
      const recorder = stereoProcessor(context, 'mesh-recorder');
      const engine = new AudioEngine(context, input, drums, post, djfx, recorder, buffers, loop, touch);
      let failed = false;
      for (const node of [input, drums, post, djfx, recorder]) {
        node.addEventListener('processorerror', () => {
          if (failed) return;
          failed = true;
          engine.recorder.fail();
          engine.stop();
          void context.close().catch(() => {});
          onFailed();
        }, { once: true });
      }
      return engine;
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  get running(): boolean {
    return this.timer !== undefined;
  }

  get step(): number {
    return this.running ? Math.max(0, this.transport.stepAt(this.context.currentTime)) : 0;
  }

  private get blockSeconds(): number {
    return BLOCK / this.context.sampleRate;
  }

  async start(): Promise<void> {
    if (this.running) return;
    await this.context.resume();
    const now = this.context.currentTime;
    const at = now + LEAD_IN;
    this.transport.start(at, this.loop.bpm);
    this.timeline.start(this.loop.length);
    this.nextStep = 0;
    this.nextBlock = this.blockAt(now);
    this.output.gain.cancelScheduledValues(now);
    this.output.gain.setValueAtTime(0, now);
    this.output.gain.linearRampToValueAtTime(1, at);
    this.run.cancelScheduledValues(now);
    this.run.setValueAtTime(0, now);
    this.run.setValueAtTime(1, at);
    this.djfx.port.postMessage({ type: 'reset' });
    this.tracks.forEach((_, track) => this.refreshTrack(track));
    this.refreshCompressor();
    this.timer = window.setInterval(() => this.schedule(), INTERVAL_MS);
    this.schedule();
  }

  stop(): void {
    if (!this.running) return;
    window.clearInterval(this.timer);
    this.timer = undefined;
    const now = this.context.currentTime;
    const end = now + STOP_FADE;
    this.output.gain.cancelScheduledValues(now);
    this.output.gain.setValueAtTime(this.output.gain.value, now);
    this.output.gain.linearRampToValueAtTime(0, end);
    this.run.cancelScheduledValues(end);
    this.run.setValueAtTime(0, end);
    this.releaseLooper();
    this.recorder.stop(STOP_FADE + this.blockSeconds);
    for (const source of this.sources) source.stop(end);
    for (const { strikes } of this.tracks) {
      for (const strike of strikes) {
        strike.cancelScheduledValues(now);
        strike.setValueAtTime(0, now);
      }
    }
    for (const { id } of fx) this.parameters[id].cancelScheduledValues(now);
  }

  pressLooper(beats: number, speed: number): void {
    if (this.running) this.djfx.port.postMessage({ type: 'press', seconds: 60 * beats / this.loop.bpm, speed });
  }

  releaseLooper(): void {
    this.djfx.port.postMessage({ type: 'release' });
  }

  speedLooper(speed: number): void {
    this.djfx.port.postMessage({ type: 'speed', speed });
  }

  recordTake(): Promise<Blob> {
    return this.recorder.start();
  }

  stopTake(): void {
    this.recorder.stop();
  }

  refreshTrack(index: number): void {
    const state = this.loop.tracks[index];
    const { tuning, controls } = this.tracks[index];
    const now = this.context.currentTime;
    tuning.offset.setTargetAtTime(state.tuning * 100, now, 0.006);
    for (const key of synthControls) controls[key].setValueAtTime(state[key], now);
  }

  refreshCompressor(): void {
    this.compMix.setValueAtTime(Number(this.loop.compressor), this.context.currentTime);
  }

  positionAt(step: number) {
    return this.timeline.position(step);
  }

  setLength(): void {
    if (!this.running) return;
    this.timeline.changeLength(this.loop.length, Math.max(this.nextStep, Math.floor(this.step) + 1));
    this.refreshFx();
  }

  setTempo(): void {
    if (!this.running) return;
    const now = this.context.currentTime;
    this.transport.changeTempo(this.loop.bpm, this.firstFutureStep(now), now);
    this.refreshFx();
  }

  refreshFx(): void {
    if (!this.running) return;
    this.nextBlock = this.blockAt(this.context.currentTime);
    const at = this.nextBlock * this.blockSeconds;
    for (const { id } of fx) this.parameters[id].cancelScheduledValues(at);
    this.scheduleFx(this.context.currentTime + LOOKAHEAD);
  }

  private blockAt(at: number): number {
    return Math.ceil(at * this.context.sampleRate / BLOCK - 1e-8);
  }

  private firstFutureStep(now: number): number {
    return Math.max(this.nextStep, Math.ceil(this.transport.stepAt(now)));
  }

  private schedule(): void {
    const now = this.context.currentTime;
    const horizon = now + LOOKAHEAD;
    this.nextStep = this.firstFutureStep(now);
    let at = this.transport.timeOf(this.nextStep);
    while (at < horizon) {
      this.playStep(this.timeline.position(this.nextStep).phase, this.blockAt(at) * this.blockSeconds);
      at = this.transport.timeOf(++this.nextStep);
    }
    this.nextBlock = Math.max(this.nextBlock, this.blockAt(now));
    this.scheduleFx(horizon);
  }

  private playStep(step: number, at: number): void {
    const { pattern, offset } = notesAt(this.loop, step);
    pattern.forEach((row, index) => {
      const level = row[offset] * kit[index].level;
      if (!level) return;
      const track = this.tracks[index];
      if (this.loop.tracks[index].source === 'synth') {
        const strike = track.strikes[track.slot++ % VOICE_SLOTS];
        strike.setValueAtTime(level, at);
        strike.setValueAtTime(0, at + this.blockSeconds);
        return;
      }

      const sample = playSample(this.context, this.input, this.buffers[index], level, at, [track.tuning, this.globalPitch]);
      this.sources.add(sample);
      sample.addEventListener('ended', () => this.sources.delete(sample), { once: true });
    });
  }

  private scheduleFx(horizon: number): void {
    for (
      let at = this.nextBlock * this.blockSeconds;
      at < horizon;
      at = ++this.nextBlock * this.blockSeconds
    ) {
      const step = Math.max(0, this.transport.stepAt(at));
      const { phase } = this.timeline.position(step);
      const nextPage = locate(this.timeline.position(Math.floor(step) + 1).phase).page;
      for (const { id } of fx) {
        const value = this.touch[id] ?? parameterAt(this.loop, id, phase, nextPage);
        this.parameters[id].setValueAtTime(id === 'pitch' ? pitchCents(value) : value, at);
      }
    }
  }
}
