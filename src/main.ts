import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';

interface HitBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlacedSnowman {
  id: number;
  x: number;
  y: number;
  stage: number;
  hatIdx: number;
  scarfIdx: number;
  faceIdx: number;
  dizzy: boolean;
  quote: string;
  justPopped: boolean;
  justHit: boolean;
  hitCount: number;
  hitWindowStart: number;
}

const AudioEngine = {
  ctx: null as AudioContext | null,
  enabled: true,
  init() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) this.ctx = new Ctx();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  },
  playChime(freq = 880, duration = 0.35) {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  },
  playThud() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.14);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  },
  playJingle() {
    [659.25, 659.25, 659.25, 783.99, 523.25, 587.33, 659.25].forEach((n, i) => {
      setTimeout(() => this.playChime(n, 0.25), i * 110);
    });
  },
};

const THEMES = [
  { name: '经典红金', colors: ['#ef4444', '#fbbf24', '#dc2626', '#fde047', '#f97316'] },
  { name: '冰雪蓝银', colors: ['#38bdf8', '#e2e8f0', '#60a5fa', '#bae6fd', '#818cf8'] },
  { name: '糖果马卡龙', colors: ['#f472b6', '#a78bfa', '#34d399', '#fcd34d', '#fb7185'] },
  { name: '姜饼暖冬', colors: ['#d97706', '#fef3c7', '#b45309', '#f59e0b', '#fb923c'] },
];
const LIGHT_MODES = [
  { id: 'warm', name: '暖黄呼吸' },
  { id: 'rainbow', name: '彩虹派对' },
  { id: 'twinkle', name: '星星闪烁' },
  { id: 'off', name: '已关闭' },
];
const TOPPERS = [
  { id: 'star', name: '金星' },
  { id: 'bow', name: '蝴蝶结' },
  { id: 'angel', name: '小天使' },
];
const SNOW_LEVELS = [
  { count: 0, scale: 1, name: '关闭' },
  { count: 45, scale: 0.9, name: '小雪' },
  { count: 90, scale: 1, name: '适中' },
  { count: 180, scale: 1.15, name: '大雪' },
  { count: 350, scale: 1.35, name: '暴雪' },
];
const WISHES = [
  '愿这个冬天所有的温暖与好运，都悄悄落在你的桌面上 ✨',
  '代码无 Bug，方案一次过，每天都有热可可和好心情 ☕',
  '叮叮当！你今天已经非常棒了，记得起来活动一下肩膀哦 🦌',
  '雪花在屏幕里飘落，愿你现实里的每一天也闪闪发光 ❄️',
];
const SNOWMAN_HATS = ['santa', 'tophat', 'antlers', 'none'];
const SNOWMAN_SCARVES = [
  { main: '#ef4444', dark: '#dc2626' },
  { main: '#22c55e', dark: '#15803d' },
  { main: '#f59e0b', dark: '#d97706' },
  { main: '#38bdf8', dark: '#0284c7' },
];
const SNOWMAN_FACES = ['smile', 'cool', 'shy'];
const HIT_QUOTES = ['好冰呀！❄️', '别砸啦哈哈 😆', '再来一个！⛄', '哇呀被砸中了！'];
const SNOWMAN_BREAK_HITS = 10;
const SNOWMAN_BREAK_WINDOW_MS = 15000;
const HIT_QUOTE_DISPLAY_MS = 2800;

// 与 snow.ts 保持一致：任务栏上沿 + 积雪封顶高度
const CONTROL_BAR_RESERVE = 56;
const MAX_SNOW_BANK = 72;
const SNOW_ZONE = MAX_SNOW_BANK + 12;
// 滚雪区在任务栏上沿之前收住，避免拦截 Windows 任务栏点击
const TASKBAR_GUARD = 4;
interface TaskbarBase {
  x1: number;
  x2: number;
  y: number;
}
let taskbarBases: TaskbarBase[] = [];
const baseYAt = (x: number): number => {
  const seg = taskbarBases.find((s) => x >= s.x1 && x <= s.x2);
  return seg ? seg.y : window.innerHeight - CONTROL_BAR_RESERVE;
};

const state = {
  themeIdx: 0,
  lightIdx: 0,
  topperIdx: 0,
  snowIdx: 2,
  ghostMode: false,
  throwMode: false,
  nextSnowmanId: 1,
};
const placedSnowmen: PlacedSnowman[] = [];

