import { describe, expect, it } from 'vitest';
import type { GameRecord } from '../../match/summary.ts';
import { anySearch, searchOf } from './search.ts';

const game = (white: number, black: number, more: Partial<GameRecord>): GameRecord => ({
  pair: 0,
  game: 0,
  white,
  black,
  result: '1/2-1/2',
  reason: 'threefold repetition',
  plies: 80,
  ...more,
});

describe('each engine’s search over a tournament', () => {
  it('takes each figure’s mean over the games that report it, from either color', () => {
    const rows = searchOf(
      [
        game(0, 1, { wdepth: 12, bdepth: 10, wnps: 400_000, bnps: 200_000, wmovems: 300 }),
        game(1, 0, { wdepth: 11, bdepth: 14, wseldepth: 20, bmovems: 500 }),
        // a game from before the search was recorded adds nothing
        game(0, 1, {}),
      ],
      3,
    );
    expect(rows[0]).toEqual({ entrant: 0, depth: 13, seldepth: null, nps: 400_000, moveMs: 400 });
    expect(rows[1]).toEqual({ entrant: 1, depth: 10.5, seldepth: 20, nps: 200_000, moveMs: null });
    // an engine with no game yet
    expect(rows[2]).toEqual({ entrant: 2, depth: null, seldepth: null, nps: null, moveMs: null });
    expect(anySearch(rows)).toBe(true);
    expect(anySearch(searchOf([game(0, 1, {})], 2))).toBe(false);
  });
});
