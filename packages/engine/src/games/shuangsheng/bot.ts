import type { Card } from '../../core/cards';
import type { Rng } from '../../core/rng';
import type { Seat } from '../../core/types';
import type { Comp, ESuit, SsCtx } from './cards';
import {
  bottomMultiplier,
  cardPoints,
  decompose,
  esuit,
  isTrump,
  longestRun,
  pairPool,
  removeItems,
  seq,
  sumPoints,
} from './cards';
import type { DeclOption } from './declare';
import type { SsAction, SsView } from './index';
import { followError, leadError, trickWinnerIndex } from './play';
import type { Tracker } from './track';
import { bossComps, mayRuff, teamOf, track, unseenIn, winnerBeatable } from './track';

/**
 * 双升电脑玩家（大师级，只读 view，不看任何人的暗牌）：
 * - 记牌：记住本局出过的每张牌，算出各门（含主）现在谁最大、还剩多少主；
 * - 断门推断：从每墩的跟牌推断谁断了哪门、谁没主、谁这门没对子；
 * - 安全甩牌：甩出的每一组都必须是剩余牌里没人管得上的才甩；
 * - 扣底做断门：扣短门、不扣大牌 / 对子 / 分（闲家反主扣底时反而可以扣分）；
 * - 调主时机：庄方主多且有大主才调主，闲家不替庄方调主；
 * - 看分毙牌：按这墩的分数、自己赢下的把握、出牌代价打分选牌（队友稳赢就送分，对手赢就垫小牌）；
 * - 队友配合：出队友断的门让队友毙，不压队友；
 * - 末墩抠底 / 保底：最后一墩把底分（乘倍数）算进这墩的分值，快到最后时更珍惜大主。
 */

type Mode = 'low' | 'high' | 'points';
const ids = (cards: readonly Card[]) => cards.map((c) => c.id);
const keyOf = (cards: readonly Card[]) =>
  ids(cards)
    .sort((a, b) => a - b)
    .join(',');

// ───────────────────────────── 亮主 / 反主 ─────────────────────────────

/** 一手牌在某种主下的强度（主的张数与大小、主对子、副牌 A、短门） */
export function handStrength(hand: readonly Card[], ctx: SsCtx): number {
  const trumps = hand.filter((c) => isTrump(c, ctx));
  let s = 0;
  for (const c of trumps) {
    if (c.suit === 'J') s += c.rank === 17 ? 2.2 : 1.9;
    else if (c.rank === ctx.level) s += ctx.trump === null || c.suit === ctx.trump ? 1.7 : 1.5;
    else s += 1 + (seq(c, ctx) / 12) * 0.6;
  }
  s += pairPool(trumps, ctx).length * 0.8;
  const bySuit = new Map<string, Card[]>();
  for (const c of hand)
    if (!isTrump(c, ctx)) bySuit.set(c.suit, [...(bySuit.get(c.suit) ?? []), c]);
  for (const suit of ['S', 'H', 'C', 'D']) {
    if (ctx.trump === suit) continue;
    const cards = bySuit.get(suit) ?? [];
    const top = ctx.level === 14 ? 13 : 14;
    s += cards.filter((c) => c.rank === top).length * 0.7;
    s += pairPool(cards, ctx).filter((p) => p.seq >= 8).length * 0.4;
    if (trumps.length >= 6) {
      if (cards.length === 0) s += 0.8;
      else if (cards.length === 1) s += 0.35;
    }
  }
  return s;
}

const trumpCountFor = (hand: readonly Card[], level: number, suit: Card['suit'] | null) =>
  hand.filter((c) => isTrump(c, { level, trump: suit })).length;

function bestOption(hand: readonly Card[], level: number, opts: DeclOption[]) {
  let best: { o: DeclOption; n: number; s: number } | null = null;
  for (const o of opts) {
    const s = handStrength(hand, { level, trump: o.suit }) + o.strength * 0.3;
    if (!best || s > best.s) best = { o, n: trumpCountFor(hand, level, o.suit), s };
  }
  return best;
}