// 同步当前可交互元素的矩形热区给 Rust 后端（用于动态局部鼠标穿透）
function syncHitBoxes() {
  const boxes: HitBox[] = [];
  if (state.throwMode || !document.getElementById('wish-modal')!.classList.contains('hidden')) {
    boxes.push({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
  } else {
    const addEl = (el: Element | null) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        boxes.push({ x: r.left, y: r.top, width: r.width, height: r.height });
      }
    };
    addEl(document.getElementById('pet-window'));
    addEl(document.getElementById('control-bar'));
    addEl(document.getElementById('show-bar-btn'));
    document.querySelectorAll('[data-snowman-id]').forEach((el) => addEl(el));
    // 任务栏上方的积雪带也纳入热区，每块显示器单独贴合
    if (taskbarBases.length) {
      for (const s of taskbarBases) {
        const top = Math.max(0, s.y - SNOW_ZONE);
        const bottom = Math.min(window.innerHeight, s.y - TASKBAR_GUARD);
        boxes.push({ x: s.x1, y: top, width: s.x2 - s.x1, height: Math.max(0, bottom - top) });
      }
    } else {
      boxes.push({
        x: 0,
        y: Math.max(0, window.innerHeight - CONTROL_BAR_RESERVE - SNOW_ZONE),
        width: window.innerWidth,
        height: SNOW_ZONE - TASKBAR_GUARD,
      });
    }
  }
  invoke('update_hit_boxes', { boxes }).catch(() => {});

  // 穿透模式下只有操作栏/恢复按钮可点，其余区域全部穿透
  const ghostBoxes: HitBox[] = [];
  for (const id of ['control-bar', 'show-bar-btn']) {
    const el = document.getElementById(id);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      ghostBoxes.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
  }
  invoke('update_ghost_hit_boxes', { boxes: ghostBoxes }).catch(() => {});
}

// 圣诞树渲染
const ORNAMENT_POSITIONS = [
  { x: 140, y: 98, r: 7.5, note: 523.25 },
  { x: 118, y: 132, r: 8, note: 587.33 },
  { x: 162, y: 134, r: 7.5, note: 659.25 },
  { x: 98, y: 184, r: 9, note: 698.46 },
  { x: 142, y: 176, r: 8.5, note: 783.99 },
  { x: 182, y: 188, r: 8.5, note: 880.0 },
  { x: 82, y: 240, r: 9.5, note: 987.77 },
  { x: 124, y: 234, r: 9, note: 1046.5 },
  { x: 164, y: 242, r: 9.5, note: 880.0 },
  { x: 198, y: 232, r: 8.5, note: 783.99 },
];
const LIGHT_POSITIONS = [
  { x: 114, y: 134 }, { x: 140, y: 140 }, { x: 166, y: 134 },
  { x: 92, y: 192 }, { x: 122, y: 200 }, { x: 158, y: 200 }, { x: 188, y: 192 },
  { x: 74, y: 250 }, { x: 108, y: 260 }, { x: 140, y: 263 }, { x: 172, y: 260 }, { x: 206, y: 250 },
];

function renderOrnaments() {
  const layer = document.getElementById('ornaments-layer')!;
  const palette = THEMES[state.themeIdx].colors;
  layer.innerHTML = '';
  ORNAMENT_POSITIONS.forEach((pos, idx) => {
    const color = palette[idx % palette.length];
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'ornament-item');
    g.innerHTML = `
      <line x1="${pos.x}" y1="${pos.y - pos.r - 4}" x2="${pos.x}" y2="${pos.y - pos.r}" stroke="#cbd5e1" stroke-width="1.5" />
      <circle cx="${pos.x}" cy="${pos.y}" r="${pos.r}" fill="${color}" />
      <circle cx="${pos.x - pos.r * 0.3}" cy="${pos.y - pos.r * 0.3}" r="${pos.r * 0.28}" fill="rgba(255,255,255,0.65)" />
    `;
    g.addEventListener('click', (e) => {
      if (state.throwMode) return;
      e.stopPropagation();
      g.classList.remove('ornament-bouncing');
      void (g as unknown as HTMLElement).offsetWidth;
      g.classList.add('ornament-bouncing');
      AudioEngine.playChime(pos.note, 0.4);
      spawnFloatParticle(document.getElementById('fx-layer')!, e.clientX, e.clientY, idx % 2 === 0 ? '✨' : '🎵');
    });
    layer.appendChild(g);
  });
}

function renderLights() {
  const layer = document.getElementById('lights-layer')!;
  const mode = LIGHT_MODES[state.lightIdx].id;
  layer.innerHTML = '';
  if (mode === 'off') return;
  const rainbow = ['#fb7185', '#fbbf24', '#34d399', '#38bdf8', '#c084fc'];
  LIGHT_POSITIONS.forEach((pos, idx) => {
    const color = mode === 'rainbow' ? rainbow[idx % rainbow.length] : '#fde047';
    const animName = mode === 'twinkle' ? 'lightTwinkle' : 'lightWarm';
    const delay = (idx * 0.18).toFixed(2);
    const dur = mode === 'rainbow' ? '1.1s' : '2.0s';
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', String(pos.x));
    c.setAttribute('cy', String(pos.y));
    c.setAttribute('r', '4.2');
    c.setAttribute('fill', color);
    c.style.transformBox = 'fill-box';
    c.style.transformOrigin = 'center';
    c.style.filter = `drop-shadow(0 0 6px ${color})`;
    c.style.animation = `${animName} ${dur} ease-in-out ${delay}s infinite`;
    layer.appendChild(c);
  });
}

