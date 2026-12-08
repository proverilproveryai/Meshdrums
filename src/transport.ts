import { stepSeconds } from './pattern.ts';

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