export function ssBot(view: SsView, seat: Seat, rng: Rng): SsAction {
  const hand = view.hand;
  switch (view.phase) {
    case 'roundOver':
      return { type: 'ready' };
    case 'deal': {
      // 第一局边发边亮：主够多（按已发到的张数算比例）或者有强主就亮，先亮先坐庄
      const best = bestOption(hand, view.level, view.declOptions);
      if (!best) return { type: 'pass' };
      const len = hand.length;
      const ratio = (best.n + best.o.strength * 0.5) / Math.max(1, len);
      const enough =
        best.o.strength === 2 ||
        (len >= 5 && ratio >= 0.36) ||
        (len >= 12 && ratio >= 0.3) ||
        (len >= 18 && ratio >= 0.26) ||
        len >= 22;
      return enough ? { type: 'declare', cards: ids(best.o.cards) } : { type: 'pass' };
    }
    case 'declare': {
      // 发完牌后亮主：亮了就坐庄（自己的级），不亮就可能翻底，有就亮最好的
      const level = view.levels[teamOf(seat)];
      const best = bestOption(hand, level, view.declOptions);
      return best ? { type: 'declare', cards: ids(best.o.cards) } : { type: 'pass' };
    }
    case 'fan': {
      const best = bestOption(hand, view.level, view.declOptions);
      if (!best || !view.decl) return { type: 'pass' };
      const cur = handStrength(hand, { level: view.level, trump: view.decl.suit });
      const now = handStrength(hand, { level: view.level, trump: best.o.suit });
      // 反队友要明显更好；反对手（打乱对手的主）门槛低一些
      const partnerDecl = teamOf(view.decl.seat) === teamOf(seat);
      const margin = partnerDecl ? 5 : 2.5;
      const trumps = trumpCountFor(hand, view.level, best.o.suit);
      return now >= cur + margin && trumps >= 9
        ? { type: 'declare', cards: ids(best.o.cards) }
        : { type: 'pass' };
    }
    case 'bury':
      return { type: 'bury', cards: ids(chooseBury(hand, view, seat)) };
    case 'play':
      return { type: 'play', cards: ids(choosePlay(view, seat, rng)) };
    default:
      return { type: 'pass' };
  }
}

function ctxOfView(view: SsView): SsCtx {
  return { level: view.level, trump: view.decl ? view.decl.suit : null };
}

// ───────────────────────────── 扣底 ─────────────────────────────

/**
 * 扣底：枚举要「扣成断门」的副牌花色组合，剩下的位置按代价最小的牌补满。
 * 代价：大牌 / A / 对子 / 分贵，短门便宜；庄方主弱时扣分风险更大。
 * 闲家反主后扣底，底分抠到才归闲家，所以分可以扣。
 */
function chooseBury(hand: Card[], view: SsView, seat: Seat): Card[] {
  const ctx = ctxOfView(view);
  const defender = teamOf(seat) !== view.dealerTeam;
  const trumps = hand.filter((c) => isTrump(c, ctx));
  const strength = trumps.length + pairPool(trumps, ctx).length;
  const ptRisk = defender ? -0.2 : strength >= 16 ? 0.6 : strength >= 12 ? 1.0 : 1.6;
  const top = 11; // 副牌 A 的 seq（级牌是 A 时 K 的 seq 也是 11）
  const bySuit = new Map<string, Card[]>();
  for (const c of hand)
    if (!isTrump(c, ctx)) bySuit.set(c.suit, [...(bySuit.get(c.suit) ?? []), c]);
  const pairIds = new Set<number>();
  for (const cards of bySuit.values())
    for (const p of pairPool(cards, ctx)) for (const c of p.cards) pairIds.add(c.id);
  const cost = (c: Card): number => {
    if (isTrump(c, ctx)) return 300 + seq(c, ctx) * 3;
    const s = seq(c, ctx);
    let v = s * 1.2 + cardPoints(c) * 1.6 * ptRisk;
    if (s >= top) v += 40;
    else if (s === top - 1) v += 8;
    if (pairIds.has(c.id)) v += 10 + s;
    return v;
  };
  const suits = [...bySuit.keys()];
  let best: { cards: Card[]; score: number } | null = null;
  for (let mask = 0; mask < 1 << suits.length; mask++) {
    const chosen: Card[] = [];
    let score = 0;
    let voidsMade = 0;
    for (let i = 0; i < suits.length; i++) {
      if (!(mask & (1 << i))) continue;
      const cards = bySuit.get(suits[i])!;
      chosen.push(...cards);
      for (const c of cards) score += cost(c);
      voidsMade++;
    }
    if (chosen.length > 8) continue;
    const used = new Set(ids(chosen));
    const rest = hand
      .filter((c) => !used.has(c.id))
      .sort((a, b) => cost(a) - cost(b) || a.id - b.id);
    for (const c of rest.slice(0, 8 - chosen.length)) {
      chosen.push(c);
      score += cost(c);
    }
    // 断门的价值随主的多少增加
    score -= voidsMade * (6 + trumps.length * 0.8);
    if (!best || score < best.score) best = { cards: chosen, score };
  }
  return best!.cards;
}