function renderTopper() {
  const layer = document.getElementById('topper-layer')!;
  const topper = TOPPERS[state.topperIdx].id;
  if (topper === 'star') {
    layer.innerHTML = `<circle cx="140" cy="36" r="22" fill="url(#starGlowGrad)" /><polygon class="star-glow" points="140,16 146,29 160,31 150,41 152,55 140,48 128,55 130,41 120,31 134,29" fill="#fde047" stroke="#f59e0b" stroke-width="1.5" />`;
  } else if (topper === 'bow') {
    layer.innerHTML = `<g class="star-glow"><path d="M140 38 C122 22 110 30 116 42 C122 50 135 44 140 38 Z" fill="#ef4444"/><path d="M140 38 C158 22 170 30 164 42 C158 50 145 44 140 38 Z" fill="#ef4444"/><circle cx="140" cy="39" r="5.5" fill="#fbbf24" /></g>`;
  } else {
    layer.innerHTML = `<g class="star-glow"><ellipse cx="140" cy="18" rx="9" ry="3" fill="none" stroke="#fde047" stroke-width="2" /><circle cx="140" cy="30" r="7.5" fill="#fed7aa" /><path d="M130 50 L150 50 L145 37 L135 37 Z" fill="#e0f2fe" /></g>`;
  }
}

function buildSnowmanSVG(sm: PlacedSnowman): string {
  const scarf = SNOWMAN_SCARVES[sm.scarfIdx];
  const hat = SNOWMAN_HATS[sm.hatIdx];
  const face = SNOWMAN_FACES[sm.faceIdx];
  let svg = `<ellipse cx="70" cy="152" rx="44" ry="8" fill="rgba(226,232,240,0.2)" />`;
  if (sm.stage >= 1) svg += `<circle cx="70" cy="122" r="30" fill="#f8fafc" />`;
  if (sm.stage >= 2) svg += `<path d="M48 76 L22 62 M92 76 L118 62" stroke="#78350f" stroke-width="3" stroke-linecap="round" /><circle cx="70" cy="77" r="22" fill="#f8fafc" /><circle cx="70" cy="73" r="2.5" fill="#1e293b" /><circle cx="70" cy="83" r="2.5" fill="#1e293b" />`;
  if (sm.stage >= 3) {
    svg += `<circle cx="70" cy="39" r="18" fill="#ffffff" />`;
    svg += `<rect x="53" y="53" width="34" height="7" rx="3.5" fill="${scarf.main}" /><rect x="76" y="57" width="8" height="17" rx="3" fill="${scarf.dark}" />`;
    if (sm.dizzy) {
      svg += `<text x="63" y="37" text-anchor="middle" font-size="8" font-weight="700" fill="#1e293b">@</text><text x="77" y="37" text-anchor="middle" font-size="8" font-weight="700" fill="#1e293b">@</text><polygon points="70,38 82,41 70,44" fill="#f97316" />`;
    } else if (face === 'cool') {
      svg += `<rect x="57" y="31" width="11" height="6.5" rx="2" fill="#0f172a" /><rect x="72" y="31" width="11" height="6.5" rx="2" fill="#0f172a" /><polygon points="70,38 82,41 70,44" fill="#f97316" />`;
    } else {
      svg += `<circle cx="64" cy="35" r="2" fill="#1e293b" /><circle cx="76" cy="35" r="2" fill="#1e293b" /><polygon points="70,38 82,41 70,44" fill="#f97316" /><path d="M64 46 Q70 51 76 46" fill="none" stroke="#1e293b" stroke-width="1.8" stroke-linecap="round" />`;
    }
    if (hat === 'santa') svg += `<path d="M55 26 C58 7 82 7 85 26 Z" fill="#ef4444" /><rect x="52" y="23" width="36" height="5.5" rx="2.7" fill="#ffffff" /><circle cx="70" cy="9" r="4.2" fill="#ffffff" />`;
    else if (hat === 'tophat') svg += `<rect x="51" y="22" width="38" height="4.8" rx="2.4" fill="#1e293b" /><rect x="57" y="4" width="26" height="19" rx="2.5" fill="#0f172a" />`;
    else if (hat === 'antlers') svg += `<path d="M59 24 C56 14 50 11 47 6 M81 24 C84 14 90 11 93 6" stroke="#92400e" stroke-width="2.8" stroke-linecap="round" fill="none" /><path d="M56 23 Q70 19 84 23" stroke="#ef4444" stroke-width="3.2" fill="none" />`;
  }
  return `<svg viewBox="0 0 140 165" style="width:100%;height:auto;filter:drop-shadow(0 10px 18px rgba(0,0,0,0.45));">${svg}</svg>`;
}

