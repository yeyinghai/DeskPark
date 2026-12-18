import { THROWS, THROW_NAMES } from '@park/protocol';
import type { CSSProperties } from 'react';
import { useEffect, useRef } from 'react';
import { playSound } from '../lib/sound';
import type { ThrowEvent } from '../lib/throwFx';
import { throwFx } from '../lib/throwFx';
import './throw.css';

/*
 * 互动表情特效：一个全屏 canvas 粒子引擎。
 * 表情沿弧线从扔的人飞向被扔的人（带拖尾），落地后按种类炸开：
 * 炸弹闪光 + 冲击波 + 火花 + 碎片 + 浓烟 + 牌桌震动；番茄 / 鸡蛋 / 屎粑粑糊在头像上；
 * 泼水是水桶倒下来；鲜花漫天花瓣雨；烟花连放三响……
 */

type Kind = 'emoji' | 'dot' | 'rect' | 'ring' | 'flash';
interface P {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 重力（px/s²） */
  g: number;
  /** 空气阻力（每秒保留比例） */
  drag: number;
  rot: number;
  vr: number;
  size: number;
  /** 大小随时间变化：每秒增加的比例 */
  grow: number;
  age: number;
  max: number;
  /** 延迟出现（ms） */
  delay: number;
  text?: string;
  color?: string;
  glow?: boolean;
  /** 左右摇摆（花瓣） */
  sway?: number;
  /** 绕点盘旋（苍蝇） */
  orbit?: { cx: number; cy: number; r: number; a: number; va: number };
  /** 弹出动画：先放大再回落 */
  pop?: boolean;
  /** 淡出开始的比例 */
  fadeAt?: number;
  /** 弹到地面（y 坐标）后反弹 */
  floor?: number;
}

const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];

function base(x: number, y: number, o: Partial<P>): P {
  return {
    kind: 'dot',
    x,
    y,
    vx: 0,
    vy: 0,
    g: 0,
    drag: 1,
    rot: 0,
    vr: 0,
    size: 6,
    grow: 0,
    age: 0,
    max: 1000,
    delay: 0,
    fadeAt: 0.6,
    ...o,
  };
}

/** 往外炸开的一圈粒子 */
function burst(
  out: P[],
  x: number,
  y: number,
  n: number,
  speed: [number, number],
  o: (i: number) => Partial<P>,
) {
  for (let i = 0; i < n; i++) {
    const a = rnd(0, Math.PI * 2);
    const v = rnd(speed[0], speed[1]);
    out.push(base(x, y, { vx: Math.cos(a) * v, vy: Math.sin(a) * v, ...o(i) }));
  }
}

const FIRE = ['#fff6c2', '#ffd54f', '#ffab00', '#ff6d00', '#ff3d00'];
const CONFETTI = ['#ff5252', '#ffd740', '#69f0ae', '#40c4ff', '#e040fb', '#ff6e40'];

interface Impact {
  sound: Parameters<typeof playSound>[0];
  /** 被砸的人头像晃一下 */
  hit?: boolean;
  /** 整个牌桌震动 */
  quake?: boolean;
  spin?: number;
  trail: string[];
  fx: (out: P[], x: number, y: number) => void;
}