// ───────────────────────────── 出牌通用 ─────────────────────────────

/** 牌的保留价值：主越大越贵，副牌里的大牌（已是最大）贵，拆对子贵 */
function spendCost(
  cards: readonly Card[],
  hand: readonly Card[],
  t: Tracker,
  late: boolean,
): number {
  const ctx = t.ctx;
  let v = 0;
  const picked = new Set(ids(cards));
  const handPairs = pairPool(hand, ctx);
  for (const c of cards) {
    if (isTrump(c, ctx)) {
      const s = seq(c, ctx);
      const top = ctx.trump === null ? 2 : 15;
      v += (2.5 + (s / top) * 6) * (late ? 1.6 : 1);
    } else {
      const s = seq(c, ctx);
      const boss = !unseenIn(t, c.suit).some((u) => seq(u, ctx) > s);
      v += boss ? 5 : s * 0.25;
    }
  }
  for (const p of handPairs) {
    const a = picked.has(p.cards[0].id);
    const b = picked.has(p.cards[1].id);
    if (a !== b) v += 2 + (isTrump(p.cards[0], ctx) ? 2 : 0);
  }
  return v;
}

/** 垫牌 / 补牌的代价：越小越先出 */
function discardCost(c: Card, ctx: SsCtx, mode: Mode, suitLen?: Map<string, number>): number {
  const trump = isTrump(c, ctx) ? 60 + seq(c, ctx) * 2 : 0;
  const pts = cardPoints(c);
  const ptCost = mode === 'points' ? -pts * 2.2 : pts * 3;
  const len = !isTrump(c, ctx) && suitLen ? (suitLen.get(c.suit) ?? 0) * 0.6 : 0;
  const big = !isTrump(c, ctx) && seq(c, ctx) >= 11 ? 12 : 0;
  return trump + ptCost + seq(c, ctx) + len + big;
}

/**
 * 按领出牌型从 pool（同一门的牌）里凑出 n 张：先凑拖拉机，再凑对子，最后补单张。
 * mode：low 尽量小、high 尽量大、points 尽量带分。
 */
function buildFrom(pool: readonly Card[], lead: Comp[], n: number, ctx: SsCtx, mode: Mode): Card[] {
  if (pool.length <= n) return [...pool];
  let pairs = pairPool(pool, ctx);
  const chosen: Card[] = [];
  const needPairs = lead.reduce((s, c) => s + c.pairs, 0);
  let usedPairs = 0;
  for (const comp of lead) {
    if (comp.kind !== 'tractor') continue;
    const run = longestRun(pairs);
    const r = Math.min(comp.pairs, run.length);
    if (r < 2) break;
    const take = mode === 'low' ? run.slice(run.length - r) : run.slice(0, r);
    pairs = removeItems(pairs, take);
    chosen.push(...take.flatMap((p) => p.cards));
    usedPairs += r;
  }
  const extra = Math.min(needPairs, usedPairs + pairs.length) - usedPairs;
  if (extra > 0) {
    const pv = (p: (typeof pairs)[number]) =>
      mode === 'high'
        ? -p.seq
        : mode === 'points'
          ? -cardPoints(p.cards[0]) * 3 + p.seq * 0.5
          : p.seq + cardPoints(p.cards[0]) * 2;
    const sorted = [...pairs].sort((a, b) => pv(a) - pv(b));
    for (const p of sorted.slice(0, extra)) chosen.push(...p.cards);
  }
  const used = new Set(ids(chosen));
  const rest = pool.filter((c) => !used.has(c.id));
  rest.sort((a, b) =>
    mode === 'high'
      ? seq(b, ctx) - seq(a, ctx)
      : discardCost(a, ctx, mode) - discardCost(b, ctx, mode),
  );
  chosen.push(...rest.slice(0, n - chosen.length));
  return chosen;
}

