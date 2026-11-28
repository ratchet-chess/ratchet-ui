import { describe, expect, it } from 'vitest';
import { STANDARD_ADJUDICATION } from './adjudicate.ts';
import type { TournamentConfig } from './format.ts';
import { configOf, gamesOf, pairsOf } from './records.ts';

describe('records', () => {
  it('reads back a config as it was saved', () => {
    const c: TournamentConfig = {
      id: 'x',
      name: 'test',
      created: '2026-11-18T00:00:00.000Z',
      format: { kind: 'match', pairs: 100, sprt: { elo0: 0, elo1: 5, alpha: 0.05, beta: 0.05 } },
      entrants: ['ratchet-0.3.14', 'ratchet-0.3.14'],
      control: '10+0.1',
      book: '8moves_v3.pgn',
      adjudication: STANDARD_ADJUDICATION,
      concurrency: 4,
      paired: true,
      seed: 7,
    };
    expect(configOf(JSON.stringify(c))).toEqual(c);
  });

  it('reads back a Swiss and a knockout', () => {
    const c: TournamentConfig = {
      id: 'y',
      name: 'test',
      created: '2026-11-18T00:00:00.000Z',
      format: { kind: 'swiss', rounds: 5 },
      entrants: ['a', 'b', 'c'],
      control: '10+0.1',
      book: '',
      adjudication: null,
      concurrency: 2,
      paired: true,
      seed: 1,
    };
    expect(configOf(JSON.stringify(c))).toEqual(c);
    const k = { ...c, format: { kind: 'knockout', pairs: 2 } } as const;
    expect(configOf(JSON.stringify(k))).toEqual(k);
    const pl: TournamentConfig = {
      ...c,
      entrants: ['new-1', 'r1', 'r2', 'r3', 'r4'],
      format: {
        kind: 'placement',
        candidates: 1,
        rungElos: [1500, 2000, 2500, 3000],
        hints: [2200],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 4,
        families: ['New', 'R1', 'R2', 'R3', 'R4'],
      },
    };
    expect(configOf(JSON.stringify(pl))).toEqual(pl);
    const me: TournamentConfig = {
      ...c,
      format: { kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 },
    };
    expect(configOf(JSON.stringify(me))).toEqual(me);
  });

  it('skips a line cut short, and keeps the rest', () => {
    const text = `{"pair":0,"a":0,"b":1,"round":0,"opening":"e4 e5"}\n{"pair":1,"a":0,"b":1,"rou`;
    expect(pairsOf(text)).toEqual([{ pair: 0, a: 0, b: 1, round: 0, opening: 'e4 e5' }]);
  });

  it('refuses a game whose result is not one', () => {
    const text = `{"pair":0,"game":0,"white":0,"black":1,"result":"*","reason":"","plies":3}\n`;
    expect(gamesOf(text)).toEqual([]);
  });

  it('preserves optional passive nps fields on game records and ignores invalid values', () => {
    const text = [
      JSON.stringify({
        pair: 0,
        game: 0,
        white: 0,
        black: 1,
        result: '1-0',
        reason: 'checkmate',
        plies: 42,
        wnps: 812_345.4,
        bnps: 650_000,
      }),
      JSON.stringify({
        pair: 0,
        game: 1,
        white: 1,
        black: 0,
        result: '0-1',
        reason: 'checkmate',
        plies: 38,
        wnps: -10,
      }),
    ].join('\n');
    expect(gamesOf(text)).toEqual([
      {
        pair: 0,
        game: 0,
        white: 0,
        black: 1,
        result: '1-0',
        reason: 'checkmate',
        plies: 42,
        wnps: 812_345,
        bnps: 650_000,
      },
      {
        pair: 0,
        game: 1,
        white: 1,
        black: 0,
        result: '0-1',
        reason: 'checkmate',
        plies: 38,
      },
    ]);
  });
});
