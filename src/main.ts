import '@fontsource-variable/golos-text';
import './style.css';
import { AudioEngine } from './audio.ts';
import { exportLoop } from './export.ts';
import {
  clamp, createLoop, drawSegment, formatValue, fx, kit, MAX_BPM, MIN_BPM, parameterAt,
  POINTS, POINTS_PER_STEP, randomCurve, randomizeNotes, reverseNotes, STEPS, wrap, writeTouch,
  synthControls, type CurvePoint, type FxGroup, type FxId, type KnobValues,
} from './pattern.ts';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const loop = createLoop();
const touch: KnobValues = {};
const touches = new Map<FxId, CurvePoint>();
let engine: AudioEngine | undefined;
let selectedRow = 0;
let lane: FxId = 'hpf';
let group: FxGroup = 'drum';
const selectedLane: Record<FxGroup, FxId> = { drum: 'hpf', post: 'shimmerMix' };
let recording = false;

const status = byId<HTMLParagraphElement>('status');
const play = byId<HTMLButtonElement>('play');
const download = byId<HTMLButtonElement>('export');
const record = byId<HTMLButtonElement>('record');
const take = byId<HTMLButtonElement>('take');
const takeLabel = byId('take-label');
const djfx = byId<HTMLButtonElement>('djfx');
const loopSize = byId<HTMLSelectElement>('loop-size');
const loopSpeed = byId<HTMLSelectElement>('loop-speed');
const trackSource = byId<HTMLSelectElement>('track-source');
const trackPitch = byId<HTMLInputElement>('track-pitch');
const trackPitchValue = byId<HTMLOutputElement>('track-pitch-value');
const trackKnobs = synthControls.map(key => [key, byId<HTMLInputElement>('track-' + key)] as const);
const tempo = byId<HTMLInputElement>('tempo');
const density = byId<HTMLInputElement>('density');
const densityValue = byId<HTMLOutputElement>('density-value');
const stepGrid = byId<HTMLDivElement>('steps');
const knobPanel = byId<HTMLDivElement>('knobs');
const laneSelect = byId<HTMLSelectElement>('lane');
const automation = byId<HTMLInputElement>('automation');
const canvas = byId<HTMLCanvasElement>('curve');
const paint = canvas.getContext('2d')!;
let graphPoint = 0;
let graphKeyboard = false;
let graphDirty = true;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function button(label: string, className: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.className = className;
  return element;
}

const heads = Array.from({ length: STEPS }, (_, step) => {
  const head = document.createElement('span');
  head.className = 'step-head';
  head.textContent = String(step + 1).padStart(2, '0');
  head.setAttribute('aria-hidden', 'true');
  return head;
});
const corner = document.createElement('span');
corner.className = 'step-corner';
corner.setAttribute('aria-hidden', 'true');
stepGrid.append(corner, ...heads);

let activePad: HTMLButtonElement | undefined;
const rowButtons: HTMLButtonElement[] = [];
const pads = kit.map(({ label }, row) => {
  const rowButton = button(label, 'row-button');
  rowButton.setAttribute('aria-label', 'Выбрать ряд ' + label);
  rowButton.addEventListener('click', () => {
    selectedRow = row;
    showSelection();
  });
  rowButtons.push(rowButton);
  const rowPads = Array.from({ length: STEPS }, (_, step) => {
    const pad = button('', 'pad');
    pad.dataset.row = String(row);
    pad.dataset.step = String(step);
    pad.classList.toggle('beat', step % 4 === 0);
    pad.tabIndex = -1;
    pad.addEventListener('click', () => {
      loop.pattern[row][step] = loop.pattern[row][step] ? 0 : 0.8;
      updatePad(pad, row, step);
    });
    pad.addEventListener('focus', () => {
      if (activePad) activePad.tabIndex = -1;
      activePad = pad;
      pad.tabIndex = 0;
    });
    pad.addEventListener('keydown', event => {
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
        Home: [0, -step], End: [0, STEPS - 1 - step],
      };
      const move = moves[event.key];
      if (!move) return;
      event.preventDefault();
      pads[clamp(row + move[0], 0, kit.length - 1)][clamp(step + move[1], 0, STEPS - 1)].focus();
    });
    return pad;
  });
  stepGrid.append(rowButton, ...rowPads);
  return rowPads;
});
activePad = pads[0][0];
activePad.tabIndex = 0;