function renderSnowmen() {
  const container = document.getElementById('snowmen-layer')!;
  container.innerHTML = '';
  document.getElementById('snowmen-count')!.textContent = String(placedSnowmen.length);

  placedSnowmen.forEach((sm) => {
    const el = document.createElement('div');
    el.dataset.snowmanId = String(sm.id);
    el.style.cssText = `position:fixed;width:140px;left:${sm.x - 70}px;top:${sm.y - 140}px;display:flex;flex-direction:column;align-items:center;cursor:grab;pointer-events:${state.ghostMode ? 'none' : 'auto'};`;
    const badge = sm.stage < 3
      ? `<div style="margin-bottom:2px;padding:2px 8px;border-radius:99px;background:rgba(15,23,42,0.8);font-size:10px;color:#bae6fd;">(${sm.stage}/3)</div>`
      : (sm.quote ? `<div style="margin-bottom:2px;padding:2px 8px;border-radius:10px;background:#fff;color:#1e293b;font-size:11px;font-weight:600;">${sm.quote}</div>` : '');
    const hits = sm.stage >= 3 && sm.hitCount > 0
      ? `<div style="margin-bottom:2px;padding:2px 8px;border-radius:99px;background:rgba(14,165,233,.82);font-size:10px;color:white;">❄️ ${sm.hitCount}/${SNOWMAN_BREAK_HITS}</div>`
      : '';
    el.innerHTML = `${hits}${badge}<div class="${sm.justPopped ? 'snowball-pop' : ''} ${sm.justHit ? 'snowman-hit' : ''}" style="width:100%;">${buildSnowmanSVG(sm)}</div>`;
    sm.justPopped = false;
    sm.justHit = false;

    let dragging = false, moved = false, sx = 0, sy = 0, ox = sm.x, oy = sm.y;
    el.addEventListener('pointerdown', (e) => {
      if (state.ghostMode || state.throwMode) return;
      e.stopPropagation();
      dragging = true; moved = false; sx = e.clientX; sy = e.clientY; ox = sm.x; oy = sm.y;
      const onMove = (ev: PointerEvent) => {
        if (!dragging) return;
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (Math.hypot(dx, dy) > 4) moved = true;
        if (moved) {
          sm.x = Math.max(60, Math.min(window.innerWidth - 60, ox + dx));
          sm.y = Math.max(90, Math.min(window.innerHeight - 25, oy + dy));
          el.style.left = `${sm.x - 70}px`;
          el.style.top = `${sm.y - 140}px`;
        }
      };
      const onUp = () => {
        dragging = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (!moved && sm.stage >= 3) {
          sm.hatIdx = (sm.hatIdx + 1) % SNOWMAN_HATS.length;
          sm.scarfIdx = (sm.scarfIdx + 1) % SNOWMAN_SCARVES.length;
          AudioEngine.playChime(987.77, 0.25);
          renderSnowmen();
        } else {
          syncHitBoxes();
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    container.appendChild(el);
  });
  syncHitBoxes();
}

function spawnFloatParticle(container: HTMLElement, clientX: number, clientY: number, emoji: string) {
  const rect = container.getBoundingClientRect();
  const el = document.createElement('span');
  el.textContent = emoji;
  el.className = 'particle-float';
  el.style.left = `${clientX - rect.left - 8}px`;
  el.style.top = `${clientY - rect.top - 12}px`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 950);
}

// Fx Canvas：滚雪球与抛物线扔雪球
const fxCanvas = document.getElementById('fx-canvas') as HTMLCanvasElement;
const fxCtx = fxCanvas.getContext('2d')!;
let rollingBall: { x: number; y: number; r: number; lastX: number; lastY: number } | null = null;
const projectiles: { startX: number; startY: number; targetX: number; targetY: number; progress: number }[] = [];
const bursts: { x: number; y: number; vx: number; vy: number; r: number; alpha: number }[] = [];
const crystalBursts: { x: number; y: number; vx: number; vy: number; angle: number; spin: number; size: number; life: number; color: string }[] = [];

function createCrystalSnowBurst(x: number, y: number) {
  const colors = ['#ffffff', '#e0f2fe', '#bae6fd', '#f0f9ff'];
  for (let i = 0; i < 24; i++) {
    const angle = (Math.PI * 2 * i) / 24 + (Math.random() - 0.5) * 0.12;
    const speed = 2 + Math.random() * 4.6;
    crystalBursts.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 1.2, angle, spin: (Math.random() - 0.5) * 0.12, size: 5 + Math.random() * 4, life: 1, color: colors[Math.floor(Math.random() * colors.length)] });
  }
  AudioEngine.playChime(1046.5, 0.65);
}

function createSnowBurst(x: number, y: number) {
  for (let i = 0; i < 16; i++) {
    const a = (Math.PI * 2 * i) / 16 + Math.random() * 0.3;
    const spd = 1.8 + Math.random() * 3.8;
    bursts.push({ x, y, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd - 1.2, r: 2.5 + Math.random() * 3.5, alpha: 1 });
  }
}

function placeOrStackSnowball(x: number, y: number) {
  let target: PlacedSnowman | null = null;
  let minDist = 75;
  for (const sm of placedSnowmen) {
    if (sm.stage < 3) {
      const d = Math.hypot(x - sm.x, y - (sm.y - sm.stage * 35));
      if (d < minDist) { minDist = d; target = sm; }
    }
  }
  if (target) {
    target.stage += 1;
    target.justPopped = true;
    if (target.stage === 3) AudioEngine.playJingle();
    else AudioEngine.playChime(580 + target.stage * 140, 0.28);
  } else {
    placedSnowmen.push({
      id: state.nextSnowmanId++,
      x: Math.max(60, Math.min(window.innerWidth - 60, x)),
      y: Math.max(110, Math.min(window.innerHeight - 28, y)),
      stage: 1,
      hatIdx: Math.floor(Math.random() * 3),
      scarfIdx: Math.floor(Math.random() * SNOWMAN_SCARVES.length),
      faceIdx: 0,
      dizzy: false,
      quote: '',
      justPopped: true,
      justHit: false,
      hitCount: 0,
      hitWindowStart: 0,
    });
    AudioEngine.playChime(523.25, 0.25);
  }
  createSnowBurst(x, y);
  renderSnowmen();
}

function handleSnowballImpact(x: number, y: number) {
  createSnowBurst(x, y);
  AudioEngine.playThud();
  for (const sm of placedSnowmen) {
    if (Math.hypot(x - sm.x, y - (sm.y - 60)) < 65) {
      sm.justHit = true;
      if (sm.stage >= 3) {
        const now = Date.now();
        if (!sm.hitWindowStart || now - sm.hitWindowStart > SNOWMAN_BREAK_WINDOW_MS) {
          sm.hitWindowStart = now;
          sm.hitCount = 0;
        }
        sm.hitCount++;
        if (sm.hitCount >= SNOWMAN_BREAK_HITS) {
          createCrystalSnowBurst(sm.x, sm.y - 65);
          placedSnowmen.splice(placedSnowmen.indexOf(sm), 1);
          renderSnowmen();
          syncHitBoxes();
          return;
        }
        sm.dizzy = true;
        sm.quote = `${HIT_QUOTES[Math.floor(Math.random() * HIT_QUOTES.length)]} ${Math.max(0, SNOWMAN_BREAK_WINDOW_MS - (now - sm.hitWindowStart)) / 1000 | 0}s`;
        renderSnowmen();
        const hitWindowStart = sm.hitWindowStart;
        setTimeout(() => {
          sm.dizzy = false;
          if (Date.now() - hitWindowStart >= SNOWMAN_BREAK_WINDOW_MS) { sm.hitCount = 0; sm.hitWindowStart = 0; }
          sm.quote = '';
          renderSnowmen();
        }, HIT_QUOTE_DISPLAY_MS);
      } else renderSnowmen();
      return;
    }
  }
}

function fxLoop() {
  fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    p.progress += 0.055;
    const t = Math.min(1, p.progress);
    const cx = p.startX + (p.targetX - p.startX) * t;
    const cy = p.startY + (p.targetY - p.startY) * t - Math.sin(t * Math.PI) * 90;
    fxCtx.beginPath();
    fxCtx.arc(cx, cy, 14 - t * 5, 0, Math.PI * 2);
    fxCtx.fillStyle = '#ffffff';
    fxCtx.fill();
    if (t >= 1) { projectiles.splice(i, 1); handleSnowballImpact(p.targetX, p.targetY); }
  }
  for (let i = bursts.length - 1; i >= 0; i--) {
    const b = bursts[i];
    b.x += b.vx; b.y += b.vy; b.vy += 0.14; b.alpha -= 0.032;
    if (b.alpha <= 0) { bursts.splice(i, 1); continue; }
    fxCtx.beginPath(); fxCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    fxCtx.fillStyle = `rgba(248, 250, 252, ${b.alpha})`; fxCtx.fill();
  }
  for (let i = crystalBursts.length - 1; i >= 0; i--) {
    const p = crystalBursts[i];
    p.x += p.vx; p.y += p.vy; p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.035; p.angle += p.spin; p.life -= 0.02;
    if (p.life <= 0) { crystalBursts.splice(i, 1); continue; }
    fxCtx.save();
    fxCtx.translate(p.x, p.y); fxCtx.rotate(p.angle); fxCtx.globalAlpha = Math.min(1, p.life * 1.6);
    fxCtx.strokeStyle = p.color;
    fxCtx.lineWidth = Math.max(1, p.size * 0.16); fxCtx.lineCap = 'round';
    fxCtx.beginPath();
    for (let arm = 0; arm < 6; arm++) {
      const a = (Math.PI * arm) / 3;
      const ex = Math.cos(a) * p.size; const ey = Math.sin(a) * p.size;
      fxCtx.moveTo(0, 0); fxCtx.lineTo(ex, ey);
      const branchStart = p.size * 0.48;
      for (const side of [-1, 1]) {
        const bx = Math.cos(a) * branchStart; const by = Math.sin(a) * branchStart;
        const ba = a + side * 0.78;
        fxCtx.moveTo(bx, by); fxCtx.lineTo(bx + Math.cos(ba) * p.size * 0.36, by + Math.sin(ba) * p.size * 0.36);
      }
    }
    fxCtx.stroke();
    fxCtx.restore();
  }
  if (rollingBall) {
    fxCtx.beginPath();
    fxCtx.arc(rollingBall.x, rollingBall.y, rollingBall.r, 0, Math.PI * 2);
    fxCtx.fillStyle = '#ffffff';
    fxCtx.fill();
  }
  requestAnimationFrame(fxLoop);
}