/** 合法跟牌：本门按牌型凑，不够再从其他牌里按 mode 垫 */
export function buildFollow(
  hand: readonly Card[],
  leadCards: readonly Card[],
  ctx: SsCtx,
  mode: Mode = 'low',
): Card[] {
  const n = leadCards.length;
  const suit = esuit(leadCards[0], ctx);
  const lead = decompose(leadCards, ctx);
  const inSuit = hand.filter((c) => esuit(c, ctx) === suit);
  const play = buildFrom(inSuit, lead, n, ctx, mode);
  if (play.length < n) {
    const used = new Set(ids(play));
    const suitLen = new Map<string, number>();
    for (const c of hand) if (!isTrump(c, ctx)) suitLen.set(c.suit, (suitLen.get(c.suit) ?? 0) + 1);
    const rest = hand
      .filter((c) => !used.has(c.id))
      .sort((a, b) => discardCost(a, ctx, mode, suitLen) - discardCost(b, ctx, mode, suitLen));
    play.push(...rest.slice(0, n - play.length));
  }
  return play;
}

function safeFollow(hand: Card[], lead: Card[], ctx: SsCtx, mode: Mode): Card[] {
  for (const m of [mode, 'high', 'low'] as Mode[]) {
    const p = buildFollow(hand, lead, ctx, m);
    if (!followError(hand, lead, p, ctx)) return p;
  }
  return buildFollow(hand, lead, ctx, 'high');
}

function choosePlay(view: SsView, seat: Seat, rng: Rng): Card[] {
  const ctx = ctxOfView(view);
  const t = track(view, seat, ctx);
  const trick = view.trick!;
  if (!trick.plays.length) {
    const lead = chooseLead(view, seat, t, rng);
    return leadError(lead, ctx) ? [view.hand[view.hand.length - 1]] : lead;
  }
  return chooseFollow(view, seat, t);
}

// ───────────────────────────── 跟牌 ─────────────────────────────

/** 跟牌候选：小 / 大 / 带分三种凑法，单张时每种不同的牌，对子时每个对子，断门时的各种毙法 */
function followCandidates(hand: Card[], lead: Card[], ctx: SsCtx): Card[][] {
  const out = new Map<string, Card[]>();
  const add = (p: Card[]) => {
    if (p.length !== lead.length) return;
    if (followError(hand, lead, p, ctx)) return;
    const k = keyOf(p);
    if (!out.has(k)) out.set(k, p);
  };
  const n = lead.length;
  if (n === 1) {
    const seen = new Set<string>();
    for (const c of hand) {
      const k = `${c.suit}${c.rank}`;
      if (seen.has(k)) continue;
      seen.add(k);
      add([c]);
    }
    return [...out.values()];
  }
  for (const m of ['low', 'high', 'points'] as Mode[]) add(buildFollow(hand, lead, ctx, m));
  const suit = esuit(lead[0], ctx);
  const comps = decompose(lead, ctx);
  const inSuit = hand.filter((c) => esuit(c, ctx) === suit);
  const restLow = (picked: Card[]) => {
    const used = new Set(ids(picked));
    const rest = hand.filter((c) => !used.has(c.id));
    return [...picked, ...buildFollow(rest, lead, ctx, 'low').filter((c) => !used.has(c.id))].slice(
      0,
      n,
    );
  };
  if (n === 2 && comps.length === 1 && comps[0].kind === 'pair') {
    for (const p of pairPool(inSuit, ctx)) add([...p.cards]);
  }
  if (inSuit.length === 0 && suit !== 'T') {
    const trumps = hand.filter((c) => isTrump(c, ctx));
    if (trumps.length >= n) {
      for (const m of ['low', 'high'] as Mode[]) add(buildFrom(trumps, comps, n, ctx, m));
      if (n === 2 && comps.length === 1 && comps[0].kind === 'pair')
        for (const p of pairPool(trumps, ctx)) add([...p.cards]);
    }
  }
  if (inSuit.length > 0 && inSuit.length < n) {
    // 本门不够：本门全出，再按不同方式补
    for (const m of ['low', 'points'] as Mode[]) add(buildFollow(hand, lead, ctx, m));
    add(restLow(inSuit));
  }
  return [...out.values()];
}

