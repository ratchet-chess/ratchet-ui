import { describe, expect, it } from 'vitest';
import type { GameRecord, PairRecord, Result } from '../../match/summary.ts';
import { bookOf, byOpening } from './openings.ts';

const pair = (n: number, opening: string): PairRecord => ({
  pair: n,
  a: 0,
  b: 1,
  round: 0,
  opening,
});
const game = (p: number, g: 0 | 1, result: Result): GameRecord => ({
  pair: p,
  game: g,
  white: g === 0 ? 0 : 1,
  black: g === 0 ? 1 : 0,
  result,
  reason: 'checkmate',
  plies: 60,
});

describe('results by opening', () => {
  it('counts each opening’s games, White’s score, draws and one-sided pairs', () => {
    const rows = byOpening(
      [pair(0, '1. e4 c5'), pair(1, '1. d4 Nf6'), pair(2, '1. e4 c5'), pair(3, '')],
      [
        // engine 0 wins both: White in the first, Black in the second
        game(0, 0, '1-0'),
        game(0, 1, '0-1'),
        // White wins both: one game each, so not one-sided
        game(1, 0, '1-0'),
        game(1, 1, '1-0'),
        game(2, 0, '1/2-1/2'),
        game(2, 1, '1/2-1/2'),
        // a pair still playing its second game
        game(3, 0, '0-1'),
      ],
    );
    expect(rows).toEqual([
      { opening: '1. e4 c5', games: 4, whiteScore: 0.5, draws: 2, pairs: 2, oneSided: 1 },
      { opening: '1. d4 Nf6', games: 2, whiteScore: 1, draws: 0, pairs: 1, oneSided: 0 },
      { opening: '', games: 1, whiteScore: 0, draws: 0, pairs: 0, oneSided: 0 },
    ]);
  });

  it('puts one-sided openings first among the equally played', () => {
    const rows = byOpening(
      [pair(0, 'a'), pair(1, 'b'), pair(2, 'c')],
      [
        // White wins both
        game(0, 0, '1-0'),
        game(0, 1, '1-0'),
        game(1, 0, '1/2-1/2'),
        game(1, 1, '1/2-1/2'),
        // engine 0 wins both
        game(2, 0, '1-0'),
        game(2, 1, '0-1'),
      ],
    );
    expect(rows.map((r) => r.opening)).toEqual(['c', 'a', 'b']);
  });

  it('sums the book: White’s score over every game, draws and one-sided pairs', () => {
    const book = bookOf(
      byOpening(
        [pair(0, 'a'), pair(1, 'b')],
        [game(0, 0, '1-0'), game(0, 1, '0-1'), game(1, 0, '1/2-1/2'), game(1, 1, '1-0')],
      ),
    );
    expect(book).toEqual({ games: 4, whiteScore: 0.625, draws: 1, pairs: 2, oneSided: 1 });
    expect(bookOf([]).whiteScore).toBe(0);
  });
});