// 圣诞树拖拽
const petWindow = document.getElementById('pet-window')!;
let treeDrag = false, treeMoved = false, tsx = 0, tsy = 0, tol = 0, tot = 0;
petWindow.addEventListener('pointerdown', (e) => {
  if (state.ghostMode || state.throwMode) return;
  if ((e.target as HTMLElement).closest('#dropped-gift')) return;
  treeDrag = true; treeMoved = false;
  const r = petWindow.getBoundingClientRect();
  tsx = e.clientX; tsy = e.clientY; tol = r.left; tot = r.top;
  petWindow.style.right = 'auto'; petWindow.style.bottom = 'auto';
  petWindow.style.left = `${tol}px`; petWindow.style.top = `${tot}px`;
});
window.addEventListener('pointermove', (e) => {
  if (treeDrag) {
    const dx = e.clientX - tsx, dy = e.clientY - tsy;
    if (Math.hypot(dx, dy) > 4) treeMoved = true;
    if (treeMoved) {
      petWindow.style.left = `${Math.max(0, Math.min(window.innerWidth - petWindow.offsetWidth, tol + dx))}px`;
      petWindow.style.top = `${Math.max(20, Math.min(window.innerHeight - petWindow.offsetHeight, tot + dy))}px`;
    }
  }
  if (rollingBall) {
    const dist = Math.hypot(e.clientX - rollingBall.lastX, e.clientY - rollingBall.lastY);
    rollingBall.x = e.clientX; rollingBall.y = e.clientY;
    rollingBall.lastX = e.clientX; rollingBall.lastY = e.clientY;
    if (e.clientY >= baseYAt(e.clientX) - SNOW_ZONE && e.clientY < baseYAt(e.clientX) - TASKBAR_GUARD) {
      rollingBall.r = Math.min(36, rollingBall.r + dist * 0.14);
      emit('snow-consumed', { x: e.clientX, radius: rollingBall.r }).catch(() => {});
    }
  }
});
window.addEventListener('pointerup', (e) => {
  if (treeDrag) { treeDrag = false; syncHitBoxes(); }
  if (rollingBall) {
    const ball = rollingBall;
    rollingBall = null;
    if (ball.r >= 15 || e.clientY < baseYAt(e.clientX) - SNOW_ZONE) placeOrStackSnowball(e.clientX, e.clientY);
  }
});
window.addEventListener('pointerdown', (e) => {
  if (state.ghostMode) return;
  if ((e.target as HTMLElement).closest('.glass-panel')) return;
  if (state.throwMode) {
    projectiles.push({ startX: window.innerWidth / 2, startY: window.innerHeight - 50, targetX: e.clientX, targetY: e.clientY, progress: 0 });
    return;
  }
  if (!(e.target as HTMLElement).closest('#pet-window') && !(e.target as HTMLElement).closest('[data-snowman-id]')
    && e.clientY >= baseYAt(e.clientX) - SNOW_ZONE && e.clientY < baseYAt(e.clientX) - TASKBAR_GUARD) {
    rollingBall = { x: e.clientX, y: e.clientY, r: 12, lastX: e.clientX, lastY: e.clientY };
  }
});

