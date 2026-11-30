import { describe, expect, it } from 'vitest';
import type { Seat } from '../src';
import { Rng, SYSTEM_SEAT, shuangsheng } from '../src';
import type { SsAction, SsState, SsView } from '../src/games/shuangsheng';
import { ssOldBot } from './fixtures/ss-old-bot';

/**
 * 新旧双升电脑对打评测（默认跳过，不属于常规测试）：
 *   SS_EVAL=1 npx vitest run packages/engine/test/ss-bot-eval.test.ts
 * 可选：SS_MATCHES=每种座位的场数（默认 150），SS_SEED=起始种子。
 * 同一批种子打两遍：新电脑坐 0/2（对家组队），再换到 1/3，抵消发牌运气。
 */

type Bot = (view: SsView, seat: Seat, rng: Rng) => SsAction;

interface MatchStats {
  newWon: boolean;
  rounds: number;
  /** 新电脑一方做闲家时的得分 / 局数 */
  newDefPts: number;
  newDefRounds: number;
  oldDefPts: number;
  oldDefRounds: number;
  /** 新 / 旧一方累计升级数 */
  newUp: number;
  oldUp: number;
  /** 新电脑一方赢下的局数（庄方守住或闲家上台） */
  newRoundWins: number;
  maxMs: number;
  decisions: number;
  totalMs: number;
}

function playMatch(seed: number, newTeam: 0 | 1, maxRounds = 120): MatchStats {
  const bots: Bot[] = [0, 1, 2, 3].map((s) =>
    s % 2 === newTeam ? shuangsheng.bot : (ssOldBot as Bot),
  );
  let st: SsState = shuangsheng.setup({ players: [], options: { startLevel: 2 }, seed });
  const rng = new Rng(seed ^ 0x9e3779b9);
  const m: MatchStats = {
    newWon: false,
    rounds: 0,
    newDefPts: 0,
    newDefRounds: 0,
    oldDefPts: 0,
    oldDefRounds: 0,
    newUp: 0,
    oldUp: 0,
    newRoundWins: 0,
    maxMs: 0,
    decisions: 0,
    totalMs: 0,
  };
  let seen = 0;
  for (let step = 0; step < 2_000_000 && !shuangsheng.isOver(st); step++) {
    if (st.history.length !== seen) {
      seen = st.history.length;
      const r = st.history[seen - 1];
      m.rounds++;
      const defTeam = 1 - r.dealerTeam;
      if (defTeam === newTeam) {
        m.newDefPts += r.defenderPoints;
        m.newDefRounds++;
      } else {
        m.oldDefPts += r.defenderPoints;
        m.oldDefRounds++;
      }
      const upTeam = r.side === 'dealer' ? r.dealerTeam : defTeam;
      if (upTeam === newTeam) m.newRoundWins++;
      if (upTeam === newTeam) m.newUp += r.up;
      else m.oldUp += r.up;
      if (m.rounds >= maxRounds) break;
    }
    const active = shuangsheng.activeSeats(st);
    if (!active.length) {
      st = shuangsheng.apply(st, SYSTEM_SEAT, shuangsheng.autoAdvance!(st)!.action);
      continue;
    }
    const seat = active[rng.int(active.length)];
    const view = shuangsheng.view(st, seat);
    const t0 = performance.now();
    const action = bots[seat](view, seat, rng);
    const dt = performance.now() - t0;
    if (seat % 2 === newTeam && st.phase === 'play') {
      m.maxMs = Math.max(m.maxMs, dt);
      m.decisions++;
      m.totalMs += dt;
    }
    const err = shuangsheng.validate(st, seat, action);
    if (err) throw new Error(`seed ${seed} seat ${seat}: ${err} ${JSON.stringify(action)}`);
    st = shuangsheng.apply(st, seat, action);
  }
  if (st.winnerTeam !== null) m.newWon = st.winnerTeam === newTeam;
  else m.newWon = st.levels[newTeam] > st.levels[1 - newTeam];
  return m;
}

describe.skipIf(!process.env.SS_EVAL)('双升新旧电脑对打评测', () => {
  it('新电脑 vs 旧电脑', { timeout: 3_600_000 }, () => {
    const n = Number(process.env.SS_MATCHES ?? 150);
    const base = Number(process.env.SS_SEED ?? 1000);
    const lines: string[] = [];
    const all: MatchStats[] = [];
    for (const newTeam of [0, 1] as const) {
      const ms: MatchStats[] = [];
      for (let i = 0; i < n; i++) ms.push(playMatch(base + i, newTeam));
      all.push(...ms);
      lines.push(summary(`新电脑坐 ${newTeam === 0 ? '0/2' : '1/3'}`, ms));
    }
    lines.push(summary('合计', all));
    console.log(lines.join('\n'));
    expect(all.length).toBe(2 * n);
  });
});

function summary(label: string, ms: MatchStats[]): string {
  const sum = (f: (m: MatchStats) => number) => ms.reduce((s, m) => s + f(m), 0);
  const wins = sum((m) => (m.newWon ? 1 : 0));
  const rounds = sum((m) => m.rounds);
  const nd = sum((m) => m.newDefRounds);
  const od = sum((m) => m.oldDefRounds);
  const dec = sum((m) => m.decisions);
  return (
    `${label}：${ms.length} 场 ${rounds} 局，新电脑胜 ${wins} 场（${((100 * wins) / ms.length).toFixed(1)}%），` +
    `赢下 ${((100 * sum((m) => m.newRoundWins)) / rounds).toFixed(1)}% 的局；` +
    `新电脑做闲家平均得分 ${(sum((m) => m.newDefPts) / Math.max(1, nd)).toFixed(1)}（${nd} 局），` +
    `旧电脑做闲家平均得分 ${(sum((m) => m.oldDefPts) / Math.max(1, od)).toFixed(1)}（${od} 局）；` +
    `每局平均升级 新 ${(sum((m) => m.newUp) / rounds).toFixed(2)} / 旧 ${(sum((m) => m.oldUp) / rounds).toFixed(2)}；` +
    `出牌决策平均 ${(sum((m) => m.totalMs) / Math.max(1, dec)).toFixed(2)}ms、最长 ${Math.max(...ms.map((m) => m.maxMs)).toFixed(1)}ms`
  );
}