function chooseFollow(view: SsView, seat: Seat, t: Tracker): Card[] {
  const ctx = t.ctx;
  const hand = view.hand;
  const trick = view.trick!;
  const plays = trick.plays;
  const lead = plays[0].cards;
  const n = lead.length;
  const myTeam = teamOf(seat);
  const after: Seat[] = [];
  for (let k = plays.length + 1; k < 4; k++) after.push((trick.leader + k) % 4);
  const oppsAfter = after.filter((s) => teamOf(s) !== myTeam);
  const partnerAfter = after.includes(t.partner);
  const trickPts = sumPoints(plays.flatMap((p) => p.cards));
  const final = hand.length === n;
  const late = hand.length - n <= 6;
  const comps = decompose(lead, ctx);
  const bottomVal = final ? t.bottomPts * bottomMultiplier(comps) : 0;
  const sigma = t.defender ? 1 : -1;
  const cands = followCandidates(hand, lead, ctx);
  if (!cands.length) return safeFollow(hand, lead, ctx, 'low');
  let best: { p: Card[]; u: number } | null = null;
  for (const p of cands) {
    const np = [...plays, { seat, cards: p }];
    const ws = np[trickWinnerIndex(np, ctx)].seat;
    const ourWin = teamOf(ws) === myTeam;
    let pw: number;
    if (ourWin) {
      if (!winnerBeatable(t, np, oppsAfter)) pw = 1;
      else pw = partnerAfter ? 0.55 : 0.35;
    } else if (partnerAfter) {
      pw = winnerBeatable(t, np, [t.partner]) ? 0.3 : 0;
    } else pw = 0;
    const pts = sumPoints(p);
    const v = trickPts + pts + 2.5 * after.length + bottomVal;
    const pDef = t.defender ? pw : 1 - pw;
    let u = sigma * pDef * v;
    u += pw * (final ? 0 : 2);
    u += t.defender ? -0.45 * pts : 0.35 * pts;
    u -= spendCost(p, hand, t, late);
    if (!best || u > best.u) best = { p, u };
  }
  return best!.p;
}

// ───────────────────────────── 领出 ─────────────────────────────

