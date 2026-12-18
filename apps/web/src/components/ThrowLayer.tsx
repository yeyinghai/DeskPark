import { THROWS, THROW_NAMES } from '@park/protocol';
import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';
import { playSound } from '../lib/sound';
import type { ThrowEvent } from '../lib/throwFx';
import { throwFx } from '../lib/throwFx';
import './throw.css';

/** 各互动表情落地后的样子：落点大图、四散的小粒子、音效、是否震动 */
const FX: Record<
  string,
  {
    hit: string;
    bits: string[];
    sound: Parameters<typeof playSound>[0];
    shake?: boolean;
    fall?: boolean;
    spin?: boolean;
  }
> = {
  '💣': { hit: '💥', bits: ['🔥', '💨', '✨', '🔥'], sound: 'bomb', shake: true, spin: true },
  '💩': { hit: '💩', bits: ['🪰', '🪰', '🪰'], sound: 'pass', shake: true },
  '🌹': { hit: '💐', bits: ['🌸', '🌹', '💮', '🌸'], sound: 'win', fall: true },
  '😄': { hit: '😄', bits: ['✨', '💛', '✨'], sound: 'select' },
  '👍': { hit: '👍', bits: ['⭐', '✨', '⭐'], sound: 'select' },
  '🍅': { hit: '🍅', bits: ['🔴', '💦', '🔴'], sound: 'play', shake: true, spin: true },
  '🥚': { hit: '🍳', bits: ['💛', '🐣'], sound: 'play', shake: true, spin: true },
  '🍺': { hit: '🍻', bits: ['🫧', '🫧', '✨'], sound: 'chip' },
};

function seatBox(seat: number): DOMRect | null {
  const el = document.querySelector<HTMLElement>(`.board .seat[data-seat="${seat}"]`);
  if (!el) return null;
  const av = el.querySelector<HTMLElement>('.seat__avatar, .seat__figure') ?? el;
  return av.getBoundingClientRect();
}

interface Flight extends ThrowEvent {
  id: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Hit {
  id: number;
  item: string;
  x: number;
  y: number;
}

/** 牌桌上的互动表情特效层：表情从扔的人头像飞向被扔的人，落地炸开 */
export function ThrowLayer() {
  const [flights, setFlights] = useState<Flight[]>([]);
  const [hits, setHits] = useState<Hit[]>([]);
  const seq = useRef(0);

  useEffect(
    () =>
      throwFx.on((e) => {
        const to = seatBox(e.to);
        if (!to) return;
        const from = seatBox(e.from);
        const id = ++seq.current;
        setFlights((list) => [
          ...list,
          {
            ...e,
            id,
            x0: from ? from.left + from.width / 2 : window.innerWidth / 2,
            y0: from ? from.top + from.height / 2 : window.innerHeight - 60,
            x1: to.left + to.width / 2,
            y1: to.top + to.height / 2,
          },
        ]);
      }),
    [],
  );

  const land = (f: Flight) => {
    setFlights((list) => list.filter((x) => x.id !== f.id));
    const fx = FX[f.item];
    if (fx) playSound(fx.sound);
    if (fx?.shake) {
      const el = document.querySelector<HTMLElement>(`.board .seat[data-seat="${f.to}"]`);
      if (el) {
        el.classList.remove('is-hit');
        void el.offsetWidth;
        el.classList.add('is-hit');
        window.setTimeout(() => el.classList.remove('is-hit'), 700);
      }
    }
    setHits((list) => [...list, { id: f.id, item: f.item, x: f.x1, y: f.y1 }]);
    window.setTimeout(() => setHits((list) => list.filter((x) => x.id !== f.id)), 1600);
  };

  return (
    <div className="throw-layer" aria-hidden>
      {flights.map((f) => (
        <FlyingItem key={f.id} f={f} onLand={() => land(f)} />
      ))}
      {hits.map((h) => {
        const fx = FX[h.item] ?? { hit: h.item, bits: [] };
        return (
          <div key={h.id} className="throw-hit" style={{ left: h.x, top: h.y }}>
            <span className={`throw-hit__big ${h.item === '💣' ? 'is-boom' : ''}`}>{fx.hit}</span>
            {Array.from({ length: 9 }, (_, i) => {
              const a = (i / 9) * Math.PI * 2 + (h.id % 7) * 0.3;
              const r = 46 + ((i * 37 + h.id * 13) % 34);
              const style = {
                '--dx': `${Math.cos(a) * r}px`,
                '--dy': `${'fall' in fx && fx.fall ? 40 + ((i * 23) % 50) : Math.sin(a) * r}px`,
                animationDelay: `${(i % 3) * 60}ms`,
              } as CSSProperties;
              return (
                <i key={i} className="throw-hit__bit" style={style}>
                  {fx.bits[i % Math.max(1, fx.bits.length)]}
                </i>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function FlyingItem({ f, onLand }: { f: Flight; onLand: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const dx = f.x1 - f.x0;
    const dy = f.y1 - f.y0;
    const lift = Math.min(160, 60 + Math.hypot(dx, dy) * 0.25);
    const spin = FX[f.item]?.spin ? 540 : 0;
    const anim = el.animate(
      [
        { transform: `translate(0px, 0px) scale(0.7) rotate(0deg)` },
        {
          transform: `translate(${dx / 2}px, ${dy / 2 - lift}px) scale(1.25) rotate(${spin / 2}deg)`,
          offset: 0.5,
        },
        { transform: `translate(${dx}px, ${dy}px) scale(1) rotate(${spin}deg)` },
      ],
      { duration: 650, easing: 'cubic-bezier(.4,.1,.6,1)', fill: 'forwards' },
    );
    anim.onfinish = onLand;
    return () => anim.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span ref={ref} className="throw-fly" style={{ left: f.x0, top: f.y0 }}>
      {f.item}
    </span>
  );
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
  const w = 4 * 46 + 16;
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