function updatePad(pad: HTMLButtonElement, row: number, step: number): void {
  const velocity = loop.pattern[row][step];
  pad.style.setProperty('--velocity', String(velocity));
  pad.setAttribute('aria-pressed', String(velocity > 0));
  pad.setAttribute('aria-label', kit[row].label + ', шаг ' + (step + 1));
  pad.title = velocity ? 'Сила удара ' + Math.round(100 * velocity) + '%' : '';
}

function showPattern(): void {
  pads.forEach((rowPads, row) => rowPads.forEach((pad, step) => updatePad(pad, row, step)));
}

function showSelection(): void {
  rowButtons.forEach((element, row) => element.setAttribute('aria-pressed', String(row === selectedRow)));
  byId('row-title').textContent = kit[selectedRow].label;
  byId('track-title').textContent = kit[selectedRow].label;
  byId('track-color-label').textContent = kit[selectedRow].character;
  const track = loop.tracks[selectedRow];
  trackSource.value = track.source;
  trackPitch.value = String(track.tuning);
  trackPitchValue.value = track.tuning.toFixed(1) + ' пт';
  byId('synth-controls').hidden = track.source !== 'synth';
  for (const [key, input] of trackKnobs) input.value = String(track[key]);
}

trackSource.addEventListener('change', () => {
  loop.tracks[selectedRow].source = trackSource.value === 'synth' ? 'synth' : 'sample';
  showSelection();
});
trackPitch.addEventListener('input', () => {
  loop.tracks[selectedRow].tuning = trackPitch.valueAsNumber;
  trackPitchValue.value = trackPitch.valueAsNumber.toFixed(1) + ' пт';
  engine?.refreshTrack(selectedRow);
});
for (const [key, input] of trackKnobs) {
  input.addEventListener('input', () => {
    loop.tracks[selectedRow][key] = input.valueAsNumber;
    engine?.refreshTrack(selectedRow);
  });
}
byId<HTMLInputElement>('compressor').addEventListener('change', event => {
  loop.compressor = (event.currentTarget as HTMLInputElement).checked;
  engine?.refreshCompressor();
});

function setStatus(message = ''): void {
  status.textContent = message;
}

for (const [suffix, currentRow] of [['row', true], ['all', false]] as const) {
  byId('random-' + suffix).addEventListener('click', () => {
    randomizeNotes(loop.pattern, density.valueAsNumber / 100, currentRow ? selectedRow : undefined);
    showPattern();
    setStatus(currentRow ? kit[selectedRow].label + ' · новый рисунок' : 'Паттерн обновлён');
  });
  byId('reverse-' + suffix).addEventListener('click', () => {
    reverseNotes(loop.pattern, currentRow ? selectedRow : undefined);
    showPattern();
    setStatus(currentRow ? kit[selectedRow].label + ' · реверс ряда' : 'Паттерн в обратном порядке');
  });
}

density.addEventListener('input', () => { densityValue.value = density.value + '%'; });
tempo.addEventListener('change', () => {
  const bpm = Number.isFinite(tempo.valueAsNumber) ? Math.round(clamp(tempo.valueAsNumber, MIN_BPM, MAX_BPM)) : loop.bpm;
  tempo.value = String(bpm);
  if (bpm === loop.bpm) return;
  loop.bpm = bpm;
  engine?.setTempo();
});

function armRecord(armed: boolean): void {
  if (!armed) {
    for (const id of touches.keys()) finishTouch(id);
  }
  recording = armed;
  record.setAttribute('aria-pressed', String(armed));
  if (armed && !engine?.running) setStatus('Запусти луп и поверни ноб для записи.');
  else setStatus();
}
record.addEventListener('click', () => armRecord(!recording));

let takeState: 'idle' | 'recording' | 'finishing' = 'idle';
let held: number | 'keyboard' | undefined;

function updateTransport(): void {
  const running = engine?.running ?? false;
  play.textContent = running ? 'Стоп' : 'Пуск';
  play.setAttribute('aria-pressed', String(running));
  djfx.disabled = !running;
  take.disabled = !running || takeState === 'finishing';
  take.setAttribute('aria-pressed', String(takeState === 'recording'));
  takeLabel.textContent = takeState === 'idle' ? 'Записать дубль'
    : takeState === 'recording' ? 'Остановить дубль' : 'Подготовка дубля…';
}

function holdLooper(token: number | 'keyboard'): void {
  if (held !== undefined || !engine?.running) return;
  held = token;
  engine.pressLooper(Number(loopSize.value), Number(loopSpeed.value));
  djfx.setAttribute('aria-pressed', 'true');
}

