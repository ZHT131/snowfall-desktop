import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

const canvas = document.getElementById('snow-canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
let localBaseY: number | null = null;

interface Flake {
  x: number;
  y: number;
  r: number;
  speedY: number;
  swayAmp: number;
  swayPhase: number;
  alpha: number;
}

let flakes: Flake[] = [];
let targetCount = 70;
let flakeScale = 1;
const SNOW_STEP = 8;
// Windows 任务栏上沿（每块显示器一段）；读取不到时回退到原来的估算值
const CONTROL_BAR_RESERVE = 56;
const MAX_SNOW_BANK = 72;
// 雪面稍微探到任务栏上沿下面，消除缝隙
const TASKBAR_OVERLAP = 2;
interface TaskbarBase {
  x1: number;
  x2: number;
  y: number;
}
interface MonitorRect { x: number; y: number; width: number; height: number }
let taskbarBases: TaskbarBase[] = [];
let monitorRects: MonitorRect[] = [];
const monitorAt = (x: number, y: number) => monitorRects.find((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
const baseYAt = (x: number): number => {
  if (localBaseY !== null) return localBaseY;
  const seg = taskbarBases.find((s) => x >= s.x1 && x <= s.x2);
  return seg ? seg.y : canvas.height - CONTROL_BAR_RESERVE;
};
let snowHeights: number[] = [];

function initSnowHeights() {
  const cols = Math.ceil(canvas.width / SNOW_STEP) + 2;
  // Begin flush with the reported taskbar edge. The visual bank grows only
  // as flakes land, instead of appearing as a pre-existing blanket.
  snowHeights = new Array(cols).fill(0).map((_, i) => Math.max(0, 0.3 + Math.sin(i * 0.25) * 0.25 + Math.cos(i * 0.11) * 0.15));
}

function getSnowHeightAt(x: number): number {
  if (!snowHeights.length) return 16;
  const idx = Math.max(0, Math.min(snowHeights.length - 1, Math.round(x / SNOW_STEP)));
  return snowHeights[idx];
}

function addSnowAt(x: number, amount: number) {
  if (!snowHeights.length) return;
  const idx = Math.max(1, Math.min(snowHeights.length - 2, Math.round(x / SNOW_STEP)));
  snowHeights[idx] = Math.min(MAX_SNOW_BANK, snowHeights[idx] + amount);
  snowHeights[idx - 1] = Math.min(MAX_SNOW_BANK, snowHeights[idx - 1] + amount * 0.45);
  snowHeights[idx + 1] = Math.min(MAX_SNOW_BANK, snowHeights[idx + 1] + amount * 0.45);
}

function consumeSnowAt(x: number, radius: number) {
  if (!snowHeights.length) return;
  const center = Math.round(x / SNOW_STEP);
  const span = Math.max(1, Math.round(radius / SNOW_STEP));
  for (let i = center - span; i <= center + span; i++) {
    if (i >= 0 && i < snowHeights.length && snowHeights[i] > 5) {
      snowHeights[i] -= Math.min(snowHeights[i] - 5, 0.9);
    }
  }
}

function createFlake(randomY = false): Flake {
  const monitors = monitorRects.length ? monitorRects : [{ x: 0, y: 0, width: canvas.width, height: canvas.height }];
  const m = monitors[Math.floor(Math.random() * monitors.length)];
  return {
    x: m.x + Math.random() * m.width,
    y: randomY ? m.y + Math.random() * m.height : m.y - 10,
    r: (1.2 + Math.random() * 3.0) * flakeScale,
    speedY: 0.6 + Math.random() * 1.4,
    swayAmp: 0.3 + Math.random() * 0.85,
    swayPhase: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.55,
  };
}

function syncFlakes() {
  if (flakes.length < targetCount) {
    while (flakes.length < targetCount) flakes.push(createFlake(true));
  } else if (flakes.length > targetCount) {
    flakes = flakes.slice(0, targetCount);
  }
}

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  initSnowHeights();
  syncFlakes();
}

function drawSnowBank() {
  if (!snowHeights.length) return;
  if (localBaseY !== null) {
    const y = localBaseY;
    ctx.beginPath();
    ctx.moveTo(0, y - getSnowHeightAt(0));
    for (let i = 0; i < snowHeights.length; i++) ctx.lineTo(Math.min(canvas.width, i * SNOW_STEP), y - snowHeights[i]);
    ctx.lineTo(canvas.width, y + TASKBAR_OVERLAP);
    ctx.lineTo(0, y + TASKBAR_OVERLAP);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, y - MAX_SNOW_BANK, 0, y);
    grad.addColorStop(0, 'rgba(248, 250, 252, 0.9)');
    grad.addColorStop(1, 'rgba(203, 213, 225, 0.95)');
    ctx.fillStyle = grad;
    ctx.fill();
    return;
  }
  // Paint each monitor segment independently: displays can have different
  // taskbar heights and may sit above/below one another in the virtual desktop.
  const segments = taskbarBases.length ? taskbarBases : [{ x1: 0, x2: canvas.width, y: canvas.height - CONTROL_BAR_RESERVE }];
  for (const segment of segments) {
    const monitor = monitorRects.find((m) => segment.x1 >= m.x - 1 && segment.x1 < m.x + m.width + 1);
    if (monitor && (segment.y < monitor.y || segment.y > monitor.y + monitor.height)) continue;
    const left = Math.max(monitor?.x ?? 0, segment.x1);
    const right = Math.min(monitor ? monitor.x + monitor.width : canvas.width, segment.x2);
    if (right <= left || segment.y < -2 || segment.y > canvas.height + 2) continue;
    const first = Math.max(0, Math.floor(left / SNOW_STEP));
    const last = Math.min(snowHeights.length - 1, Math.ceil(right / SNOW_STEP));
    ctx.beginPath();
    ctx.moveTo(left, segment.y - getSnowHeightAt(left));
    for (let i = first; i <= last; i++) {
      const x = Math.min(right, Math.max(left, i * SNOW_STEP));
      ctx.lineTo(x, segment.y - snowHeights[i]);
    }
    ctx.lineTo(right, segment.y - getSnowHeightAt(right));
    // Close the bank just below the taskbar edge. Starting/ending the path on
    // the top snow surface caused a full-width horizontal stroke across both
    // monitors in the previous version.
    ctx.lineTo(right, segment.y + TASKBAR_OVERLAP);
    ctx.lineTo(left, segment.y + TASKBAR_OVERLAP);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, segment.y - MAX_SNOW_BANK, 0, segment.y);
    grad.addColorStop(0, 'rgba(248, 250, 252, 0.9)');
    grad.addColorStop(1, 'rgba(203, 213, 225, 0.95)');
    ctx.fillStyle = grad;
    ctx.fill();
  }
}

