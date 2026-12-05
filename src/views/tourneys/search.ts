/** Each engine's search over a tournament's games, from the means each game record keeps. */
import type { GameRecord } from '../../match/summary.ts';

/** one engine's search: means over the games that report each figure, null over none */
export interface EntrantSearch {
  entrant: number;
  depth: number | null;
  seldepth: number | null;
  /** nodes per second, over the timed games */
  nps: number | null;
  /** wall time a move in milliseconds */
  moveMs: number | null;
}

type Figure = 'depth' | 'seldepth' | 'nps' | 'moveMs';

const SIDES: Record<Figure, readonly [keyof GameRecord, keyof GameRecord]> = {
  depth: ['wdepth', 'bdepth'],
  seldepth: ['wseldepth', 'bseldepth'],
  nps: ['wnps', 'bnps'],
  moveMs: ['wmovems', 'bmovems'],
};

const FIGURES: readonly Figure[] = ['depth', 'seldepth', 'nps', 'moveMs'];

/**
 * each of `entrants` engines' search, in entrant order: each figure the mean of its games' means,
 * one game counting once; a game that does not report a figure leaves it out
 */
export function searchOf(games: readonly GameRecord[], entrants: number): EntrantSearch[] {
  const sums = Array.from({ length: entrants }, () =>
    Object.fromEntries(FIGURES.map((f) => [f, { sum: 0, n: 0 }])),
  );
  for (const g of games) {
    for (const f of FIGURES) {
      const [w, b] = SIDES[f];
      for (const [entrant, key] of [
        [g.white, w],
        [g.black, b],
      ] as const) {
        const v = g[key];
        const s = sums[entrant]?.[f];
        if (s && typeof v === 'number' && v > 0) {
          s.sum += v;
          s.n += 1;
        }
      }
    }
  }
  return sums.map((s, entrant) => {
    const mean = (f: Figure) => {
      const x = s[f];
      return x && x.n > 0 ? x.sum / x.n : null;
    };
    return {
      entrant,
      depth: mean('depth'),
      seldepth: mean('seldepth'),
      nps: mean('nps'),
      moveMs: mean('moveMs'),
    };
  });
}

/** true when any engine has a figure to show */
export const anySearch = (rows: readonly EntrantSearch[]): boolean =>
  rows.some((r) => r.depth !== null || r.nps !== null || r.moveMs !== null);