const IMPACTS: Record<string, Impact> = {
  '💣': {
    sound: 'bomb',
    hit: true,
    quake: true,
    spin: 720,
    trail: ['#ffab00', '#ff6d00', '#9e9e9e'],
    fx(out, x, y) {
      out.push(base(x, y, { kind: 'flash', color: 'rgba(255,190,90,1)', max: 380, fadeAt: 0 }));
      for (let k = 0; k < 3; k++)
        out.push(
          base(x, y, {
            kind: 'ring',
            color: k ? '#ffd54f' : '#ffffff',
            size: 10,
            grow: 9 - k * 2,
            max: 650,
            delay: k * 90,
            fadeAt: 0.2,
          }),
        );
      burst(out, x, y, 70, [250, 780], () => ({
        color: pick(FIRE),
        size: rnd(3, 8),
        drag: 0.08,
        g: 250,
        max: rnd(500, 1000),
        glow: true,
      }));
      burst(out, x, y, 16, [300, 650], () => ({
        kind: 'emoji',
        text: pick(['🔥', '🔥', '💨', '🪨', '✨']),
        size: rnd(18, 30),
        g: 1200,
        drag: 0.5,
        vr: rnd(-8, 8),
        max: rnd(900, 1300),
      }));
      burst(out, x, y, 14, [30, 120], () => ({
        color: 'rgba(90,90,90,0.45)',
        size: rnd(18, 34),
        grow: 1.6,
        g: -60,
        drag: 0.4,
        max: rnd(1200, 1800),
        delay: 120,
        fadeAt: 0.2,
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '💥', size: 130, pop: true, max: 900, fadeAt: 0.5 }),
      );
    },
  },
  '💩': {
    sound: 'pass',
    hit: true,
    spin: 360,
    trail: ['#8d6e63', '#6d4c41'],
    fx(out, x, y) {
      burst(out, x, y, 26, [150, 420], () => ({
        color: pick(['#6d4c41', '#8d6e63', '#5d4037']),
        size: rnd(4, 9),
        g: 900,
        drag: 0.3,
        max: rnd(700, 1100),
      }));
      out.push(
        base(x, y - 4, { kind: 'emoji', text: '💩', size: 70, pop: true, max: 2800, fadeAt: 0.85 }),
      );
      for (let i = 0; i < 4; i++)
        out.push(
          base(x, y, {
            kind: 'emoji',
            text: '🪰',
            size: 16,
            max: 2800,
            fadeAt: 0.85,
            delay: 200,
            orbit: {
              cx: x,
              cy: y - 10,
              r: rnd(36, 56),
              a: rnd(0, 6.28),
              va: rnd(4, 7) * (i % 2 ? 1 : -1),
            },
          }),
        );
      for (let i = 0; i < 3; i++)
        out.push(
          base(x + (i - 1) * 22, y - 30, {
            kind: 'emoji',
            text: '💨',
            size: 22,
            vy: -40,
            max: 1600,
            delay: 400 + i * 300,
            fadeAt: 0.3,
          }),
        );
    },
  },
  '🍅': {
    sound: 'play',
    hit: true,
    spin: 540,
    trail: ['#ff5252'],
    fx(out, x, y) {
      burst(out, x, y, 40, [180, 520], () => ({
        color: pick(['#e53935', '#ff5252', '#c62828', '#ff8a80']),
        size: rnd(3, 9),
        g: 1000,
        drag: 0.3,
        max: rnd(600, 1000),
      }));
      for (let i = 0; i < 7; i++)
        out.push(
          base(x + rnd(-26, 26), y + rnd(-18, 10), {
            color: '#d32f2f',
            size: rnd(9, 16),
            max: 2200,
            fadeAt: 0.7,
          }),
        );
      for (let i = 0; i < 5; i++)
        out.push(
          base(x + rnd(-22, 22), y + rnd(0, 12), {
            color: '#e53935',
            size: rnd(4, 6),
            vy: rnd(14, 30),
            max: 2200,
            delay: rnd(200, 600),
            fadeAt: 0.6,
          }),
        );
      out.push(
        base(x, y, { kind: 'emoji', text: '🍅', size: 64, pop: true, max: 700, fadeAt: 0.4 }),
      );
    },
  },
  '🥚': {
    sound: 'play',
    hit: true,
    spin: 540,
    trail: ['#fff8e1'],
    fx(out, x, y) {
      burst(out, x, y, 30, [160, 460], () => ({
        color: pick(['#ffffff', '#fff59d', '#ffca28']),
        size: rnd(3, 8),
        g: 1000,
        drag: 0.3,
        max: rnd(600, 1000),
      }));
      burst(out, x, y, 6, [200, 380], () => ({
        kind: 'emoji',
        text: '🥚',
        size: 14,
        g: 1300,
        vr: rnd(-10, 10),
        max: 900,
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '🍳', size: 66, pop: true, max: 2400, fadeAt: 0.8 }),
      );
    },
  },
  '🪣': {
    sound: 'deal',
    hit: true,
    spin: 0,
    trail: ['#80d8ff'],
    fx(out, x, y) {
      out.push(
        base(x + 34, y - 70, {
          kind: 'emoji',
          text: '🪣',
          size: 50,
          vr: -3.2,
          max: 900,
          fadeAt: 0.7,
        }),
      );
      for (let i = 0; i < 90; i++)
        out.push(
          base(x + rnd(-8, 14), y - 72, {
            color: pick(['#4fc3f7', '#81d4fa', '#29b6f6', '#e1f5fe']),
            size: rnd(3, 7),
            vx: rnd(-130, 60),
            vy: rnd(20, 120),
            g: 1400,
            max: rnd(600, 900),
            delay: 180 + i * 4,
            floor: y + 40,
          }),
        );
      for (let k = 0; k < 2; k++)
        out.push(
          base(x, y + 34, {
            kind: 'ring',
            color: '#81d4fa',
            size: 6,
            grow: 5,
            max: 700,
            delay: 450 + k * 150,
            fadeAt: 0.1,
          }),
        );
      burst(out, x, y + 30, 10, [120, 260], () => ({
        kind: 'emoji',
        text: '💧',
        size: rnd(14, 22),
        g: 900,
        max: 1000,
        delay: 450,
      }));
      out.push(
        base(x, y - 46, {
          kind: 'emoji',
          text: '😵',
          size: 26,
          max: 1800,
          delay: 700,
          fadeAt: 0.6,
          vy: -12,
        }),
      );
    },
  },
  '🌹': {
    sound: 'win',
    spin: 0,
    trail: ['#ff80ab', '#f48fb1'],
    fx(out, x, y) {
      out.push(
        base(x, y, { kind: 'ring', color: '#ff80ab', size: 10, grow: 6, max: 700, fadeAt: 0.1 }),
      );
      for (let i = 0; i < 60; i++)
        out.push(
          base(x + rnd(-200, 200), y - rnd(180, 380), {
            kind: 'emoji',
            text: pick(['🌸', '🌹', '💮', '🌺', '🌸']),
            size: rnd(14, 26),
            vy: rnd(90, 170),
            vr: rnd(-3, 3),
            sway: rnd(30, 70),
            max: rnd(2200, 3000),
            delay: rnd(0, 900),
            fadeAt: 0.75,
          }),
        );
      burst(out, x, y, 14, [60, 160], () => ({
        kind: 'emoji',
        text: pick(['💖', '💗', '💕']),
        size: rnd(14, 22),
        g: -120,
        drag: 0.5,
        max: 1600,
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '💐', size: 76, pop: true, max: 2000, fadeAt: 0.7 }),
      );
    },
  },
  '💋': {
    sound: 'select',
    spin: 0,
    trail: ['#ff4081'],
    fx(out, x, y) {
      out.push(base(x, y, { kind: 'flash', color: 'rgba(255,105,180,1)', max: 300, fadeAt: 0 }));
      out.push(
        base(x, y, { kind: 'ring', color: '#ff4081', size: 12, grow: 7, max: 650, fadeAt: 0.1 }),
      );
      burst(out, x, y, 22, [120, 320], () => ({
        kind: 'emoji',
        text: pick(['💕', '💗', '💖', '❤️']),
        size: rnd(14, 26),
        g: -160,
        drag: 0.3,
        vr: rnd(-2, 2),
        max: rnd(1200, 1800),
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '💋', size: 84, pop: true, max: 1800, fadeAt: 0.7 }),
      );
    },
  },
  '😄': {
    sound: 'select',
    spin: 360,
    trail: CONFETTI,
    fx(out, x, y) {
      burst(out, x, y, 80, [250, 650], () => ({
        kind: 'rect',
        color: pick(CONFETTI),
        size: rnd(5, 10),
        g: 700,
        drag: 0.2,
        vr: rnd(-14, 14),
        sway: rnd(10, 30),
        max: rnd(1400, 2000),
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '😄', size: 80, pop: true, max: 1500, fadeAt: 0.6 }),
      );
      burst(out, x, y, 10, [60, 180], () => ({ kind: 'emoji', text: '✨', size: 20, max: 900 }));
    },
  },
  '👍': {
    sound: 'chip',
    spin: 0,
    trail: ['#ffd740', '#fff59d'],
    fx(out, x, y) {
      for (let k = 0; k < 2; k++)
        out.push(
          base(x, y, {
            kind: 'ring',
            color: '#ffd740',
            size: 10,
            grow: 6,
            max: 700,
            delay: k * 120,
            fadeAt: 0.1,
          }),
        );
      burst(out, x, y, 26, [160, 420], () => ({
        kind: 'emoji',
        text: pick(['⭐', '🌟', '✨']),
        size: rnd(14, 26),
        drag: 0.15,
        g: 200,
        vr: rnd(-6, 6),
        max: rnd(900, 1400),
      }));
      burst(out, x, y, 40, [80, 360], () => ({
        color: pick(['#fff59d', '#ffd740', '#ffffff']),
        size: rnd(2, 4),
        drag: 0.2,
        glow: true,
        max: rnd(600, 1000),
      }));
      out.push(
        base(x, y, { kind: 'emoji', text: '👍', size: 84, pop: true, max: 1500, fadeAt: 0.6 }),
      );
    },
  },
  '☕': {
    sound: 'select',
    spin: 0,
    trail: ['#bcaaa4'],
    fx(out, x, y) {
      out.push(
        base(x, y + 6, { kind: 'emoji', text: '☕', size: 60, pop: true, max: 2400, fadeAt: 0.8 }),
      );
      for (let i = 0; i < 16; i++)
        out.push(
          base(x + rnd(-10, 10), y - 26, {
            color: 'rgba(255,255,255,0.5)',
            size: rnd(6, 10),
            grow: 1.2,
            vy: rnd(-50, -30),
            sway: rnd(8, 16),
            max: 1500,
            delay: i * 110,
            fadeAt: 0.2,
          }),
        );
      burst(out, x, y - 30, 6, [40, 90], () => ({
        kind: 'emoji',
        text: '💗',
        size: 14,
        g: -80,
        max: 1500,
        delay: 500,
      }));
    },
  },
  '🍺': {
    sound: 'chip',
    spin: 0,
    trail: ['#ffca28', '#fff8e1'],
    fx(out, x, y) {
      out.push(
        base(x, y, { kind: 'emoji', text: '🍻', size: 80, pop: true, max: 1800, fadeAt: 0.7 }),
      );
      burst(out, x, y - 20, 30, [100, 300], () => ({
        color: pick(['#ffffff', '#fff8e1', '#ffecb3']),
        size: rnd(4, 9),
        g: 500,
        drag: 0.3,
        max: rnd(700, 1100),
      }));
      for (let i = 0; i < 18; i++)
        out.push(
          base(x + rnd(-50, 50), y + rnd(0, 20), {
            kind: 'emoji',
            text: '🫧',
            size: rnd(10, 20),
            vy: rnd(-90, -50),
            sway: rnd(10, 24),
            max: 1600,
            delay: rnd(100, 700),
            fadeAt: 0.5,
          }),
        );
    },
  },
  '🎆': {
    sound: 'win',
    spin: 0,
    trail: ['#ffffff', '#ffd740'],
    fx(out, x, y) {
      const shots = [
        [x, y - 60, 0],
        [x - 70, y - 110, 260],
        [x + 70, y - 100, 520],
      ];
      for (const [sx, sy, d] of shots) {
        const hue = pick(['#ff5252', '#40c4ff', '#ffd740', '#69f0ae', '#e040fb']);
        out.push(
          base(sx, sy, {
            kind: 'flash',
            color: 'rgba(255,255,255,1)',
            max: 200,
            delay: d,
            fadeAt: 0,
          }),
        );
        for (let i = 0; i < 70; i++) {
          const a = (i / 70) * Math.PI * 2;
          const v = rnd(200, 300);
          out.push(
            base(sx, sy, {
              vx: Math.cos(a) * v,
              vy: Math.sin(a) * v,
              color: i % 5 ? hue : '#ffffff',
              size: rnd(2, 4),
              g: 160,
              drag: 0.15,
              glow: true,
              max: rnd(1000, 1400),
              delay: d,
              fadeAt: 0.4,
            }),
          );
        }
      }
    },
  },
};

