import { describe, expect, it } from 'vitest';
import { chess960Fen } from './chess960.ts';
import { Game } from './game.ts';
import { findOpening, lookupOpening, openingMatches, searchOpenings } from './openings.ts';

function fensOf(uciMoves: string[]): string[] {
  const g = new Game();
  const fens = [g.fen];
  for (const m of uciMoves) {
    expect(g.play(m)).toBe(true);
    fens.push(g.fen);
  }
  return fens;
}

describe('openings', () => {
  it('names a Chess960 game by its start’s number, and never by an ECO opening', () => {
    const g = new Game(chess960Fen(518), 'chess960');
    g.play('e2e4');
    g.play('c7c5');
    expect(findOpening(g.fens, 'chess960')).toEqual({ eco: '', name: 'Chess960 #518', ply: 0 });
    const edited = new Game('4k3/8/8/8/8/8/8/R3K2R w HA - 0 1', 'chess960');
    expect(findOpening(edited.fens, 'chess960')).toEqual({ eco: '', name: 'Chess960', ply: 0 });
  });

  it('recognizes common openings including pseudo-en-passant positions', () => {
    const sicilian = fensOf(['e2e4', 'c7c5']);
    expect(findOpening(sicilian, 'standard')).toEqual({
      eco: 'B20',
      name: 'Sicilian Defense',
      ply: 2,
    });

    const najdorf = fensOf([
      'e2e4',
      'c7c5',
      'g1f3',
      'd7d6',
      'd2d4',
      'c5d4',
      'f3d4',
      'g8f6',
      'b1c3',
      'a7a6',
    ]);
    const hit = findOpening(najdorf, 'standard');
    expect(hit?.eco).toBe('B90');
    expect(hit?.name).toContain('Sicilian Defense: Najdorf Variation');
    expect(hit?.ply).toBe(10);
  });

  it('returns the deepest matching opening even after leaving book', () => {
    const fens = fensOf(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'a6a5']);
    const hit = findOpening(fens, 'standard');
    expect(hit?.eco).toBe('C70');
    expect(hit?.name).toContain('Ruy Lopez');
    expect(hit?.ply).toBe(6);
  });

  it('returns null for an unrecognized custom position', () => {
    expect(lookupOpening('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')).toBeNull();
  });

  it('matches ECO ranges, prefixes, and multi-word names', () => {
    expect(openingMatches('B90', 'Sicilian Defense: Najdorf Variation', 'B20-B99')).toBe(true);
    expect(openingMatches('C70', 'Ruy Lopez', 'B20-B99')).toBe(false);
    expect(openingMatches('B90', 'Sicilian Defense: Najdorf Variation', 'b9')).toBe(true);
    expect(openingMatches('B90', 'Sicilian Defense: Najdorf Variation', 'najdorf sicilian')).toBe(
      true,
    );
    expect(openingMatches('B90', 'Sicilian Defense: Najdorf Variation', 'french')).toBe(false);
    expect(openingMatches('', '', '')).toBe(true);
  });
});

describe('searchOpenings', () => {
  it('finds a named opening by name words or ECO code', () => {
    const najdorf = searchOpenings('najdorf', 100);
    expect(najdorf.length).toBeGreaterThan(5);
    expect(najdorf.every((o) => o.name.includes('Najdorf'))).toBe(true);
    expect(searchOpenings('C42', 100).every((o) => o.eco === 'C42')).toBe(true);
    expect(searchOpenings('', 3)).toHaveLength(3);
  });
});