function chooseLead(view: SsView, seat: Seat, t: Tracker, rng: Rng): Card[] {
  const ctx = t.ctx;
  const hand = view.hand;
  const bySuit = new Map<ESuit, Card[]>();
  for (const c of hand) {
    const s = esuit(c, ctx);
    bySuit.set(s, [...(bySuit.get(s) ?? []), c]);
  }
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  const opps = others.filter((s) => teamOf(s) !== teamOf(seat));
  const lho = (seat + 1) % 4;
  const partner = t.partner;
  const trumps = bySuit.get('T') ?? [];
  const sideSuits = [...bySuit.entries()].filter(([s]) => s !== 'T');
  const dealerSide = !t.defender;
  const unseenT = unseenIn(t, 'T');
  const oppsHaveTrump =
    opps.some((o) => t.counts[o] > 0 && !t.voids[o].has('T')) && unseenT.length > 0;
  const ruffRisk = (suit: ESuit, comps: Comp[]) => opps.some((o) => mayRuff(t, o, suit, comps));

  // 0. 手里只剩一门且整手都是最大的：一把甩完（最后一墩带倍数抠底 / 保底）
  if (bySuit.size === 1) {
    const [suit, cards] = [...bySuit.entries()][0];
    const all = decompose(cards, ctx);
    const boss = bossComps(t, cards, others);
    if (boss.length === all.length && (suit === 'T' || !ruffRisk(suit, all))) return cards;
  }

  // 1. 副牌安全甩牌：每一组都是剩余牌里最大的
  let bestThrow: { cards: Card[]; score: number } | null = null;
  for (const [suit, cards] of sideSuits) {
    const boss = bossComps(t, cards, others);
    if (boss.length < 2) continue;
    const throwCards = boss.flatMap((c) => c.cards);
    const comps = decompose(throwCards, ctx);
    if (comps.some((c) => bossComps(t, c.cards, others).length !== 1)) continue;
    if (bossComps(t, throwCards, others).length !== comps.length) continue;
    if (ruffRisk(suit, comps)) continue;
    const score = throwCards.length + sumPoints(throwCards) * 0.2;
    if (!bestThrow || score > bestThrow.score) bestThrow = { cards: throwCards, score };
  }
  if (bestThrow) return bestThrow.cards;

  // 2. 副牌最大的拖拉机 / 对子
  for (const [suit, cards] of sideSuits) {
    const multi = bossComps(t, cards, others).filter((c) => c.pairs >= 1);
    for (const m of multi) if (!ruffRisk(suit, [m])) return m.cards;
  }

  // 3. 庄方调主：主有优势时用大主（对子 / 拖拉机优先）调，把对手的主吊光，好让副牌大牌走
  if (dealerSide && oppsHaveTrump && trumps.length) {
    const bossT = bossComps(t, trumps, others);
    const multi = bossT.filter((c) => c.pairs >= 1);
    const strong = trumps.length >= Math.max(4, unseenT.length * 0.5);
    if (multi.length && (strong || trumps.length >= 6)) return multi[0].cards;
    if (strong) {
      const single = bossT.find((c) => c.pairs === 0);
      if (single && trumps.length >= unseenT.length * 0.7) return single.cards;
      const small = lowSingle(trumps, ctx);
      if (small) return [small];
    }
  }

  // 4. 队友配合：出队友已断的门，让队友毙（下家断了也会先毙，避开）
  if (t.counts[partner] > 0 && !t.voids[partner].has('T')) {
    const pv = sideSuits.filter(
      ([s]) => t.voids[partner].has(s) && !(t.voids[lho].has(s) && !t.voids[lho].has('T')),
    );
    if (pv.length) {
      pv.sort((a, b) => a[1].length - b[1].length);
      const pick = lowSingle(pv[0][1], ctx, true);
      if (pick) return [pick];
    }
  }

  // 5. 副牌最大的单张（没人能毙时）
  for (const [suit, cards] of sideSuits) {
    const single = bossComps(t, cards, others).find((c) => c.pairs === 0);
    if (single && !ruffRisk(suit, [single])) return single.cards;
  }

  // 6. 主牌安全甩牌（庄方，或闲家最后几张）
  if (trumps.length && (dealerSide || hand.length <= 6)) {
    const boss = bossComps(t, trumps, others);
    if (boss.length >= 2) {
      const cards = boss.flatMap((c) => c.cards);
      if (bossComps(t, cards, others).length === decompose(cards, ctx).length) return cards;
    }
  }

  // 7. 闲家主很强时也调主
  if (!dealerSide && oppsHaveTrump && trumps.length >= Math.max(6, unseenT.length * 0.6)) {
    const multi = bossComps(t, trumps, others).filter((c) => c.pairs >= 1);
    if (multi.length) return multi[0].cards;
  }

  // 8. 出短门小牌做断门：避开对手已断（会被毙）的门，不出分
  if (sideSuits.length) {
    const scored = sideSuits.map(([s, cards]) => {
      let score = cards.length * 1.0;
      if (opps.some((o) => mayRuff(t, o, s, [{ kind: 'single', pairs: 0, top: 0, cards: [] }])))
        score += 6;
      if (t.voids[partner].has(s)) score -= 2;
      const low = lowSingle(cards, ctx, true)!;
      score += cardPoints(low) * 0.8 + seq(low, ctx) * 0.15;
      return { s, cards, low, score: score + rng.next() * 0.3 };
    });
    scored.sort((a, b) => a.score - b.score);
    const pick = scored[0];
    // 有小对子时出小对子逼对手拆对
    const pairs = pairPool(pick.cards, ctx).filter(
      (p) => p.seq <= 6 && cardPoints(p.cards[0]) === 0,
    );
    if (pairs.length && pick.cards.length >= 4) return [...pairs[0].cards];
    return [pick.low];
  }
  const small = lowSingle(trumps, ctx, true) ?? trumps[0];
  return [small];
}

/** 一门里最小的单张（尽量不带分、不拆对子） */
function lowSingle(cards: readonly Card[], ctx: SsCtx, allowPair = false): Card | null {
  const pairIds = new Set(pairPool(cards, ctx).flatMap((p) => ids(p.cards)));
  const pool = cards.filter((c) => allowPair || !pairIds.has(c.id));
  const list = pool.length ? pool : cards;
  if (!list.length) return null;
  return [...list].sort(
    (a, b) =>
      cardPoints(a) * 2 +
      seq(a, ctx) +
      (pairIds.has(a.id) ? 4 : 0) -
      (cardPoints(b) * 2 + seq(b, ctx) + (pairIds.has(b.id) ? 4 : 0)),
  )[0];
}
