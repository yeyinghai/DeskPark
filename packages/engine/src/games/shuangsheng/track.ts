import type { Card } from '../../core/cards';
import { createDeck } from '../../core/cards';
import type { Seat } from '../../core/types';
import type { Comp, ESuit, SsCtx } from './cards';
import {
  cardPoints,
  compBeatenBy,
  decompose,
  esuit,
  hasRunAbove,
  pairPool,
  seq as seqOf,
  shapeValue,
  sortComps,
} from './cards';
import type { SsTrick, SsView } from './index';
import type { TrickPlay } from './play';
import { trickWinnerIndex } from './play';

/**
 * 双升电脑的「记牌 + 断门推断」：只用桌上公开的信息（出过的牌、每墩谁出了什么）
 * 加上自己的手牌（扣底者还知道底牌），推断还没出现的牌、谁已经断了哪门、谁手里没有对子。
 */

const DECK = createDeck(2, true);

export interface Tracker {
  ctx: SsCtx;
  seat: Seat;
  partner: Seat;
  /** 我方是否闲家 */
  defender: boolean;
  /** 别人手里（或底牌里）可能还有的牌 */
  unseen: Card[];
  unseenBy: Map<ESuit, Card[]>;
  /** voids[s] 包含某门：s 已经断了这门（跟牌时没跟够） */
  voids: Set<ESuit>[];
  /** noPairs[s] 包含某门：s 这门已经没有对子了（该跟对子时没跟出） */
  noPairs: Set<ESuit>[];
  /** 底牌分：扣底者确切知道，其他人为估计值 */
  bottomPts: number;
  bottomKnown: boolean;
  counts: number[];
}

export const teamOf = (s: Seat) => s % 2;

export function track(view: SsView, seat: Seat, ctx: SsCtx): Tracker {
  const known = new Set<number>();
  for (const c of view.hand) known.add(c.id);
  for (const c of view.played) known.add(c.id);
  const bottom = view.bottom ?? null;
  if (bottom) for (const c of bottom) known.add(c.id);
  const unseen = DECK.filter((c) => !known.has(c.id));
  const unseenBy = new Map<ESuit, Card[]>();
  for (const c of unseen) {
    const s = esuit(c, ctx);
    const list = unseenBy.get(s);
    if (list) list.push(c);
    else unseenBy.set(s, [c]);
  }
  const voids = [0, 1, 2, 3].map(() => new Set<ESuit>());
  const noPairs = [0, 1, 2, 3].map(() => new Set<ESuit>());
  const tricks: SsTrick[] = [...(view.tricks ?? [])];
  if (view.trick && view.trick.plays.length) tricks.push(view.trick);
  for (const t of tricks) inferTrick(t.plays, ctx, voids, noPairs);
  for (let s = 0; s < 4; s++) for (const v of voids[s]) noPairs[s].add(v);
  // 估计底牌分：没出现的分按张数比例分摊到底牌
  const hiddenPts = unseen.reduce((n, c) => n + cardPoints(c), 0);
  const bottomPts = bottom
    ? bottom.reduce((n, c) => n + cardPoints(c), 0)
    : unseen.length > 0
      ? (hiddenPts * 8) / unseen.length
      : 0;
  return {
    ctx,
    seat,
    partner: (seat + 2) % 4,
    defender: teamOf(seat) !== view.dealerTeam,
    unseen,
    unseenBy,
    voids,
    noPairs,
    bottomPts,
    bottomKnown: !!bottom,
    counts: view.handCounts,
  };
}

function inferTrick(
  plays: readonly TrickPlay[],
  ctx: SsCtx,
  voids: Set<ESuit>[],
  noPairs: Set<ESuit>[],
): void {
  if (!plays.length) return;
  const lead = plays[0].cards;
  const suit = esuit(lead[0], ctx);
  const comps = decompose(lead, ctx);
  const needPairs = comps.reduce((n, c) => n + c.pairs, 0);
  for (let i = 1; i < plays.length; i++) {
    const p = plays[i];
    const inSuit = p.cards.filter((c) => esuit(c, ctx) === suit);
    if (inSuit.length < lead.length) {
      voids[p.seat].add(suit);
      continue;
    }
    if (needPairs > 0 && pairPool(inSuit, ctx).length < needPairs) noPairs[p.seat].add(suit);
  }
}

