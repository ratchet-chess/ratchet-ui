import { describe, expect, it } from 'vitest';
import { parseControl } from '../../chess/clock.ts';
import { plannedGames, type Format } from '../../match/format.ts';
import type { GameRecord } from '../../match/summary.ts';
import {
  estimateText,
  gameMs,
  lengthsOf,
  leftMs,
  PAST_GAMES,
  plannedMs,
  stepsOf,
} from './estimate.ts';

const tc = (text: string) => {
  const c = parseControl(text);
  if (!c) throw new Error(text);
  return c;
};

const field = (n: number) => Array.from({ length: n }, (_, k) => `e-${k}`);

/** no past games, so every length is fastchess-gui's */
const NONE = new Map<string, number>();

const SPRT = { elo0: 0, elo1: 5, alpha: 0.05, beta: 0.05 };

describe('a tournament’s time by its control', () => {
  it('takes a game’s length as fastchess-gui does, with no clock under nodes or depth', () => {
    expect(gameMs(tc('10+0.1'))).toBe(32_000);
    expect(gameMs(tc('1s/move'))).toBe(120_000);
    // 60 moves a side, a 15-minute period spent over its 40 moves
    expect(gameMs(tc('40/15'))).toBe(2_700_000);
    expect(gameMs(tc('200k nodes'))).toBeNull();
    expect(gameMs(tc('depth 12'))).toBeNull();
  });

  it('splits every format into steps that hold its planned games', () => {
    const formats: Format[] = [
      { kind: 'match', pairs: 50, sprt: null },
      { kind: 'match', pairs: 500, sprt: SPRT },
      { kind: 'roundrobin', cycles: 2 },
      { kind: 'gauntlet', seeds: 2, cycles: 1 },
      { kind: 'swiss', rounds: 5 },
      { kind: 'knockout', pairs: 2 },
      { kind: 'multielim', pairs: 2, losses: 2, maxRounds: 6 },
      {
        kind: 'placement',
        candidates: 2,
        rungElos: [1800, 2000, 2200, 2400, 2600, 2800],
        hints: [null, null],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 2,
      },
    ];
    for (const f of formats)
      for (const n of [2, 3, 5, 8, 9])
        for (const paired of [true, false]) {
          const sum = stepsOf(f, n, paired).reduce((a, b) => a + b, 0);
          expect(sum, `${f.kind} of ${n}`).toBe(Math.max(0, plannedGames(f, n, paired)));
        }
  });

  it('plays a round of a Swiss, and of a knockout, before the next', () => {
    expect(stepsOf({ kind: 'swiss', rounds: 3 }, 4, true)).toEqual([4, 4, 4]);
    // 5 engines: 3 byes in the first round of a bracket of 8
    expect(stepsOf({ kind: 'knockout', pairs: 2 }, 5, true)).toEqual([4, 8, 4]);
  });

  it('matches fastchess-gui’s own cases for a round robin of three', () => {
    const setup = {
      format: { kind: 'roundrobin', cycles: 1 } as Format,
      entrants: field(3),
      paired: true,
      concurrency: 3,
      control: '60+1',
    };
    // 6 games of 2 × (60 + 60 × 1) s, three at a time
    expect(plannedMs(setup, NONE)).toEqual({ ms: 480_000, likelyMs: null, byPast: false });
    expect(plannedMs({ ...setup, concurrency: 2 }, NONE)?.ms).toBe(720_000);
    expect(plannedMs({ ...setup, concurrency: 2, control: '0.5s/move' }, NONE)?.ms).toBe(180_000);
    expect(plannedMs({ ...setup, control: '200k nodes' }, NONE)).toBeNull();
  });

  it('caps the games at once by a round’s games', () => {
    const swiss = {
      format: { kind: 'swiss', rounds: 3 } as Format,
      entrants: field(4),
      paired: true,
      concurrency: 7,
      control: '10+0.1',
    };
    // 4 games a round on 7 slots: a round lasts a game
    expect(plannedMs(swiss, NONE)?.ms).toBe(3 * 32_000);
  });

  it('gives an SPRT its time at the estimate and at its cap', () => {
    const sprt = {
      format: { kind: 'match', pairs: 26_000, sprt: SPRT } as Format,
      entrants: field(2),
      paired: true,
      concurrency: 7,
      control: '10+0.1',
    };
    const e = plannedMs(sprt, NONE);
    // about 25,590 games at a bound; 52,000 at the cap
    expect(e).toEqual({ ms: 7429 * 32_000, likelyMs: 3656 * 32_000, byPast: false });
    expect(e && estimateText(e, sprt.format, tc(sprt.control))).toBe('≈ 33 h · ≤ 2 d 18 h');
    // a cap below the estimate leaves one figure
    const short = { ...sprt, format: { kind: 'match', pairs: 1000, sprt: SPRT } as Format };
    const s = plannedMs(short, NONE);
    expect(s && estimateText(s, short.format, tc(short.control))).toBe('≤ 2 h 33 min');
  });

  it('marks the time as its games count are marked', () => {
    const base = { entrants: field(8), paired: true, concurrency: 4, control: '10+0.1' };
    const rr = { ...base, format: { kind: 'roundrobin', cycles: 1 } as Format };
    const ko = { ...base, format: { kind: 'knockout', pairs: 2 } as Format };
    const rrMs = plannedMs(rr, NONE);
    const koMs = plannedMs(ko, NONE);
    expect(rrMs && estimateText(rrMs, rr.format, tc(rr.control))).toBe('≈ 7 min');
    expect(koMs && estimateText(koMs, ko.format, tc(ko.control))).toBe('≥ 4 min');
  });

  it('gives no time for a count typed in part', () => {
    const swiss = {
      format: { kind: 'swiss', rounds: 3 } as Format,
      entrants: field(4),
      paired: true,
      concurrency: 7,
      control: '10+0.1',
    };
    for (const rounds of [-1, 2.5, Number.NaN, 0])
      expect(plannedMs({ ...swiss, format: { kind: 'swiss', rounds } }, NONE)).toBeNull();
    for (const concurrency of [0, 2.5, Number.NaN])
      expect(plannedMs({ ...swiss, concurrency }, NONE)).toBeNull();
  });

  it('takes a started tournament’s share of the games left', () => {
    const setup = {
      format: { kind: 'match', pairs: 50, sprt: null } as Format,
      entrants: field(2),
      paired: true,
      concurrency: 4,
      control: '10+0.1',
    };
    // 100 games, 25 at a time: 800 s; 40 played
    expect(leftMs(setup, 40, 100, NONE)).toEqual({ ms: 480_000, likelyMs: null, byPast: false });
    expect(leftMs(setup, 100, 100, NONE)?.ms).toBe(0);
  });
});