function releaseLooper(token?: number | 'keyboard'): void {
  if (held === undefined || (token !== undefined && token !== held)) return;
  held = undefined;
  engine?.releaseLooper();
  djfx.setAttribute('aria-pressed', 'false');
}

djfx.addEventListener('pointerdown', event => {
  if (event.button !== 0 || held !== undefined) return;
  djfx.setPointerCapture(event.pointerId);
  holdLooper(event.pointerId);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  djfx.addEventListener(type, event => releaseLooper(event.pointerId));
}
const isHoldKey = (event: KeyboardEvent) => event.code === 'Space' || event.code === 'Enter';
djfx.addEventListener('keydown', event => {
  if (isHoldKey(event)) {
    event.preventDefault();
    holdLooper('keyboard');
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    loopSpeed.selectedIndex = clamp(loopSpeed.selectedIndex + (event.key === 'ArrowLeft' ? -1 : 1), 0, loopSpeed.length - 1);
    engine?.speedLooper(Number(loopSpeed.value));
  }
});
djfx.addEventListener('keyup', event => {
  if (isHoldKey(event)) {
    event.preventDefault();
    releaseLooper('keyboard');
  }
});
djfx.addEventListener('blur', () => releaseLooper('keyboard'));
window.addEventListener('blur', () => releaseLooper());
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseLooper(); });
loopSpeed.addEventListener('change', () => engine?.speedLooper(Number(loopSpeed.value)));

function saveWav(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

take.addEventListener('click', async () => {
  if (!engine?.running) return;
  if (takeState === 'recording') {
    takeState = 'finishing';
    engine.stopTake();
    updateTransport();
    return;
  }
  if (takeState !== 'idle') return;
  takeState = 'recording';
  updateTransport();
  setStatus('Идёт запись дубля');
  try {
    const blob = await engine.recordTake();
    saveWav(blob, 'meshdrums-take-' + new Date().toISOString().replace(/[:.]/g, '-') + '.wav');
    setStatus('Дубль сохранён');
  } catch (error) {
    setStatus(describe(error));
  } finally {
    takeState = 'idle';
    updateTransport();
  }
});

play.addEventListener('click', async () => {
  if (engine?.running) {
    for (const { id } of fx) finishTouch(id);
    releaseLooper();
    if (takeState === 'recording') takeState = 'finishing';
    engine.stop();
    updateTransport();
    setStatus();
    return;
  }
  play.disabled = true;
  setStatus('Загрузка аудио…');
  try {
    engine ??= await AudioEngine.open(loop, touch, () => {
      releaseLooper();
      engine = undefined;
      for (const { id } of fx) finishTouch(id);
      updateTransport();
      setStatus('Звук прервался. Нажмите «Пуск», чтобы повторить.');
    });
    await engine.start();
    updateTransport();
    setStatus();
  } catch (error) {
    setStatus(describe(error) + '. Нажмите «Пуск», чтобы повторить.');
  } finally {
    play.disabled = false;
  }
});

download.addEventListener('click', async () => {
  const snapshot = structuredClone(loop);
  download.disabled = true;
  setStatus('Подготовка WAV…');
  try {
    saveWav(await exportLoop(snapshot), 'meshdrums-' + snapshot.bpm + 'bpm.wav');
    setStatus('WAV готов · ' + (240 / snapshot.bpm).toLocaleString('ru', { maximumFractionDigits: 3 }) + ' с');
  } catch (error) {
    setStatus('Ошибка экспорта. ' + describe(error));
  } finally {
    download.disabled = false;
  }
});

function setLane(id: FxId): void {
  lane = id;
  selectedLane[group] = id;
  laneSelect.value = id;
  automation.checked = loop.enabled[id];
  canvas.setAttribute('aria-label', 'Кривая автоматизации ' + fx.find(effect => effect.id === id)!.label);
  graphDirty = true;
}

function updateCurve(): void {
  graphDirty = true;
  engine?.refreshFx();
}

function pointNow(): number {
  return Math.floor((engine?.step ?? 0) * POINTS_PER_STEP);
}

function recordValue(id: FxId, value: number): void {
  const to = { point: pointNow(), value };
  const from = touches.get(id) ?? to;
  if (touches.has(id) && from.point === to.point && from.value === value) return;
  loop.enabled[id] = true;
  if (lane === id) {
    automation.checked = true;
    graphDirty = true;
  }
  writeTouch(loop.curves[id], from, to);
  touches.set(id, to);
}

function moveKnob(id: FxId, value: number): void {
  if (recording && engine?.running) recordValue(id, value);
  if (!loop.enabled[id]) loop.manual[id] = value;
  touch[id] = value;
  engine?.refreshFx();
}

function finishTouch(id: FxId): void {
  if (touch[id] === undefined) return;
  if (touches.has(id)) recordValue(id, touch[id]);
  touches.delete(id);
  delete touch[id];
  engine?.refreshFx();
}

const knobViews = fx.map(({ id, label, initial, group: fxGroup }) => {
  const shell = document.createElement('div');
  shell.className = 'knob';
  const title = document.createElement('span');
  title.textContent = label;
  const dial = document.createElement('span');
  dial.className = 'dial';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = '1';
  input.step = '0.01';
  input.value = String(initial);
  input.setAttribute('aria-label', label);
  const valueLabel = document.createElement('output');
  dial.append(input);
  shell.append(title, dial, valueLabel);
  knobPanel.append(shell);

  let drag: { pointer: number; x: number; y: number; start: number } | undefined;
  input.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0) return;
    event.preventDefault();
    input.focus();
    setLane(id);
    const start = touch[id] ?? parameterAt(loop, id, engine?.step ?? 0);
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start };
    input.setPointerCapture(event.pointerId);
  });
  input.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const delta = (event.clientX - drag.x) - (event.clientY - drag.y);
    if (touch[id] === undefined && Math.abs(delta) < 2) return;
    moveKnob(id, clamp(drag.start + delta / 155, 0, 1));
  });
  function release(event: PointerEvent): void {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    finishTouch(id);
  }
  input.addEventListener('pointerup', release);
  input.addEventListener('pointercancel', release);
  input.addEventListener('lostpointercapture', release);
  input.addEventListener('input', () => {
    setLane(id);
    moveKnob(id, input.valueAsNumber);
  });
  input.addEventListener('keyup', () => finishTouch(id));
  input.addEventListener('blur', () => finishTouch(id));

  return { id, group: fxGroup, shell, input, dial, valueLabel, lastValue: -1 };
});