function loop() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawSnowBank();

  for (const f of flakes) {
    f.y += f.speedY;
    f.swayPhase += 0.018;
    f.x += Math.sin(f.swayPhase) * f.swayAmp;
    const monitor = localBaseY !== null ? { x: 0, y: 0, width: canvas.width, height: canvas.height } : monitorAt(f.x, f.y);
    if (!monitor) {
      f.x += f.x < 0 ? 10 : -10;
      f.y = -10;
      continue;
    }
    const groundY = baseYAt(f.x) - getSnowHeightAt(f.x);
    if (f.y >= groundY) {
      addSnowAt(f.x, f.r * 0.12);
      f.y = -8;
      f.x = monitor.x + Math.random() * monitor.width;
    }
    if (f.x > canvas.width + 10) f.x = -5;
    if (f.x < -10) f.x = canvas.width + 5;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(241, 245, 249, ${f.alpha})`;
    ctx.fill();
  }
  requestAnimationFrame(loop);
}

window.addEventListener('resize', resize);
resize();
loop();

listen<{ count: number; scale: number }>('snow-density-changed', (e) => {
  const prevScale = flakeScale || 1;
  flakeScale = e.payload.scale || 1;
  targetCount = e.payload.count;
  if (prevScale !== flakeScale) {
    for (const f of flakes) f.r = Math.max(0.5, f.r * flakeScale / prevScale);
  }
  syncFlakes();
});
setInterval(() => {
  invoke<[number, number]>('get_snow_density').then(([count, scale]) => {
    if (count === targetCount && scale === flakeScale) return;
    const previous = flakeScale || 1;
    targetCount = count;
    flakeScale = scale;
    for (const flake of flakes) flake.r = Math.max(0.5, flake.r * scale / previous);
    syncFlakes();
  }).catch(() => {});
}, 1000);

listen<{ x: number; radius: number }>('snow-consumed', (e) => {
  consumeSnowAt(e.payload.x, e.payload.radius);
});

listen<TaskbarBase[]>('taskbar-bases-changed', (e) => {
  taskbarBases = e.payload;
});
listen<MonitorRect[]>('monitor-rects-changed', (e) => { monitorRects = e.payload; syncFlakes(); });
invoke<TaskbarBase[]>('get_taskbar_bases')
  .then((bases) => { if (bases.length) taskbarBases = bases; })
  .catch(() => {});
invoke<MonitorRect[]>('get_monitor_rects').then((rects) => { if (rects.length) monitorRects = rects; }).catch(() => {});
invoke<{ y: number }>('get_snow_screen').then((screen) => { if (screen) localBaseY = screen.y; }).catch(() => {});