const game = (ms: number | undefined, reason = 'checkmate'): GameRecord => ({
  pair: 0,
  game: 0,
  white: 0,
  black: 1,
  result: '1-0',
  reason,
  plies: 80,
  ...(ms === undefined ? {} : { ms }),
});

describe('a game’s length from this browser’s past games', () => {
  const run = (control: string, games: GameRecord[]) => ({ control, games });

  it('takes the mean under a control once it has enough games', () => {
    const few = Array.from({ length: PAST_GAMES - 1 }, () => game(40_000));
    expect(lengthsOf([run('10+0.1', few)]).size).toBe(0);
    // two runs of one control pool their games, by the control's resolved label
    const lengths = lengthsOf([run('10+0.1', few), run(' 10+0.1 ', [game(60_000)])]);
    expect(lengths.get('10+0.1')).toBe((40_000 * (PAST_GAMES - 1) + 60_000) / PAST_GAMES);
  });

  it('leaves out forfeits that say nothing of the length, and games with no time', () => {
    const lost = [
      game(10, 'Stash 25.0 played an illegal move, e1e9'),
      game(10, 'Stash 25.0 gave no move in 30 s under a node budget; it may not take go nodes'),
      game(10, 'an engine failed: out of memory'),
      game(undefined),
      game(0),
    ];
    const ok = Array.from({ length: PAST_GAMES - 1 }, () => game(30_000));
    const lengths = lengthsOf([
      run('10+0.1', [...ok, ...lost, game(30_000, 'White ran out of time')]),
    ]);
    expect(lengths.get('10+0.1')).toBe(30_000);
  });

  it('replaces fastchess-gui’s length, and gives one to a control with no clock', () => {
    const setup = {
      format: { kind: 'roundrobin', cycles: 1 } as Format,
      entrants: field(3),
      paired: true,
      concurrency: 3,
      control: '60+1',
    };
    const lengths = new Map([
      ['60+1', 100_000],
      ['200k nodes', 90_000],
    ]);
    // 6 games, three at a time: two game lengths
    expect(plannedMs(setup, lengths)).toEqual({ ms: 200_000, likelyMs: null, byPast: true });
    const nodes = { ...setup, control: '200k nodes' };
    const e = plannedMs(nodes, lengths);
    expect(e).toEqual({ ms: 180_000, likelyMs: null, byPast: true });
    expect(e && estimateText(e, nodes.format, tc(nodes.control))).toBe('≈ 3 min by past games');
    expect(leftMs(nodes, 3, 6, lengths)).toEqual({ ms: 90_000, likelyMs: null, byPast: true });
  });
});