export const unseenIn = (t: Tracker, suit: ESuit): Card[] => t.unseenBy.get(suit) ?? [];

/** seat 可能还有 suit 这门的牌 */
export const mayHold = (t: Tracker, s: Seat, suit: ESuit) =>
  t.counts[s] > 0 && !t.voids[s].has(suit) && unseenIn(t, suit).length > 0;

/**
 * seats 中是否有人可能用同门牌压过 comp（按没出现的牌最坏情况算）。
 * 断门的人不算；对子 / 拖拉机还排除已知没有对子的人。
 */
export function compBeatable(t: Tracker, comp: Comp, suit: ESuit, seats: readonly Seat[]): boolean {
  const holders = seats.filter(
    (s) => mayHold(t, s, suit) && !(comp.pairs > 0 && t.noPairs[s].has(suit)),
  );
  if (!holders.length) return false;
  return compBeatenBy(comp, unseenIn(t, suit), t.ctx);
}

/** 一组同门牌里，没有任何其他人能压过的组件（大牌 / 大对 / 大拖拉机） */
export function bossComps(t: Tracker, cards: readonly Card[], seats: readonly Seat[]): Comp[] {
  if (!cards.length) return [];
  const suit = esuit(cards[0], t.ctx);
  return decompose(cards, t.ctx).filter((c) => !compBeatable(t, c, suit, seats));
}

/** seat 可能断了 suit 且还有主可以毙（只看已知断门） */
export function mayRuff(t: Tracker, s: Seat, suit: ESuit, comps: Comp[]): boolean {
  if (suit === 'T' || t.counts[s] === 0) return false;
  const voidHere = t.voids[s].has(suit) || unseenIn(t, suit).length === 0;
  if (!voidHere) return false;
  if (t.voids[s].has('T')) return false;
  const trumps = unseenIn(t, 'T');
  const n = comps.reduce((k, c) => k + c.cards.length, 0);
  if (trumps.length < n) return false;
  const pairs = comps.reduce((k, c) => k + c.pairs, 0);
  if (pairs > 0) {
    if (t.noPairs[s].has('T')) return false;
    if (pairPool(trumps, t.ctx).length < pairs) return false;
  }
  return true;
}

/**
 * 当前这墩里 winner 的牌，后面 seats 这些人有没有可能压过（毙牌 / 盖毙 / 同门更大）。
 * plays 是到目前为止（含 winner）的出牌。
 */
export function winnerBeatable(t: Tracker, plays: readonly TrickPlay[], seats: readonly Seat[]) {
  if (!seats.length) return false;
  const ctx = t.ctx;
  const lead = plays[0].cards;
  const comps = sortComps(decompose(lead, ctx));
  const leadSuit = esuit(lead[0], ctx);
  const w = plays[trickWinnerIndex(plays, ctx)];
  const wSuit = esuit(w.cards[0], ctx);
  const value = shapeValue(w.cards, comps, ctx) ?? -1;
  const big = comps[0];
  // 用最大组件近似整手牌型：要压过必须有同样的牌型且更大
  const probe: Comp = { ...big, top: value };
  for (const s of seats) {
    if (t.counts[s] === 0) continue;
    if (wSuit === leadSuit) {
      if (mayHold(t, s, leadSuit) && !(probe.pairs > 0 && t.noPairs[s].has(leadSuit))) {
        if (comps.length === 1 && compBeatenBy(probe, unseenIn(t, leadSuit), ctx)) return true;
      }
      if (leadSuit !== 'T' && mayRuff(t, s, leadSuit, comps)) return true;
    } else {
      // 已经被毙：后面的人要断门且有更大的主才能盖毙
      if (!mayRuff(t, s, leadSuit, comps)) continue;
      if (probe.pairs > 0) {
        if (hasRunAbove(unseenIn(t, 'T'), ctx, Math.max(1, probe.pairs), value)) return true;
      } else if (unseenIn(t, 'T').some((c) => seqOf(c, ctx) > value)) return true;
    }
  }
  return false;
}
