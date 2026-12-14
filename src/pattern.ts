import kit from '../kit.json' with { type: 'json' };

export { kit };
export const STEPS = 16;
export const LENGTHS = [16, 32, 64] as const;
export type LoopLength = typeof LENGTHS[number];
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
export type Page = {
  pattern: Pattern;
  curves: Curves;
  manual: Record<FxId, number>;
  enabled: Record<FxId, boolean>;
};
export type Loop = {
  bpm: number;
  length: LoopLength;
  pages: Page[];
  tracks: Track[];
  compressor: boolean;
};

export const synthControls = ['decay', 'tone', 'color'] as const;
export const VOICE_SLOTS = 4;
export const pitchCents = (value: number) => (value - 0.5) * 2400;

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export function wrap(value: number, period: number): number {
  const phase = value % period;
  return phase < 0 ? phase + period : phase;
}
export const stepSeconds = (bpm: number) => 15 / bpm;

function blankPage(): Page {
  return {
    pattern: kit.map(() => Array<number>(STEPS).fill(0)),
    curves: Object.fromEntries(fx.map(({ id, initial }) => [id, Array<number>(POINTS).fill(initial)])) as Curves,
    manual: Object.fromEntries(fx.map(({ id, initial }) => [id, initial])) as Page['manual'],
    enabled: Object.fromEntries(fx.map(({ id }) => [id, false])) as Page['enabled'],
  };
}

export function createLoop(): Loop {
  const initial = [
    [0.92, 0, 0, 0, 0, 0, 0.66, 0, 0.86, 0, 0, 0.58, 0, 0, 0, 0],
    [0, 0, 0, 0, 0.86, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.55, 0, 0, 0],
    [0.55, 0, 0.65, 0, 0.4, 0, 0, 0.5, 0.56, 0, 0.68, 0, 0.42, 0, 0, 0.46],
    [0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0, 0, 0, 0.6, 0],
    [0, 0, 0, 0.48, 0, 0, 0, 0, 0, 0, 0.65, 0, 0, 0, 0, 0],
  ];
  const pages = Array.from({ length: 4 }, blankPage);
  initial.forEach((row, index) => { pages[0].pattern[index] = row; });
  return {
    bpm: DEFAULT_BPM,
    length: 16,
    pages,
    tracks: kit.map(() => ({ source: 'sample', tuning: 0, decay: 0.5, tone: 0.5, color: 0.5 })),
    compressor: false,
  };
}

export function duplicateTarget(loop: Loop, source: number): { page: number; length: LoopLength } | undefined {
  const page = source + 1;
  const length = LENGTHS.find(steps => steps >= loop.length && page < steps / STEPS);
  return length === undefined ? undefined : { page, length };
}

export function copyToNextPage(loop: Loop, source: number) {
  const target = duplicateTarget(loop, source);
  if (!target) return undefined;
  loop.pages[target.page] = structuredClone(loop.pages[source]);
  return target;
}

export function pageHasContent(page: Page): boolean {
  return page.pattern.some(row => row.some(Boolean)) || fx.some(({ id, initial }) =>
    page.enabled[id] || page.manual[id] !== initial || page.curves[id].some(value => value !== initial));
}

export function randomizeNotes(pages: Page[], density: number, row?: number, random = Math.random): void {
  for (const { pattern } of pages) {
    pattern.forEach((steps, voice) => {
      if (row !== undefined && row !== voice) return;
      for (let step = 0; step < STEPS; step++) {
        steps[step] = random() < density ? Math.round((0.3 + random() * 0.7) * 100) / 100 : 0;
      }
    });
  }
}

export function reverseNotes(pages: Page[], row?: number): void {
  for (let voice = 0; voice < kit.length; voice++) {
    if (row !== undefined && row !== voice) continue;
    const steps = pages.flatMap(page => page.pattern[voice]).reverse();
    pages.forEach((page, index) => {
      page.pattern[voice] = steps.slice(index * STEPS, (index + 1) * STEPS);
    });
  }
}

export function locate(step: number): { page: number; offset: number } {
  return { page: Math.floor(step / STEPS), offset: step % STEPS };
}

export function notesAt(loop: Loop, step: number): { pattern: Pattern; offset: number } {
  const { page, offset } = locate(step);
  return { pattern: loop.pages[page].pattern, offset };
}

function curveValue(page: Page, id: FxId, point: number): number {
  return page.enabled[id] ? page.curves[id][point] : page.manual[id];
}

export function parameterAt(
  loop: Loop, id: FxId, step: number, nextPage = locate(wrap(Math.floor(step) + 1, loop.length)).page,
): number {
  const { page, offset } = locate(step);
  const position = offset * POINTS_PER_STEP;
  const left = Math.floor(position);
  const start = curveValue(loop.pages[page], id, left);
  const end = left + 1 < POINTS
    ? curveValue(loop.pages[page], id, left + 1)
    : curveValue(loop.pages[nextPage], id, 0);
  return start + (end - start) * (position - left);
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

export function writeTouch(
  loop: Loop, id: FxId, from: CurvePoint | undefined, to: CurvePoint, stepAt: (absoluteStep: number) => number,
): boolean {
  if (from?.point === to.point && from.value === to.value) return false;
  const write = (point: number, value: number) => {
    const { page, offset } = locate(stepAt(point / POINTS_PER_STEP));
    const target = loop.pages[page];
    target.enabled[id] = true;
    const index = Math.floor(offset * POINTS_PER_STEP);
    target.curves[id][index] = value;
  };
  // After suspension only the most recent visit to each cell matters.
  if (from) {
    const first = Math.max(from.point + 1, to.point - POINTS * loop.pages.length + 1);
    for (let point = first; point < to.point; point++) write(point, from.value);
  }
  write(to.point, to.value);
  return true;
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
