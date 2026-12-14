import assert from 'node:assert/strict';
import test from 'node:test';
import {
  copyToNextPage, createLoop, drawSegment, duplicateTarget, pageHasContent, parameterAt, POINTS,
  randomCurve, randomizeNotes, reverseNotes, writeTouch,
} from '../src/pattern.ts';
import { PatternTimeline, Transport } from '../src/transport.ts';

test('row and whole-pattern operations preserve the curves and reverse velocities across pages', () => {
  const loop = createLoop();
  loop.length = 32;
  const pages = loop.pages.slice(0, 2);
  pages[0].curves.lpf = randomCurve();
  pages[0].enabled.lpf = true;
  pages[1].pattern[3][0] = 0.771;
  const before = structuredClone(pages);
  reverseNotes([pages[0]], 3);
  assert.deepEqual(pages[0].pattern[3], before[0].pattern[3].toReversed());
  assert.deepEqual(pages[0].pattern[2], before[0].pattern[2]);
  assert.deepEqual(pages[1], before[1]);
  reverseNotes([pages[0]], 3);
  assert.deepEqual(pages, before);

  randomizeNotes([pages[0]], 0.35, 3, () => 0.2);
  assert.notDeepEqual(pages[0].pattern[3], before[0].pattern[3]);
  assert.deepEqual(pages[0].pattern[2], before[0].pattern[2]);
  const randomized = structuredClone(pages);
  reverseNotes(pages);
  assert.equal(pages[0].pattern[3][15], 0.771);
  assert.deepEqual(pages.map(page => page.curves), before.map(page => page.curves));
  reverseNotes(pages);
  assert.deepEqual(pages, randomized);
});

test('duplicating an entire page is independent and can grow 16 to 32 to 64', () => {
  const loop = createLoop();
  const original = loop.pages[0];
  original.manual.hpf = 0.6;
  original.enabled.lpf = true;
  original.curves.lpf[0] = 0.2;
  assert.equal(pageHasContent(loop.pages[1]), false);
  assert.deepEqual(copyToNextPage(loop, 0), { page: 1, length: 32 });
  assert.equal(pageHasContent(loop.pages[1]), true);
  assert.deepEqual(loop.pages[1], original);
  loop.pages[1].curves.lpf[0] = 0.9;
  loop.pages[1].pattern[0][0] = 0;
  assert.equal(original.curves.lpf[0], 0.2);
  assert.equal(original.pattern[0][0], 0.92);
  loop.length = 32;
  assert.deepEqual(copyToNextPage(loop, 1), { page: 2, length: 64 });
  loop.length = 64;
  assert.equal(duplicateTarget(loop, 3), undefined);
  loop.length = 16;
  assert.equal(loop.pages[2].curves.lpf[0], 0.9);
  loop.pages[3].curves.hpf[11] = 0.25;
  assert.equal(pageHasContent(loop.pages[3]), true);
});

test('drawing connects points, and playback connects adjacent pages and the loop seam', () => {
  const loop = createLoop();
  loop.length = 32;
  const [first, second] = loop.pages;
  const curve = first.curves.lpf;
  curve.fill(0.5);
  drawSegment(curve, { point: 6, value: 0 }, { point: 2, value: 1 });
  assert.deepEqual(curve.slice(1, 8), [0.5, 1, 0.75, 0.5, 0.25, 0, 0.5]);
  first.enabled.lpf = true;
  curve[0] = 0;
  curve[POINTS - 1] = 0;
  second.manual.lpf = 1;
  assert.equal(parameterAt(loop, 'lpf', 16 - 1 / 16), 0.5);
  assert.equal(parameterAt(loop, 'lpf', 32 - 1 / 16), 0.5);
  const generated = randomCurve();
  assert.equal(generated.length, POINTS);
  assert(generated.every(value => value >= 0 && value <= 1));
});

test('touch recording writes to the actual pages on both sides of a boundary', () => {
  const loop = createLoop();
  const timeline = new PatternTimeline();
  timeline.start(32);
  const stepAt = (step: number) => timeline.position(step).phase;
  for (const point of [POINTS - 2, 2 * POINTS - 2]) {
    const start = { point, value: 0.65 };
    const end = { point: point + 3, value: 0.9 };
    writeTouch(loop, 'hpf', undefined, start, stepAt);
    writeTouch(loop, 'hpf', start, end, stepAt);
  }
  for (const page of loop.pages.slice(0, 2)) {
    assert.equal(page.enabled.hpf, true);
    assert.equal(page.curves.hpf.filter(Boolean).length, 4);
    assert.deepEqual(page.curves.hpf.slice(-2), [0.65, 0.65]);
    assert.deepEqual(page.curves.hpf.slice(0, 3), [0.65, 0.9, 0]);
  }
  assert.equal(loop.pages[2].enabled.hpf, false);
});

test('length changes at the first unscheduled page boundary and shrinking wraps to page one', () => {
  const timeline = new PatternTimeline();
  timeline.start(16);
  timeline.changeLength(32, 7);
  assert.deepEqual(timeline.position(15.875), { phase: 15.875, length: 16 });
  assert.deepEqual(timeline.position(16), { phase: 16, length: 32 });
  timeline.changeLength(64, 21);
  assert.deepEqual(timeline.position(32), { phase: 32, length: 64 });
  timeline.changeLength(32, 35);
  assert.deepEqual(timeline.position(48), { phase: 0, length: 32 });
  timeline.changeLength(16, 65);
  timeline.changeLength(32, 67);
  assert.deepEqual(timeline.position(80), { phase: 0, length: 32 });
});

const closeTo = (actual: number, expected: number) => assert(Math.abs(actual - expected) < 1e-10);

test('tempo changes preserve phase and commit on the first unscheduled step', () => {
  const clock = new Transport();
  clock.start(10, 120);
  closeTo(clock.stepAt(10.125), 1);
  clock.changeTempo(60, 2, 10.125);
  clock.changeTempo(200, 3, 10.22);
  closeTo(clock.stepAt(10.24), 1.92);
  closeTo(clock.stepAt(10.375), 2.5);
  closeTo(clock.timeOf(3), 10.5);
  closeTo(clock.stepAt(10.5), 3);
  closeTo(clock.timeOf(4), 10.575);
  clock.changeTempo(100, 4, 10.55);
  closeTo(clock.stepAt(10.575), 4);
  closeTo(clock.timeOf(5), 10.725);
  clock.start(12, 100);
  closeTo(clock.stepAt(12), 0);
});
