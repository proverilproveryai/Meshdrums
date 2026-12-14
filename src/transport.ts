import { STEPS, stepSeconds, wrap, type LoopLength } from './pattern.ts';

type Anchor = { at: number; step: number; seconds: number };

export class Transport {
  private anchors: Anchor[] = [{ at: 0, step: 0, seconds: stepSeconds(120) }];

  start(at: number, bpm: number): void {
    this.anchors = [{ at, step: 0, seconds: stepSeconds(bpm) }];
  }

  stepAt(at: number): number {
    const anchor = this.anchors.findLast(entry => entry.at <= at) ?? this.anchors[0];
    return anchor.step + (at - anchor.at) / anchor.seconds;
  }

  timeOf(step: number): number {
    const anchor = this.anchors.findLast(entry => entry.step <= step) ?? this.anchors[0];
    return anchor.at + (step - anchor.step) * anchor.seconds;
  }

  changeTempo(bpm: number, nextStep: number, now: number): void {
    const at = this.timeOf(nextStep);
    const current = Math.max(0, this.anchors.findLastIndex(anchor => anchor.at <= now));
    this.anchors = this.anchors.slice(current).filter(anchor => anchor.step < nextStep);
    this.anchors.push({ at, step: nextStep, seconds: stepSeconds(bpm) });
  }
}

type LoopAnchor = { at: number; phase: number; length: LoopLength };

export class PatternTimeline {
  private anchors: LoopAnchor[] = [{ at: 0, phase: 0, length: 16 }];

  start(length: LoopLength): void {
    this.anchors = [{ at: 0, phase: 0, length }];
  }

  position(step: number): { phase: number; length: LoopLength } {
    const anchor = this.anchors.findLast(entry => entry.at <= step) ?? this.anchors[0];
    return { phase: wrap(anchor.phase + step - anchor.at, anchor.length), length: anchor.length };
  }

  changeLength(length: LoopLength, firstUnscheduled: number): void {
    const at = Math.max(STEPS, Math.ceil(firstUnscheduled / STEPS) * STEPS);
    const previous = this.position(at - 1);
    this.anchors = this.anchors.filter(anchor => anchor.at < at);
    if (previous.length !== length) {
      const next = previous.phase + 1;
      this.anchors.push({ at, phase: next < length ? next : 0, length });
    }
  }
}