function setFxGroup(next: FxGroup): void {
  if (next !== 'post') releaseLooper();
  group = next;
  byId('fx-drum').setAttribute('aria-pressed', String(group === 'drum'));
  byId('fx-post').setAttribute('aria-pressed', String(group === 'post'));
  byId('post-tools').hidden = group !== 'post';
  for (const view of knobViews) view.shell.hidden = view.group !== group;
  laneSelect.replaceChildren(...fx.filter(effect => effect.group === group).map(({ id, label }) => {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = label;
    return option;
  }));
  setLane(selectedLane[group]);
}

byId('fx-drum').addEventListener('click', () => setFxGroup('drum'));
byId('fx-post').addEventListener('click', () => setFxGroup('post'));

laneSelect.addEventListener('change', () => setLane(laneSelect.value as FxId));
automation.addEventListener('change', () => {
  if (!automation.checked) loop.manual[lane] = parameterAt(loop, lane, engine?.step ?? 0);
  loop.enabled[lane] = automation.checked;
  updateCurve();
});
byId('random-fx').addEventListener('click', () => {
  loop.curves[lane] = randomCurve();
  loop.enabled[lane] = true;
  automation.checked = true;
  updateCurve();
});

function drawGraph(position: number): void {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  paint.setTransform(dpr, 0, 0, dpr, 0, 0);
  paint.clearRect(0, 0, width, height);
  const y = (value: number) => 8 + (height - 16) * (1 - value);
  for (let step = 1; step < STEPS; step++) {
    const x = width * step / STEPS;
    paint.beginPath();
    paint.strokeStyle = step % 4 === 0 ? '#ada99f' : '#dad4c6';
    paint.moveTo(x, 0);
    paint.lineTo(x, height);
    paint.stroke();
  }
  paint.beginPath();
  paint.strokeStyle = '#dad4c6';
  paint.moveTo(0, height / 2);
  paint.lineTo(width, height / 2);
  paint.stroke();

  const curve = loop.curves[lane];
  paint.beginPath();
  paint.moveTo(0, y(curve[0]));
  for (let point = 1; point <= POINTS; point++) {
    paint.lineTo(width * point / POINTS, y(curve[point % POINTS]));
  }
  paint.strokeStyle = loop.enabled[lane] ? '#002fa7' : '#706c63';
  paint.lineWidth = 2;
  paint.stroke();
  paint.lineTo(width, height);
  paint.lineTo(0, height);
  paint.fillStyle = loop.enabled[lane] ? '#002fa713' : '#706c6314';
  paint.fill();

  if (engine?.running) {
    const x = width * position / STEPS;
    paint.beginPath();
    paint.moveTo(x, 0);
    paint.lineTo(x, height);
    paint.lineWidth = 1;
    paint.strokeStyle = '#15140f';
    paint.stroke();
  }

  if (graphKeyboard) {
    paint.beginPath();
    paint.arc(width * graphPoint / POINTS, y(curve[graphPoint]), 4, 0, 2 * Math.PI);
    paint.fillStyle = '#15140f';
    paint.fill();
  }
}

