import kit from '../kit.json' with { type: 'json' };

export { kit };
export const STEPS = 16;
export const POINTS_PER_STEP = 8;
export const POINTS = STEPS * POINTS_PER_STEP;
export const MIN_BPM = 45;
export const MAX_BPM = 200;
export const DEFAULT_BPM = 120;

export const fx = [
  { id: 'pitch', label: 'Pitch', initial: 0.5, group: 'drum' },
  { id: 'hpf', label: 'HPF', initial: 0, group: 'drum' },
  { id: 'lpf', label: 'LPF', initial: 1, group: 'drum' },
  { id: 'drive', label: 'Overdrive', initial: 0, group: 'drum' },
  { id: 'dist', label: 'Distortion', initial: 0, group: 'drum' },
  { id: 'shimmerMix', label: 'Shimmer Mix', initial: 0, group: 'post' },
  { id: 'shimmerFeedback', label: 'Shimmer Feedback', initial: 0.35, group: 'post' },
  { id: 'threshold', label: 'Threshold', initial: 0.625, group: 'post' },
  { id: 'ratio', label: 'Ratio', initial: 3 / 19, group: 'post' },
  { id: 'attack', label: 'Attack', initial: 0.5, group: 'post' },
  { id: 'release', label: 'Release', initial: 0.5, group: 'post' },
] as const;
export type FxId = typeof fx[number]['id'];
export type FxGroup = typeof fx[number]['group'];
export type KnobValues = Partial<Record<FxId, number>>;
export type Curves = Record<FxId, number[]>;
export type Pattern = number[][];
export type Track = {
  source: 'sample' | 'synth';
  tuning: number;
  decay: number;
  tone: number;
  color: number;
};
export type Loop = {
  bpm: number;
  pattern: Pattern;
  tracks: Track[];
  compressor: boolean;
  curves: Curves;
  manual: Record<FxId, number>;
  enabled: Record<FxId, boolean>;
};

export const synthControls = ['decay', 'tone', 'color'] as const;
export const VOICE_SLOTS = 4;
export const pitchCents = (value: number) => (value - 0.5) * 2400;

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const wrap = (value: number, period: number) => ((value % period) + period) % period;
export const stepSeconds = (bpm: number) => 15 / bpm;

export function createLoop(): Loop {
  const initial = [
    [0.92, 0, 0, 0, 0, 0, 0.66, 0, 0.86, 0, 0, 0.58, 0, 0, 0, 0],
    [0, 0, 0, 0, 0.86, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.55, 0, 0, 0],
    [0.55, 0, 0.65, 0, 0.4, 0, 0, 0.5, 0.56, 0, 0.68, 0, 0.42, 0, 0, 0.46],
    [0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0, 0, 0, 0.6, 0],
    [0, 0, 0, 0.48, 0, 0, 0, 0, 0, 0, 0.65, 0, 0, 0, 0, 0],
  ];
  return {
    bpm: DEFAULT_BPM,
    pattern: [...initial, Array<number>(STEPS).fill(0), Array<number>(STEPS).fill(0)],
    tracks: kit.map(() => ({ source: 'sample', tuning: 0, decay: 0.5, tone: 0.5, color: 0.5 })),
    compressor: false,
    curves: Object.fromEntries(fx.map(({ id, initial }) => [id, Array<number>(POINTS).fill(initial)])) as Curves,
    manual: Object.fromEntries(fx.map(({ id, initial }) => [id, initial])) as Loop['manual'],
    enabled: Object.fromEntries(fx.map(({ id }) => [id, false])) as Loop['enabled'],
  };
}

export function randomizeNotes(pattern: Pattern, density: number, row?: number, random = Math.random): void {
  pattern.forEach((steps, voice) => {
    if (row !== undefined && row !== voice) return;
    for (let step = 0; step < STEPS; step++) {
      steps[step] = random() < density ? Math.round((0.3 + random() * 0.7) * 100) / 100 : 0;
    }
  });
}

export function reverseNotes(pattern: Pattern, row?: number): void {
  if (row !== undefined) pattern[row].reverse();
  else pattern.forEach(steps => steps.reverse());
}

export function valueAt(curve: number[], point: number): number {
  const phase = wrap(point, POINTS);
  const left = Math.floor(phase);
  return curve[left] + (curve[(left + 1) % POINTS] - curve[left]) * (phase - left);
}

export function parameterAt(loop: Loop, id: FxId, step: number): number {
  return loop.enabled[id] ? valueAt(loop.curves[id], step * POINTS_PER_STEP) : loop.manual[id];
}

export function randomCurve(random = Math.random): number[] {
  const curve = Array<number>(POINTS);
  const first = random();
  let left = 0;
  let start = first;
  while (left < POINTS) {
    const right = Math.min(POINTS, left + 3 + Math.floor(random() * 16));
    const end = right === POINTS ? first : random();
    for (let point = left; point < right; point++) {
      curve[point] = start + (end - start) * (point - left) / (right - left);
    }
    left = right;
    start = end;
  }
  return curve;
}

export type CurvePoint = { point: number; value: number };

export function drawSegment(curve: number[], from: CurvePoint, to: CurvePoint): void {
  const first = Math.min(from.point, to.point);
  const last = Math.max(from.point, to.point);
  for (let point = first; point <= last; point++) {
    const mix = first === last ? 1 : (point - from.point) / (to.point - from.point);
    curve[wrap(point, POINTS)] = from.value + (to.value - from.value) * mix;
  }
}

export function writeTouch(curve: number[], from: CurvePoint, to: CurvePoint): void {
  if (to.point <= from.point) {
    curve[wrap(to.point, POINTS)] = to.value;
    return;
  }
  // Each crossed cell gets the held value. The new movement belongs to the current cell.
  const first = Math.max(from.point + 1, to.point - POINTS + 1);
  for (let point = first; point < to.point; point++) curve[wrap(point, POINTS)] = from.value;
  curve[wrap(to.point, POINTS)] = to.value;
}

export function formatValue(id: FxId, value: number): string {
  switch (id) {
    case 'pitch': return (pitchCents(value) / 100).toFixed(1) + ' пт';
    case 'threshold': return (value * 48 - 48).toFixed(1) + ' dB';
    case 'ratio': return (1 + value * 19).toFixed(1) + ':1';
    case 'attack': return Math.round(100 ** value) + ' мс';
    case 'release': return Math.round(20 * 64 ** value) + ' мс';
    case 'hpf':
    case 'lpf': {
      const hz = id === 'hpf' ? 20 * 90 ** value : 250 * 72 ** value;
      return hz >= 1000 ? (hz / 1000).toFixed(1).replace('.', ',') + ' кГц' : Math.round(hz) + ' Гц';
    }
    default: return Math.round(value * 100) + '%';
  }
}
