import { pcmWav } from './wav.ts';

type RecorderMessage = { type: 'pcm'; bytes: ArrayBuffer } | { type: 'done' };

export class Recorder {
  private chunks: ArrayBuffer[] = [];
  private pending?: { resolve: (wav: Blob) => void; reject: (error: Error) => void };
  private stopping = false;

  constructor(private readonly port: MessagePort, private readonly sampleRate: number) {
    port.onmessage = ({ data }: MessageEvent<RecorderMessage>) => {
      if (!this.pending) return;
      if (data.type === 'pcm') this.chunks.push(data.bytes);
      else {
        const { resolve, reject } = this.pending;
        this.pending = undefined;
        this.stopping = false;
        try {
          resolve(pcmWav(this.chunks, sampleRate, 2));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        } finally {
          this.chunks = [];
        }
      }
    };
  }

  start(): Promise<Blob> {
    if (this.pending) throw new Error('Дубль уже записывается');
    const result = new Promise<Blob>((resolve, reject) => { this.pending = { resolve, reject }; });
    this.port.postMessage({ type: 'start' });
    return result;
  }

  stop(tailSeconds = 0): void {
    if (!this.pending || this.stopping) return;
    this.stopping = true;
    this.port.postMessage({ type: 'stop', tailFrames: Math.ceil(tailSeconds * this.sampleRate) });
  }

  fail(): void {
    this.pending?.reject(new Error('Запись прервалась из-за ошибки звука'));
    this.pending = undefined;
    this.chunks = [];
    this.stopping = false;
  }
}
