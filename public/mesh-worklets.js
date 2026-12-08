class DjfxLooper extends AudioWorkletProcessor {
  constructor() {
    super();
    this.history = new Float32Array(Math.ceil(sampleRate * 2));
    this.fade = Math.max(1, Math.round(sampleRate * 0.004));
    this.write = 0;
    this.filled = 0;
    this.captured = 0;
    this.phase = 0;
    this.speed = 1;
    this.held = false;
    this.mix = 0;
    this.wrapped = false;

    this.port.onmessage = ({ data }) => {
      if (data.type === 'reset') {
        this.filled = 0;
        this.held = false;
        this.mix = 0;
      } else if (data.type === 'press' && !this.held) {
        this.captured = Math.max(2, Math.min(this.history.length, Math.round(data.seconds * sampleRate)));
        this.speed = data.speed;
        this.phase = this.speed < 0 ? this.captured - 1 : 0;
        this.held = true;
        this.wrapped = false;
      } else if (data.type === 'release') {
        this.held = false;
      } else if (data.type === 'speed') {
        this.speed = data.speed;
        this.wrapped = false;
      }
    };
  }

  read(offset) {
    const distance = this.captured - offset;
    if (distance > this.filled) return 0;
    return this.history[(this.write + this.history.length - distance) % this.history.length];
  }

  nextWet() {
    const left = Math.floor(this.phase);
    const fraction = this.phase - left;
    const first = this.read(left);
    const second = this.read(Math.min(left + 1, this.captured - 1));
    let wet = first + fraction * (second - first);
    // Bring each wrap out of the last sample on the previous side of the seam.
    const reverse = this.speed < 0;
    const seamDistance = reverse ? Math.max(0, this.captured - 1 - this.phase) : this.phase;
    const width = Math.min(this.captured / 4, this.fade * Math.abs(this.speed));
    if (this.wrapped && seamDistance < width) {
      const edge = this.read(reverse ? 0 : this.captured - 1);
      wet = edge + (wet - edge) * seamDistance / width;
    }
    const next = this.phase + this.speed;
    if (next < 0 || next >= this.captured) this.wrapped = true;
    this.phase = (next + this.captured) % this.captured;
    return wet;
  }

  process([input], [output]) {
    const dry = input?.[0];
    const [left, right] = output;
    for (let index = 0; index < left.length; index++) {
      const sample = dry?.[index] ?? 0;
      const previous = this.mix;
      if (this.held) this.mix = Math.min(1, this.mix + 1 / this.fade);
      else this.mix = Math.max(0, this.mix - 1 / this.fade);
      if (this.mix === 0 && previous === 0) {
        this.history[this.write] = sample;
        this.write = (this.write + 1) % this.history.length;
        this.filled = Math.min(this.history.length, this.filled + 1);
      }
      const result = this.mix ? sample * (1 - this.mix) + this.nextWet() * this.mix : sample;
      left[index] = result;
      right[index] = result;
    }
    return true;
  }
}

const CHUNK_FRAMES = 4096;
class PcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.frames = 0;
    this.remaining = Infinity;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start') {
        this.chunk = new DataView(new ArrayBuffer(CHUNK_FRAMES * 4));
        this.frames = 0;
        this.recording = true;
        this.remaining = Infinity;
      } else if (data.type === 'stop' && this.recording) {
        this.remaining = data.tailFrames;
        if (!this.remaining) this.finish();
      }
    };
  }

  sendChunk() {
    if (!this.frames) return;
    const bytes = this.frames === CHUNK_FRAMES ? this.chunk.buffer : this.chunk.buffer.slice(0, this.frames * 4);
    this.port.postMessage({ type: 'pcm', bytes }, [bytes]);
    this.frames = 0;
  }

  finish() {
    this.sendChunk();
    this.recording = false;
    this.port.postMessage({ type: 'done' });
  }

  write(offset, value) {
    const sample = Math.max(-1, Math.min(1, value));
    this.chunk.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }

  process([input], [output]) {
    const [left, right] = output;
    const sourceLeft = input?.[0];
    const sourceRight = input?.[1] ?? sourceLeft;
    for (let index = 0; index < left.length; index++) {
      left[index] = sourceLeft?.[index] ?? 0;
      right[index] = sourceRight?.[index] ?? 0;
      if (!this.recording) continue;
      this.write(this.frames * 4, left[index]);
      this.write(this.frames * 4 + 2, right[index]);
      if (++this.frames === CHUNK_FRAMES) {
        this.sendChunk();
        this.chunk = new DataView(new ArrayBuffer(CHUNK_FRAMES * 4));
      }
      if (--this.remaining === 0) this.finish();
    }
    return true;
  }
}

registerProcessor('mesh-djfx', DjfxLooper);
registerProcessor('mesh-recorder', PcmRecorder);