let drawing: { pointer: number; lane: FxId; last: CurvePoint } | undefined;

function pointAt(event: PointerEvent): CurvePoint {
  const { left, top, width, height } = canvas.getBoundingClientRect();
  return {
    point: clamp(Math.round((event.clientX - left) * POINTS / width), 0, POINTS - 1),
    value: clamp(1 - (event.clientY - top - 8) / (height - 16), 0, 1),
  };
}

function editGraph(id: FxId, from: CurvePoint, to: CurvePoint): void {
  drawSegment(loop.curves[id], from, to);
  loop.enabled[id] = true;
  if (lane === id) automation.checked = true;
  updateCurve();
}

canvas.addEventListener('pointerdown', event => {
  if (drawing || event.button !== 0) return;
  canvas.focus();
  graphKeyboard = false;
  const point = pointAt(event);
  drawing = { pointer: event.pointerId, lane, last: point };
  canvas.setPointerCapture(event.pointerId);
  editGraph(lane, point, point);
});
canvas.addEventListener('pointermove', event => {
  if (drawing?.pointer !== event.pointerId) return;
  const point = pointAt(event);
  editGraph(drawing.lane, drawing.last, point);
  drawing.last = point;
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  canvas.addEventListener(type, event => { if (drawing?.pointer === event.pointerId) drawing = undefined; });
}

canvas.addEventListener('focus', () => { graphKeyboard = true; graphDirty = true; });
canvas.addEventListener('blur', () => { graphKeyboard = false; graphDirty = true; });
canvas.addEventListener('keydown', event => {
  const shift = event.shiftKey ? POINTS_PER_STEP : 1;
  const positions: Record<string, number> = {
    ArrowLeft: graphPoint - shift, ArrowRight: graphPoint + shift, Home: 0, End: POINTS - 1,
  };
  const position = positions[event.key];
  if (position !== undefined) graphPoint = clamp(position, 0, POINTS - 1);
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const delta = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 0.1 : 0.025);
    const to = { point: graphPoint, value: clamp(loop.curves[lane][graphPoint] + delta, 0, 1) };
    editGraph(lane, to, to);
  } else return;
  event.preventDefault();
  graphKeyboard = true;
  graphDirty = true;
  setStatus('Шаг ' + (Math.floor(graphPoint / POINTS_PER_STEP) + 1) + ' · ' + formatValue(lane, loop.curves[lane][graphPoint]));
});

let lastStep = -1;

function frame(): void {
  const running = engine?.running ?? false;
  const step = engine?.step ?? 0;
  const position = wrap(step, STEPS);
  const active = running ? Math.floor(position) : -1;
  if (active !== lastStep) {
    heads[lastStep]?.classList.remove('playing');
    heads[active]?.classList.add('playing');
    for (const row of pads) {
      row[lastStep]?.classList.remove('playing');
      row[active]?.classList.add('playing');
    }
    lastStep = active;
    graphDirty = true;
  }
  if (running) {
    for (const [id] of touches) recordValue(id, touch[id]!);
  }
  for (const view of knobViews) {
    const value = touch[view.id] ?? parameterAt(loop, view.id, step);
    if (value === view.lastValue) continue;
    view.lastValue = value;
    view.dial.style.setProperty('--angle', (value * 270 - 135) + 'deg');
    const formatted = formatValue(view.id, value);
    view.input.setAttribute('aria-valuetext', formatted);
    view.input.value = String(value);
    view.valueLabel.value = formatted;
  }
  if (running || graphDirty) {
    drawGraph(position);
    graphDirty = false;
  }
  requestAnimationFrame(frame);
}

new ResizeObserver(() => { graphDirty = true; }).observe(canvas);
showPattern();
showSelection();
setFxGroup('drum');
updateTransport();
requestAnimationFrame(frame);
