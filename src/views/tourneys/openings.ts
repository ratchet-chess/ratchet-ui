/** A tournament's results by opening, from its pairs and their games. */
import type { GameRecord, PairRecord } from '../../match/summary.ts';

/** one opening's games */
export interface OpeningRow {
  /** the opening as a reader sees it; empty for the start position */
  opening: string;
  games: number;
  /** White's score over the opening's games, 0 to 1 */
  whiteScore: number;
  draws: number;
  /** the opening's pairs that played both games */
  pairs: number;
  /** of those, the pairs where one engine won both games */
  oneSided: number;
}

const WHITE_POINTS = { '1-0': 1, '1/2-1/2': 0.5, '0-1': 0 } as const;

/**
 * each opening with a finished game: its games, White's score and draws, and how many of its pairs
 * one engine won both games of; the most played first, then the most one-sided, then by White's
 * score
 */
export function byOpening(
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): OpeningRow[] {
  const openingOf = new Map(pairs.map((p) => [p.pair, p.opening]));
  const rows = new Map<string, OpeningRow>();
  const byPair = new Map<number, GameRecord[]>();
  for (const g of games) {
    const opening = openingOf.get(g.pair);
    if (opening === undefined) continue;
    const r = rows.get(opening) ?? {
      opening,
      games: 0,
      whiteScore: 0,
      draws: 0,
      pairs: 0,
      oneSided: 0,
    };
    r.games += 1;
    r.whiteScore += WHITE_POINTS[g.result];
    if (g.result === '1/2-1/2') r.draws += 1;
    rows.set(opening, r);
    byPair.set(g.pair, [...(byPair.get(g.pair) ?? []), g]);
  }
  for (const [pair, played] of byPair) {
    if (played.length !== 2) continue;
    const r = rows.get(openingOf.get(pair) ?? '');
    if (!r) continue;
    r.pairs += 1;
    // one engine won both: each game won by the same entrant
    const winners = played.map((g) =>
      g.result === '1-0' ? g.white : g.result === '0-1' ? g.black : null,
    );
    if (winners[0] !== null && winners[0] === winners[1]) r.oneSided += 1;
  }
  return [...rows.values()]
    .map((r) => ({ ...r, whiteScore: r.whiteScore / r.games }))
    .toSorted((a, b) =>
      b.games !== a.games
        ? b.games - a.games
        : b.oneSided !== a.oneSided
          ? b.oneSided - a.oneSided
          : b.whiteScore - a.whiteScore,
    );
}

/** the whole book's games, White's score and draws over them, and its one-sided pairs */
export function bookOf(rows: readonly OpeningRow[]): Omit<OpeningRow, 'opening'> {
  const games = rows.reduce((t, r) => t + r.games, 0);
  return {
    games,
    whiteScore: games > 0 ? rows.reduce((t, r) => t + r.whiteScore * r.games, 0) / games : 0,
    draws: rows.reduce((t, r) => t + r.draws, 0),
    pairs: rows.reduce((t, r) => t + r.pairs, 0),
    oneSided: rows.reduce((t, r) => t + r.oneSided, 0),
  };
}
