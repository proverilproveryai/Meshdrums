import type { FaustMonoAudioWorkletNode } from '@grame/faustwasm';
import { fx, kit } from './pattern.ts';

export const BLOCK = 128;
export const DSP_NAMES = ['meshdrums', 'drums', 'post'] as const;
type DspName = typeof DSP_NAMES[number];

export const drumFx = fx.filter(effect => effect.group === 'drum' && effect.id !== 'pitch');
export const postFx = fx.filter(effect => effect.group === 'post');

export function asset(path: string): URL {
  return new URL(path, document.baseURI);
}

async function fetchAsset(path: string): Promise<Response> {
  try {
    const response = await fetch(asset(path), { signal: AbortSignal.timeout(10_000) });
    if (response.ok) return response;
  } catch (error) {
    throw new Error('Не удалось загрузить ' + path, { cause: error });
  }
  throw new Error('Не удалось загрузить ' + path);
}

let runtimeRetries = 0;
async function loadRuntime(): Promise<typeof import('@grame/faustwasm')> {
  const url = asset('faust/faustwasm.js');
  if (runtimeRetries) url.searchParams.set('retry', String(runtimeRetries));
  try {
    return await import(/* @vite-ignore */ url.href);
  } catch (error) {
    runtimeRetries++;
    throw new Error('Не удалось загрузить Faust AudioWorklet', { cause: error });
  }
}

async function loadFactory(name: DspName) {
  const path = 'faust/' + name + '.wasm';
  const [json, module] = await Promise.all([
    fetchAsset('faust/' + name + '.json').then(response => response.text()),
    fetchAsset(path).then(async response => {
      try {
        return await WebAssembly.compile(await response.arrayBuffer());
      } catch (error) {
        throw new Error('Не удалось прочитать ' + path, { cause: error });
      }
    }),
  ]);
  return { module, json, soundfiles: {} };
}

async function loadResources() {
  const [runtime, factories, sampleFiles] = await Promise.all([
    loadRuntime(),
    Promise.all(DSP_NAMES.map(async name => [name, await loadFactory(name)] as const)),
    Promise.all(kit.map(({ id }) => fetchAsset('audio/' + id + '.wav').then(response => response.arrayBuffer()))),
  ]);
  return {
    generator: new runtime.FaustMonoDspGenerator(),
    factories: Object.fromEntries(factories) as Record<DspName, Awaited<ReturnType<typeof loadFactory>>>,
    sampleFiles,
  };
}

export type Resources = Awaited<ReturnType<typeof loadResources>>;
let resources: Promise<Resources> | undefined;

export function getResources(): Promise<Resources> {
  resources ??= loadResources().catch(error => {
    resources = undefined;
    throw error;
  });
  return resources;
}

export function decodeSamples(context: BaseAudioContext, files: ArrayBuffer[]): Promise<AudioBuffer[]> {
  return Promise.all(files.map((file, index) => context.decodeAudioData(file.slice(0)).catch(error => {
    resources = undefined;
    throw new Error('Не удалось прочитать сэмпл ' + kit[index].file, { cause: error });
  })));
}

export function playSample(
  context: BaseAudioContext, destination: AudioNode, buffer: AudioBuffer, level: number, at: number,
  pitch: readonly ConstantSourceNode[],
): AudioBufferSourceNode {
  const source = context.createBufferSource();
  source.buffer = buffer;
  const gain = context.createGain();
  gain.gain.value = level;
  for (const control of pitch) control.connect(source.detune);
  source.connect(gain).connect(destination);
  source.start(at);
  source.onended = () => {
    for (const control of pitch) control.disconnect(source.detune);
    source.disconnect();
    gain.disconnect();
  };
  return source;
}

export function constant(context: BaseAudioContext, initial = 0): ConstantSourceNode {
  const source = context.createConstantSource();
  source.offset.value = initial;
  source.start();
  return source;
}

export const path = (name: DspName, id: string) => '/' + name + '/' + id;

export async function liveDsp(context: AudioContext, { generator, factories }: Resources, name: DspName) {
  const node = await generator.createNode(context, name, factories[name]);
  if (!node) throw new Error('Не удалось запустить Faust: ' + name);
  return node as FaustMonoAudioWorkletNode;
}

export function bindParam(node: FaustMonoAudioWorkletNode, name: DspName, id: string): AudioParam {
  const parameter = node.parameters.get(path(name, id));
  if (!parameter) throw new Error('Faust: отсутствует параметр ' + path(name, id));
  return parameter;
}
