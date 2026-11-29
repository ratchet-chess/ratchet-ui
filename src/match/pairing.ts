import { BYE, type Pairing } from './format.ts';
import { pointsOf, type GameRecord, type PairRecord } from './summary.ts';

/**
 * Shared pairing and round-director primitives used by Swiss, knockout, placement, and multi-elim
 * tournament directors.
 */

/** What a director answers when a game slot is free. */
export type Next =
  /** the next pair to issue */
  | Pairing
  /** no pair can be issued until a game in play finishes, as between a Swiss round's results */
  | 'wait'
  /** the format has issued every pair it will */
  | 'done';

/**
 * Decides a tournament's next pair from what is already issued and finished. It keeps no state of
 * its own, so a resumed tournament gets the same pairs from its saved records.
 */
export interface Director {
  next(pairs: readonly PairRecord[], games: readonly GameRecord[]): Next;
}

/** each pair's finished games, by pair number */
export function gamesByPair(games: readonly GameRecord[]): Map<number, GameRecord[]> {
  const out = new Map<number, GameRecord[]>();
  for (const g of games) {
    const list = out.get(g.pair);
    if (list) list.push(g);
    else out.set(g.pair, [g]);
  }
  return out;
}

/** total points scored by entrant `who` across `gs` */
export const scoreOf = (gs: readonly GameRecord[], who: number): number =>
  gs.reduce((t, g) => t + pointsOf(g.result, g.white === who), 0);

/** canonical unordered pair key for two entrant indices */
export const met = (x: number, y: number): string => (x < y ? `${x}-${y}` : `${y}-${x}`);

/** first non-zero comparator delta, for multi-key sorts */
export const cmp = (...ds: number[]): number => ds.find((d) => d !== 0) ?? 0;

/** the most pairings tried before a round gives up avoiding rematches */
const SEARCH_BUDGET = 100_000;

/**
 * Backtracking Dutch-style matcher shared by Swiss and multi-elim: pairs `ordered` without
 * rematches when possible, pairing upper half against lower half inside each equal group and
 * minimizing group gap otherwise, falling back to rematches when the budget runs out.
 */
export function matchDutch(
  ordered: readonly number[],
  metBefore: ReadonlySet<string>,
  sameGroup: (a: number, b: number) => boolean,
  compareGap: (p: number, a: number, b: number) => number,
): [number, number][] {
  let budget = SEARCH_BUDGET;
  const search = (left: readonly number[], rematch: boolean): [number, number][] | null => {
    const [p, ...rest] = left;
    if (p === undefined) return [];
    if (--budget < 0) return null;
    let groupLen = 1;
    while (groupLen < left.length && sameGroup(p, left[groupLen] ?? -1)) groupLen++;
    const half = Math.floor(groupLen / 2);
    const scored = rest.map((q, k) => {
      const idx = k + 1;
      return { q, place: idx < groupLen ? Math.abs(idx - half) : idx };
    });
    const candidates = scored
      .toSorted((x, y) => cmp(compareGap(p, x.q, y.q), x.place - y.place))
      .map((c) => c.q);
    for (const q of candidates) {
      if (!rematch && metBefore.has(met(p, q))) continue;
      const tail = search(
        rest.filter((x) => x !== q),
        rematch,
      );
      if (tail) return [[p, q], ...tail];
      if (budget < 0) return null;
    }
    return null;
  };
  let pairs = search(ordered, false);
  if (!pairs) {
    budget = SEARCH_BUDGET;
    pairs = search(ordered, true) ?? [];
  }
  return pairs;
}

/** Shared director wrapper for round-by-round formats (Swiss, multi-elim). */
export function roundDirector(
  maxRounds: number,
  pairRound: (prior: readonly PairRecord[], games: readonly GameRecord[]) => Pairing[],
): Director {
  return {
    next(pairs, games) {
      if (maxRounds <= 0) return 'done';
      const played = gamesByPair(games);
      const finished = (p: PairRecord) => p.b === BYE || (played.get(p.pair)?.length ?? 0) === 2;
      const round = pairs.reduce((r, p) => Math.max(r, p.round), 0);
      if (pairs.length > 0) {
        const current = pairs.filter((p) => p.round === round);
        const pairing = pairRound(
          pairs.filter((p) => p.round < round),
          games,
        );
        const issue = pairing[current.length];
        if (issue) return issue;
        if (!current.every(finished)) return 'wait';
      }
      if (pairs.length > 0 && round + 1 >= maxRounds) return 'done';
      return pairRound(pairs, games)[0] ?? 'done';
    },
  };
}