// 控制按钮
document.getElementById('btn-theme')!.addEventListener('click', () => {
  state.themeIdx = (state.themeIdx + 1) % THEMES.length;
  document.getElementById('label-theme')!.textContent = THEMES[state.themeIdx].name;
  renderOrnaments();
});
document.getElementById('btn-lights')!.addEventListener('click', () => {
  state.lightIdx = (state.lightIdx + 1) % LIGHT_MODES.length;
  document.getElementById('label-lights')!.textContent = LIGHT_MODES[state.lightIdx].name;
  renderLights();
});
document.getElementById('btn-topper')!.addEventListener('click', () => {
  state.topperIdx = (state.topperIdx + 1) % TOPPERS.length;
  document.getElementById('label-topper')!.textContent = TOPPERS[state.topperIdx].name;
  renderTopper();
});
document.getElementById('btn-snow')!.addEventListener('click', () => {
  state.snowIdx = (state.snowIdx + 1) % SNOW_LEVELS.length;
  const level = SNOW_LEVELS[state.snowIdx];
  document.getElementById('label-snow')!.textContent = level.name;
  emit('snow-density-changed', { count: level.count, scale: level.scale }).catch(() => {});
  invoke('set_snow_density', { count: level.count, scale: level.scale }).catch(() => {});
});
document.getElementById('btn-tree-visibility')!.addEventListener('click', (e) => {
  const tree = document.getElementById('pet-window')!;
  const button = e.currentTarget as HTMLButtonElement;
  const hide = !tree.classList.contains('tree-hidden');
  tree.classList.toggle('tree-hidden', hide);
  button.textContent = hide ? '🎄 显示圣诞树' : '🎄 隐藏圣诞树';
  syncHitBoxes();
});
document.getElementById('btn-shake')!.addEventListener('click', () => {
  const wrapper = document.getElementById('tree-wrapper')!;
  wrapper.classList.remove('tree-shaking');
  void wrapper.offsetWidth;
  wrapper.classList.add('tree-shaking');
  AudioEngine.playJingle();
  document.getElementById('dropped-gift')!.classList.remove('hidden');
});
document.getElementById('dropped-gift')!.addEventListener('click', () => {
  document.getElementById('wish-text')!.textContent = WISHES[Math.floor(Math.random() * WISHES.length)];
  const modal = document.getElementById('wish-modal')!;
  const card = modal.querySelector<HTMLElement>('.wish-card')!;
  const tree = document.getElementById('pet-window')!.getBoundingClientRect();
  const width = Math.min(300, window.innerWidth - 24);
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, tree.left - width + 26));
  const top = Math.max(12, tree.top + 24);
  card.style.position = 'fixed';
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.transform = 'none';
  modal.classList.remove('hidden');
  document.getElementById('dropped-gift')!.classList.add('hidden');
  syncHitBoxes();
});
document.getElementById('close-wish-btn')!.addEventListener('click', () => {
  document.getElementById('wish-modal')!.classList.add('hidden');
  syncHitBoxes();
});
document.getElementById('btn-throw')!.addEventListener('click', () => {
  state.throwMode = !state.throwMode;
  document.body.classList.toggle('snowball-cursor', state.throwMode);
  document.getElementById('label-throw')!.textContent = state.throwMode ? '扔雪球: 开' : '扔雪球: 关';
  document.getElementById('btn-throw')!.classList.toggle('active-sky', state.throwMode);
  syncHitBoxes();
});
document.getElementById('btn-clear-snowmen')!.addEventListener('click', () => {
  placedSnowmen.length = 0;
  renderSnowmen();
});
document.getElementById('btn-sound')!.addEventListener('click', () => {
  AudioEngine.enabled = !AudioEngine.enabled;
  document.getElementById('icon-sound')!.textContent = AudioEngine.enabled ? '🔊' : '🔇';
});
document.getElementById('btn-ghost')!.addEventListener('click', () => {
  state.ghostMode = !state.ghostMode;
  invoke('set_ghost_mode', { enabled: state.ghostMode }).catch(() => {});
  document.getElementById('label-ghost')!.textContent = state.ghostMode ? '穿透: 开' : '穿透: 关';
});