function seatEl(seat: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.board .seat[data-seat="${seat}"]`);
}
function seatCenter(seat: number): { x: number; y: number } | null {
  const el = seatEl(seat);
  if (!el) return null;
  const av = el.querySelector<HTMLElement>('.seat__avatar, .seat__figure') ?? el;
  const r = av.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function retrigger(el: Element | null, cls: string, ms: number) {
  if (!el) return;
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
  window.setTimeout(() => el.classList.remove(cls), ms);
}

interface Flight {
  item: string;
  to: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  age: number;
  dur: number;
}

/** 牌桌上的互动表情特效层 */
export function ThrowLayer() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    let W = 0;
    let H = 0;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = W * dpr;
      cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const ps: P[] = [];
    const flights: Flight[] = [];
    let raf = 0;
    let last = 0;

    const land = (f: Flight) => {
      const im = IMPACTS[f.item];
      if (!im) return;
      playSound(im.sound);
      im.fx(ps, f.x1, f.y1);
      if (im.hit) retrigger(seatEl(f.to), 'is-hit', 700);
      if (im.quake) retrigger(document.querySelector('.board'), 'is-quake', 550);
    };

    const draw = (p: P, t: number) => {
      const k = Math.min(1, t / p.max);
      let alpha = k < (p.fadeAt ?? 0.6) ? 1 : 1 - (k - (p.fadeAt ?? 0.6)) / (1 - (p.fadeAt ?? 0.6));
      alpha = Math.max(0, Math.min(1, alpha));
      let size = p.size * (1 + p.grow * (t / 1000));
      if (p.pop) {
        const e = Math.min(1, t / 260);
        size *= e < 1 ? 0.3 + 1.1 * Math.sin((e * Math.PI) / 1.6) : 1;
      }
      ctx.globalAlpha = alpha;
      if (p.kind === 'flash') {
        ctx.globalAlpha = alpha * 0.55;
        ctx.fillStyle = p.color ?? '#fff';
        ctx.fillRect(0, 0, W, H);
        return;
      }
      if (p.kind === 'ring') {
        ctx.strokeStyle = p.color ?? '#fff';
        ctx.lineWidth = Math.max(1, 8 * (1 - k));
        ctx.beginPath();
        ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
        ctx.stroke();
        return;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.rot) ctx.rotate(p.rot);
      if (p.kind === 'emoji') {
        ctx.font = `${Math.round(size)}px ${EMOJI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.text ?? '', 0, 0);
      } else if (p.kind === 'rect') {
        ctx.fillStyle = p.color ?? '#fff';
        ctx.fillRect(-size / 2, -size / 4, size, size / 2);
      } else {
        if (p.glow) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.shadowColor = p.color ?? '#fff';
          ctx.shadowBlur = 12;
        }
        ctx.fillStyle = p.color ?? '#fff';
        ctx.beginPath();
        ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - (last || now)) / 1000);
      last = now;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      // 飞行中的表情
      for (let i = flights.length - 1; i >= 0; i--) {
        const f = flights[i];
        f.age += dt * 1000;
        const k = Math.min(1, f.age / f.dur);
        const dx = f.x1 - f.x0;
        const dy = f.y1 - f.y0;
        const lift = Math.min(170, 70 + Math.hypot(dx, dy) * 0.28);
        const x = f.x0 + dx * k;
        const y = f.y0 + dy * k - lift * 4 * k * (1 - k);
        const im = IMPACTS[f.item];
        // 拖尾
        for (let n = 0; n < 2; n++)
          ps.push(
            base(x + rnd(-6, 6), y + rnd(-6, 6), {
              color: pick(im?.trail ?? ['#fff']),
              size: rnd(3, 7),
              vx: rnd(-30, 30),
              vy: rnd(-30, 30),
              max: rnd(300, 500),
              glow: true,
              fadeAt: 0.1,
            }),
          );
        const size = 40 * (0.8 + 0.5 * Math.sin(k * Math.PI));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(((im?.spin ?? 0) * k * Math.PI) / 180);
        ctx.font = `${Math.round(size)}px ${EMOJI_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0,0,0,0.35)';
        ctx.shadowBlur = 10;
        ctx.globalAlpha = 1;
        ctx.fillText(f.item, 0, 0);
        ctx.restore();
        if (k >= 1) {
          flights.splice(i, 1);
          land(f);
        }
      }
      // 粒子
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i];
        p.age += dt * 1000;
        const t = p.age - p.delay;
        if (t < 0) continue;
        if (t > p.max) {
          ps.splice(i, 1);
          continue;
        }
        if (p.orbit) {
          p.orbit.a += p.orbit.va * dt;
          p.x = p.orbit.cx + Math.cos(p.orbit.a) * p.orbit.r;
          p.y = p.orbit.cy + Math.sin(p.orbit.a) * p.orbit.r * 0.55;
        } else {
          const d = Math.pow(p.drag, dt);
          p.vx *= d;
          p.vy = p.vy * d + p.g * dt;
          p.x += p.vx * dt + (p.sway ? Math.cos(t / 260 + p.size) * p.sway * dt : 0);
          p.y += p.vy * dt;
          if (p.floor !== undefined && p.y > p.floor && p.vy > 0) {
            p.y = p.floor;
            p.vy *= -0.3;
            p.vx *= 0.6;
          }
        }
        p.rot += p.vr * dt;
        ctx.globalCompositeOperation = 'source-over';
        draw(p, t);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      raf = flights.length || ps.length ? requestAnimationFrame(frame) : 0;
      if (!raf) {
        last = 0;
        ctx.clearRect(0, 0, W, H);
      }
    };

    const off = throwFx.on((e: ThrowEvent) => {
      const to = seatCenter(e.to);
      if (!to) return;
      const from = seatCenter(e.from) ?? { x: W / 2, y: H - 60 };
      const dist = Math.hypot(to.x - from.x, to.y - from.y);
      flights.push({
        item: e.item,
        to: e.to,
        x0: from.x,
        y0: from.y,
        x1: to.x,
        y1: to.y,
        age: 0,
        dur: Math.max(520, Math.min(850, dist * 1.1)),
      });
      if (!raf) raf = requestAnimationFrame(frame);
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);
  return <canvas ref={ref} className="throw-layer" aria-hidden />;
}

/** 点玩家头像后弹出的互动表情面板 */
export function ThrowPicker({
  x,
  y,
  name,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  name: string;
  onPick: (item: string) => void;
  onClose: () => void;
}) {
  const w = 4 * 50 + 16;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2));
  const below = y < window.innerHeight / 2;
  const style: CSSProperties = below
    ? { left, top: y + 8 }
    : { left, bottom: window.innerHeight - y + 8 };
  return (
    <>
      <div className="throw-mask" onClick={onClose} />
      <div className="throw-picker" style={style} role="dialog" aria-label={`给${name}扔表情`}>
        <div className="throw-picker__title">扔给 {name}</div>
        <div className="throw-picker__grid">
          {THROWS.map((t) => (
            <button
              key={t}
              title={THROW_NAMES[t]}
              aria-label={THROW_NAMES[t]}
              onClick={() => onPick(t)}
            >
              <span>{t}</span>
              <small>{THROW_NAMES[t]}</small>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
