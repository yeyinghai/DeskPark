import { describe, expect, it } from 'vitest';
import type { Card, Seat, Suit } from '../src';
import { Rng, SYSTEM_SEAT, createDeck, sh, shuangsheng } from '../src';
import type { SsTrick, SsView } from '../src/games/shuangsheng';

/**
 * 大师级双升电脑的单项技能：记牌 / 断门推断、安全甩牌、看分毙牌、送分、
 * 不压队友、出队友断的门、扣底做断门、反主门槛。
 * 牌用真实的牌 id（两副牌 0..107），记牌按 id 排除已见过的牌。
 */

const DECK = createDeck(2, true);
let used = new Set<number>();
const RANKS: Record<string, number> = { J: 11, Q: 12, K: 13, A: 14 };
/** 形如 "H5"、"S10"、"SJ"(小王)、"BJ"(大王)；每次取该牌面还没用过的一张 */
const c = (spec: string): Card => {
  let suit: Suit;
  let rank: number;
  if (spec === 'SJ' || spec === 'BJ') {
    suit = 'J';
    rank = spec === 'SJ' ? 16 : 17;
  } else {
    suit = spec[0] as Suit;
    const r = spec.slice(1);
    rank = RANKS[r] ?? Number(r);
  }
  const card = DECK.find((x) => x.suit === suit && x.rank === rank && !used.has(x.id));
  if (!card) throw new Error(`no more ${spec}`);
  used.add(card.id);
  return card;
};
const cards = (s: string) => s.split(' ').map(c);
const reset = () => {
  used = new Set();
};

interface Spec {
  seat: Seat;
  hand: Card[];
  level?: number;
  trump?: Suit | null;
  dealerTeam?: 0 | 1;
  tricks?: SsTrick[];
  /** 当前一墩：领出者与已出的牌 */
  leader?: Seat;
  plays?: Card[][];
  phase?: SsView['phase'];
  bottom?: Card[] | null;
  counts?: number[];
}

function mkView(o: Spec): SsView {
  const level = o.level ?? 2;
  const trump = o.trump === undefined ? 'S' : o.trump;
  const leader = o.leader ?? o.seat;
  const plays = (o.plays ?? []).map((cs, i) => ({ seat: (leader + i) % 4, cards: cs }));
  const tricks = o.tricks ?? [];
  const played = [
    ...tricks.flatMap((t) => t.plays.flatMap((p) => p.cards)),
    ...plays.flatMap((p) => p.cards),
  ];
  const counts =
    o.counts ??
    [0, 1, 2, 3].map(
      (s) => o.hand.length - (plays.find((p) => p.seat === s && s !== o.seat)?.cards.length ?? 0),
    );
  return {
    seat: o.seat,
    phase: o.phase ?? 'play',
    round: 2,
    options: { startLevel: 2 },
    levels: [level, level],
    pre: [false, false],
    level,
    dealerTeam: o.dealerTeam ?? 0,
    dealer: o.dealerTeam === 1 ? 1 : 0,
    decl: { seat: o.dealerTeam === 1 ? 1 : 0, suit: trump, strength: 1, cards: [] },
    trumpKnown: true,
    hand: o.hand,
    handCounts: counts,
    dealt: 100,
    declOptions: [],
    waiting: o.seat,
    burier: o.dealerTeam === 1 ? 1 : 0,
    fromBottom: [],
    bottom: o.bottom ?? null,
    flipped: [],
    trick: { leader, plays, winner: null, points: 0 },
    winning: null,
    lastTrick: tricks[tricks.length - 1] ?? null,
    tricks,
    throwFail: null,
    points: 0,
    scoreCards: [],
    played,
    ready: [false, false, false, false],
    result: null,
    revealed: null,
    history: [],
    winnerTeam: null,
    cheat: false,
    block: false,
  };
}

const trickOf = (leader: Seat, list: Card[][]): SsTrick => ({
  leader,
  plays: list.map((cs, i) => ({ seat: (leader + i) % 4, cards: cs })),
  winner: null,
  points: 0,
});