listen<boolean>('ghost-mode-toggled', (e) => {
  state.ghostMode = e.payload;
  document.getElementById('label-ghost')!.textContent = state.ghostMode ? '穿透: 开' : '穿透: 关';
});

// 底部操作栏：默认落在主显示器，可拖动并记住位置，可隐藏/恢复
const controlBar = document.getElementById('control-bar')!;
const showBarBtn = document.getElementById('show-bar-btn')!;
let barPos: { x: number; y: number } | null = null;
let barDragging = false;
let barSx = 0, barSy = 0, barOx = 0, barOy = 0;

function placeBar(centerX: number, bottomY: number) {
  controlBar.style.bottom = 'auto';
  controlBar.style.transform = 'translateX(-50%)';
  controlBar.style.left = `${centerX}px`;
  controlBar.style.top = `${bottomY - controlBar.offsetHeight}px`;
}

async function initBarPosition() {
  try {
    // v2 deliberately resets old bottom-docked defaults to the new top layout once.
    const saved = localStorage.getItem('xmas-bar-pos-v2');
    if (saved) {
      const parsed = JSON.parse(saved) as { x: number; y: number };
      barPos = parsed;
      controlBar.style.bottom = 'auto';
      controlBar.style.transform = 'none';
      controlBar.style.left = `${parsed.x}px`;
      controlBar.style.top = `${parsed.y}px`;
      syncHitBoxes();
      return;
    }
  } catch { /* 忽略损坏的本地数据 */ }
  try {
    const anchor = await invoke<{ x: number; y: number } | null>('get_bar_anchor');
    if (anchor) placeBar(anchor.x, anchor.y + controlBar.offsetHeight);
  } catch { /* 后端不可用时保持原样式 */ }
  syncHitBoxes();
}

