import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLoop, drawSegment, parameterAt, POINTS, randomCurve, randomizeNotes, reverseNotes,
  valueAt, writeTouch,
} from '../src/pattern.ts';
import { Transport } from '../src/transport.ts';

test('note operations preserve all effect lanes and keep velocities on reversal', () => {
  const loop = createLoop();
  loop.curves.lpf = randomCurve();
  loop.enabled.lpf = true;
  const before = structuredClone(loop);
  reverseNotes(loop.pattern, 3);
  assert.deepEqual(loop.pattern[3], before.pattern[3].toReversed());
  assert.deepEqual(loop.pattern[2], before.pattern[2]);
  reverseNotes(loop.pattern, 3);
  assert.deepEqual(loop.pattern, before.pattern);

  randomizeNotes(loop.pattern, 0.35, 3, () => 0.2);
  assert.notDeepEqual(loop.pattern[3], before.pattern[3]);
  assert.deepEqual(loop.pattern[2], before.pattern[2]);
  const randomized = structuredClone(loop.pattern);
  reverseNotes(loop.pattern);
  reverseNotes(loop.pattern);
  assert.deepEqual(loop.pattern, randomized);
  assert.deepEqual(loop.curves, before.curves);
  assert.equal(parameterAt(loop, 'lpf', 19.5), parameterAt(before, 'lpf', 3.5));
});

test('drawing connects points in either direction and the curve closes at the loop seam', () => {
  const curve = Array<number>(POINTS).fill(0.5);
  drawSegment(curve, { point: 6, value: 0 }, { point: 2, value: 1 });
  assert.deepEqual(curve.slice(1, 8), [0.5, 1, 0.75, 0.5, 0.25, 0, 0.5]);
  curve[0] = 1;
  curve[POINTS - 1] = 0;
  assert.equal(valueAt(curve, POINTS - 0.5), 0.5);
  assert.equal(valueAt(curve, POINTS + 2), 1);
  const generated = randomCurve();
  assert.equal(generated.length, POINTS);
  assert(generated.every(value => value >= 0 && value <= 1));
});

test('touch recording wraps and writes only the cells visited while touching', () => {
  const curve = Array<number>(POINTS).fill(0.1);
  const start = { point: POINTS - 2, value: 0.65 };
  const end = { point: POINTS + 1, value: 0.9 };
  writeTouch(curve, start, start);
  writeTouch(curve, start, end);
  assert.equal(curve.filter(value => value !== 0.1).length, 4);
  assert.deepEqual(curve.slice(-2), [0.65, 0.65]);
  assert.deepEqual(curve.slice(0, 3), [0.65, 0.9, 0.1]);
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