const act = (v: SsView) => {
  const a = shuangsheng.bot(v, v.seat!, new Rng(1));
  if (a.type !== 'play' && a.type !== 'bury') throw new Error(`unexpected ${a.type}`);
  return a.cards.map((id) => DECK[id]);
};
const faces = (cs: readonly Card[]) =>
  cs
    .map((x) => (x.suit === 'J' ? (x.rank === 17 ? 'BJ' : 'SJ') : `${x.suit}${x.rank}`))
    .sort()
    .join(' ');

describe('双升电脑：记牌与断门推断', () => {
  it('跟牌没跟够即断门；该跟对子没跟出即这门没对子；出过的牌不再算未见', () => {
    reset();
    const hand = cards('S3 S4 H9 C5 D6');
    // 1 号领红桃 A，2 号跟红桃，3 号垫方块（断红桃），0 号跟红桃
    const t1 = trickOf(1, [cards('HA'), cards('H3'), cards('D3'), cards('H4')]);
    const t2 = trickOf(1, [cards('C9 C9'), cards('C2 C3'), cards('C4 C6'), cards('C7 C8')]);
    const v = mkView({ seat: 0, hand, tricks: [t1, t2], leader: 1, plays: [] });
    const t = sh.track(v, 0, { level: 2, trump: 'S' });
    expect(t.voids[3].has('H')).toBe(true);
    expect(t.voids[2].has('H')).toBe(false);
    expect(t.noPairs[2].has('C')).toBe(true);
    expect(t.noPairs[3].has('C')).toBe(true);
    expect(t.noPairs[0].has('C')).toBe(true); // 0 号也跟了两张不成对的梅花
    expect(t.unseen.length).toBe(108 - 5 - 12);
    expect(t.unseen.some((x) => x.suit === 'H' && x.rank === 14)).toBe(true); // 另一张红桃 A 还没见
  });
});

describe('双升电脑：安全甩牌', () => {
  it('每组都是剩余最大才甩：红桃 A + 一对红桃 K（对 A 凑不齐）', () => {
    reset();
    const hand = cards('HA HK HK H3 C3 C4 D5 D6 S7 S8');
    const v = mkView({ seat: 0, hand, dealerTeam: 0 });
    expect(faces(act(v))).toBe('H13 H13 H14');
  });

  it('有更大的牌没出现就不甩', () => {
    reset();
    const hand = cards('HK HQ HQ H3 C3 C4 D5 D6 S7 S8');
    const v = mkView({ seat: 0, hand, dealerTeam: 0 });
    const lead = act(v);
    expect(lead.length).toBeLessThan(3);
  });
});

describe('双升电脑：看分毙牌与送分', () => {
  it('最后一家、队友稳赢：送分', () => {
    reset();
    const hand = cards('DK D3 C4 C6');
    // 0 领红桃，1（队友）大王毙，2 跟红桃；3 号最后出，没有红桃
    const v = mkView({
      seat: 3,
      hand,
      leader: 0,
      plays: [cards('H9'), cards('BJ'), cards('H4')],
      dealerTeam: 1,
    });
    expect(faces(act(v))).toBe('D13');
  });

  it('最后一家、对手稳赢且管不上：垫小牌不给分', () => {
    reset();
    const hand = cards('DK D3 C4 C6');
    const v = mkView({
      seat: 3,
      hand,
      leader: 0,
      plays: [cards('H9'), cards('H4'), cards('BJ')],
      dealerTeam: 1,
    });
    const p = act(v)[0];
    expect(sh.cardPoints(p)).toBe(0);
  });

  it('这墩有分且自己断门：用最小的主毙', () => {
    reset();
    const hand = cards('S3 S9 SA C4 C6');
    const v = mkView({
      seat: 3,
      hand,
      leader: 0,
      plays: [cards('H10'), cards('H3'), cards('HK')],
      dealerTeam: 0,
    });
    const p = act(v)[0];
    expect(p.suit).toBe('S');
    expect(p.rank).toBe(3);
  });

  it('不压队友：队友的 A 稳赢时跟 K 送分，不用自己的 A 去压', () => {
    reset();
    const hand = cards('HA HK H3 C4');
    const v = mkView({
      seat: 3,
      hand,
      leader: 0,
      plays: [cards('H5'), cards('HA'), cards('H6')],
      dealerTeam: 0,
    });
    const p = act(v)[0];
    expect(p.suit).toBe('H');
    expect(p.rank).toBe(13);
  });
});