function setBarHidden(hidden: boolean) {
  controlBar.classList.toggle('hidden', hidden);
  showBarBtn.classList.toggle('hidden', !hidden);
  syncHitBoxes();
}

controlBar.addEventListener('pointerdown', (e) => {
  if ((e.target as HTMLElement).closest('button')) return;
  e.preventDefault();
  controlBar.setPointerCapture(e.pointerId);
  const r = controlBar.getBoundingClientRect();
  barDragging = true;
  barSx = e.clientX; barSy = e.clientY; barOx = r.left; barOy = r.top;
  barPos = { x: barOx, y: barOy };
  controlBar.style.transform = 'none';
  controlBar.style.bottom = 'auto';
  controlBar.style.left = `${barOx}px`;
  controlBar.style.top = `${barOy}px`;
});
controlBar.addEventListener('pointermove', (e) => {
  if (!barDragging) return;
  const x = Math.max(0, Math.min(window.innerWidth - controlBar.offsetWidth, barOx + e.clientX - barSx));
  const y = Math.max(0, Math.min(window.innerHeight - controlBar.offsetHeight, barOy + e.clientY - barSy));
  barPos = { x, y };
  controlBar.style.left = `${x}px`;
  controlBar.style.top = `${y}px`;
  syncHitBoxes();
});
const endBarDrag = () => {
  if (!barDragging) return;
  barDragging = false;
  if (barPos) localStorage.setItem('xmas-bar-pos-v2', JSON.stringify(barPos));
  syncHitBoxes();
};
controlBar.addEventListener('pointerup', endBarDrag);
controlBar.addEventListener('pointercancel', endBarDrag);

document.getElementById('btn-hide-bar')!.addEventListener('click', () => setBarHidden(true));
showBarBtn.addEventListener('click', () => setBarHidden(false));
listen<null>('toggle-control-bar', () => setBarHidden(!controlBar.classList.contains('hidden')));

listen<TaskbarBase[]>('taskbar-bases-changed', (e) => {
  taskbarBases = e.payload;
  syncHitBoxes();
});
invoke<TaskbarBase[]>('get_taskbar_bases')
  .then((bases) => { if (bases.length) { taskbarBases = bases; syncHitBoxes(); } })
  .catch(() => {});

initBarPosition();
invoke<{ x: number; y: number } | null>('get_tree_anchor').then((anchor) => {
  if (!anchor || treeDrag) return;
  petWindow.style.right = 'auto';
  petWindow.style.bottom = 'auto';
  petWindow.style.left = `${anchor.x}px`;
  petWindow.style.top = `${anchor.y}px`;
}).catch(() => {});
setTimeout(() => {
  const level = SNOW_LEVELS[state.snowIdx];
  emit('snow-density-changed', { count: level.count, scale: level.scale }).catch(() => {});
  invoke('set_snow_density', { count: level.count, scale: level.scale }).catch(() => {});
}, 400);

window.addEventListener('resize', () => {
  fxCanvas.width = window.innerWidth;
  fxCanvas.height = window.innerHeight;
  syncHitBoxes();
});

fxCanvas.width = window.innerWidth;
fxCanvas.height = window.innerHeight;
renderOrnaments();
renderLights();
renderTopper();
renderSnowmen();
fxLoop();