describe('双升电脑：队友配合与扣底', () => {
  it('出队友断的门让队友毙', () => {
    reset();
    // 之前一墩：1 领梅花，2（0 的队友）没跟梅花
    const t1 = trickOf(1, [cards('C9'), cards('D2'), cards('CJ'), cards('C10')]);
    const hand = cards('C3 C5 H4 H6 H8 D7 D9 S5 S6');
    const v = mkView({ seat: 0, hand, tricks: [t1], dealerTeam: 1 });
    const lead = act(v);
    expect(lead[0].suit).toBe('C');
    expect(sh.cardPoints(lead[0])).toBe(0);
  });

  it('扣底：扣光短门做断门，不扣 A 和分', () => {
    reset();
    const hand = cards(
      'C3 C4 C6 ' + // 短门梅花三张
        'HA HK H10 H9 H8 H7 H6 H5 ' +
        'DA DK DQ D9 D8 D7 D4 D3 ' +
        'S3 S4 S5 S6 S7 S8 S9 SA SA BJ SJ H2 D2 C2',
    );
    expect(hand).toHaveLength(33);
    const v = mkView({ seat: 0, hand, phase: 'bury', dealerTeam: 0 });
    const bury = act(v);
    expect(bury).toHaveLength(8);
    const ctx = { level: 2, trump: 'S' as Suit };
    expect(bury.filter((x) => x.suit === 'C' && !sh.isTrump(x, ctx))).toHaveLength(3);
    expect(bury.some((x) => sh.isTrump(x, ctx))).toBe(false);
    expect(bury.some((x) => x.rank === 14)).toBe(false);
    expect(sh.sumPoints(bury)).toBeLessThanOrEqual(5);
  });

  it('反主：换主后明显更强才反，否则不反', () => {
    const fan = (spec: string) => {
      reset();
      const hand = cards(spec);
      const bj = hand.find((x) => x.rank === 17)!;
      const h2 = hand.filter((x) => x.suit === 'H' && x.rank === 2);
      const v = mkView({ seat: 1, hand, phase: 'fan', trump: 'C', dealerTeam: 0 });
      v.declOptions = [{ suit: 'H', strength: 2, cards: [bj, ...h2] }];
      return shuangsheng.bot(v, 1, new Rng(1)).type;
    };
    // 红桃很长：反成红桃
    expect(
      fan('BJ H2 H2 HA HK HQ HJ H10 H9 H8 H7 H6 H3 SA S4 D5 D6 C3 C4 C5 C6 D7 D8 S9 S10'),
    ).toBe('declare');
    // 梅花本来就多、红桃很短：不反
    expect(
      fan('BJ H2 H2 H3 CA CK CQ CJ C10 C9 C8 C7 C6 C5 SA S4 D5 D6 S5 S6 D7 D8 S9 S10 D9'),
    ).toBe('pass');
  });
});

describe('双升电脑：决策合法且快', () => {
  it('20 个种子整场对局中，每步都合法、出牌决策都在 50ms 内', { timeout: 120000 }, () => {
    let maxMs = 0;
    for (let seed = 101; seed <= 120; seed++) {
      let st = shuangsheng.setup({ players: [], options: { startLevel: 2 }, seed });
      const rng = new Rng(seed);
      for (let i = 0; i < 400000 && !shuangsheng.isOver(st); i++) {
        const active = shuangsheng.activeSeats(st);
        if (!active.length) {
          st = shuangsheng.apply(st, SYSTEM_SEAT, shuangsheng.autoAdvance!(st)!.action);
          continue;
        }
        const s = active[rng.int(active.length)];
        const view = shuangsheng.view(st, s);
        const t0 = performance.now();
        const a = shuangsheng.bot(view, s, rng);
        maxMs = Math.max(maxMs, performance.now() - t0);
        expect(shuangsheng.validate(st, s, a)).toBeNull();
        st = shuangsheng.apply(st, s, a);
      }
      expect(st.phase).toBe('matchOver');
    }
    expect(maxMs).toBeLessThan(50);
  });
});
