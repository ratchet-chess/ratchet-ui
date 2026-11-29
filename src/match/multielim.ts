import { BYE, type Format, type Pairing } from './format.ts';
import { cmp, gamesByPair, matchDutch, met, roundDirector, type Director } from './pairing.ts';
import { pointsOf, type GameRecord, type PairRecord } from './summary.ts';

/**
 * Loss-bucket multi-elimination qualifier director, standings table, and games-remaining bound.
 * Active engines pair within equal loss buckets (avoiding rematches) and drop out once their match
 * losses reach `losses`. Tied round matches score 0.5 win and 0.5 loss.
 */

type MultiElimFormat = Extract<Format, { kind: 'multielim' }>;

/** One engine's standing in a loss-bucket multi-elimination qualifier. */
export interface MultiElimRow {
  entrant: number;
  /** match wins: 1 per won match, 0.5 per tied match, 1 per bye */
  matchWins: number;
  /** match losses: 1 per lost match, 0.5 per tied match */
  matchLosses: number;
  /** count of tied round matches */
  matchDraws: number;
  byes: number;
  gamePoints: number;
  games: number;
  /** 0-based round in which the engine reached the loss cap, or null while active / survived */
  eliminatedRound: number | null;
  status: 'active' | 'survived' | 'eliminated';
}

/** Snapshot of a multi-elim qualifier: ordered band rows, active count, and completion state. */
export interface MultiElimSummary {
  rows: MultiElimRow[];
  round: number;
  activeCount: number;
  done: boolean;
}

/**
 * Computes every engine's match record, loss-bucket elimination round, and band order from saved
 * records. A tied round match scores half a win and half a loss (no sudden-death tiebreak stalls).
 */
export function multiElimTable(
  entrants: number,
  pairsPerRound: number,
  maxLosses: number,
  maxRounds: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): MultiElimSummary {
  const played = gamesByPair(games);
  const per = Math.max(1, pairsPerRound);
  const rows: MultiElimRow[] = Array.from({ length: entrants }, (_, entrant) => ({
    entrant,
    matchWins: 0,
    matchLosses: 0,
    matchDraws: 0,
    byes: 0,
    gamePoints: 0,
    games: 0,
    eliminatedRound: null,
    status: 'active',
  }));

  const byRound = new Map<number, PairRecord[]>();
  let topRound = -1;
  for (const p of pairs) {
    topRound = Math.max(topRound, p.round);
    const list = byRound.get(p.round);
    if (list) list.push(p);
    else byRound.set(p.round, [p]);
  }

  let lastFinishedRound = -1;
  for (let r = 0; r <= topRound; r++) {
    const rPairs = byRound.get(r);
    if (!rPairs || rPairs.length === 0) continue;
    const activeBeforeRound = rows.filter((row) => row.eliminatedRound === null).length;
    let roundComplete = true;
    let roundByes = 0;
    const matches = new Map<string, { a: number; b: number; list: PairRecord[] }>();
    for (const p of rPairs) {
      if (p.b === BYE) {
        roundByes++;
        const row = rows[p.a];
        if (row) {
          row.byes++;
          row.matchWins += 1;
        }
        continue;
      }
      const key = met(p.a, p.b);
      const m = matches.get(key) ?? { a: Math.min(p.a, p.b), b: Math.max(p.a, p.b), list: [] };
      m.list.push(p);
      matches.set(key, m);
    }
    if (matches.size < Math.floor(activeBeforeRound / 2) || roundByes < activeBeforeRound % 2) {
      roundComplete = false;
    }
    for (const m of matches.values()) {
      let pa = 0;
      let pb = 0;
      let donePairs = 0;
      for (const p of m.list) {
        const gs = played.get(p.pair) ?? [];
        for (const g of gs) {
          const ra = rows[m.a];
          const rb = rows[m.b];
          const sa = pointsOf(g.result, g.white === m.a);
          pa += sa;
          pb += 1 - sa;
          if (ra) {
            ra.games++;
            ra.gamePoints += sa;
          }
          if (rb) {
            rb.games++;
            rb.gamePoints += 1 - sa;
          }
        }
        if (gs.length === 2) donePairs++;
      }
      if (donePairs < per) {
        roundComplete = false;
        continue;
      }
      const ra = rows[m.a];
      const rb = rows[m.b];
      if (!ra || !rb) continue;
      if (pa > pb) {
        ra.matchWins += 1;
        rb.matchLosses += 1;
      } else if (pb > pa) {
        rb.matchWins += 1;
        ra.matchLosses += 1;
      } else {
        ra.matchWins += 0.5;
        ra.matchLosses += 0.5;
        ra.matchDraws += 1;
        rb.matchWins += 0.5;
        rb.matchLosses += 0.5;
        rb.matchDraws += 1;
      }
    }
    if (roundComplete) {
      lastFinishedRound = r;
      for (const row of rows) {
        if (row.eliminatedRound === null && row.matchLosses >= maxLosses) row.eliminatedRound = r;
      }
    }
  }

  const activeCount = rows.filter((r) => r.eliminatedRound === null).length;
  const done = activeCount < 2 || lastFinishedRound + 1 >= maxRounds;
  for (const row of rows) {
    row.status = row.eliminatedRound !== null ? 'eliminated' : done ? 'survived' : 'active';
  }
  const ordered = rows.toSorted((x, y) =>
    cmp(
      y.matchWins - x.matchWins,
      x.matchLosses - y.matchLosses,
      y.gamePoints - x.gamePoints,
      x.entrant - y.entrant,
    ),
  );
  return {
    rows: ordered,
    round: Math.max(0, topRound),
    activeCount,
    done,
  };
}

/**
 * Pairs the next multi-elim round among active engines (`matchLosses < maxLosses`), prioritizing
 * same loss bucket, then equal wins, avoiding rematches where possible. Each pairing emits
 * `pairsPerRound` pairs so all pairs of the round can play concurrently.
 */
export function multiElimRound(
  entrants: number,
  pairsPerRound: number,
  maxLosses: number,
  prior: readonly PairRecord[],
  games: readonly GameRecord[],
): Pairing[] {
  const round = prior.reduce((r, p) => Math.max(r, p.round + 1), 0);
  const table = multiElimTable(entrants, pairsPerRound, maxLosses, round + 2, prior, games);
  const byEntrant = new Map(table.rows.map((r) => [r.entrant, r]));
  const metBefore = new Set<string>();
  for (const p of prior) if (p.b !== BYE) metBefore.add(met(p.a, p.b));

  const active = table.rows
    .filter((r) => r.eliminatedRound === null)
    .toSorted((x, y) =>
      cmp(
        x.matchLosses - y.matchLosses,
        y.matchWins - x.matchWins,
        y.gamePoints - x.gamePoints,
        x.entrant - y.entrant,
      ),
    )
    .map((r) => r.entrant);

  if (active.length < 2) return [];

  const out: Pairing[] = [];
  if (active.length % 2 === 1) {
    const bye =
      active.toReversed().find((i) => (byEntrant.get(i)?.byes ?? 0) === 0) ?? active.at(-1) ?? 0;
    active.splice(active.indexOf(bye), 1);
    out.push({ a: bye, b: BYE, round });
  }

  const lossOf = (i: number) => byEntrant.get(i)?.matchLosses ?? 0;
  const winOf = (i: number) => byEntrant.get(i)?.matchWins ?? 0;

  const matches = matchDutch(
    active,
    metBefore,
    (a, b) => lossOf(a) === lossOf(b) && winOf(a) === winOf(b),
    (p, a, b) =>
      cmp(
        Math.abs(lossOf(p) - lossOf(a)) - Math.abs(lossOf(p) - lossOf(b)),
        Math.abs(winOf(p) - winOf(a)) - Math.abs(winOf(p) - winOf(b)),
      ),
  );
  const per = Math.max(1, pairsPerRound);
  const expanded: Pairing[] = [];
  for (const [a, b] of matches) {
    for (let k = 0; k < per; k++) expanded.push({ a, b, round });
  }
  return [...expanded, ...out];
}

/** Upper bound on games remaining for a multi-elim qualifier, shrinking as engines exit. */
export function multiElimGamesLeft(
  entrants: number,
  pairsPerRound: number,
  maxLosses: number,
  maxRounds: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): number {
  const table = multiElimTable(entrants, pairsPerRound, maxLosses, maxRounds, pairs, games);
  if (table.done) return 0;
  const played = gamesByPair(games);
  const per = Math.max(1, pairsPerRound);
  if (pairs.length === 0) return maxRounds * Math.floor(entrants / 2) * per * 2;
  const curRound = pairs.reduce((r, p) => Math.max(r, p.round), 0);
  const current = pairs.filter((p) => p.round === curRound);
  const prior = pairs.filter((p) => p.round < curRound);
  const plannedCur = multiElimRound(entrants, per, maxLosses, prior, games);
  const curExpectedGames = plannedCur.filter((p) => p.b !== BYE).length * 2;
  const curDoneGames = current.reduce(
    (s, p) => s + (p.b === BYE ? 0 : (played.get(p.pair)?.length ?? 0)),
    0,
  );
  const curLeft = Math.max(0, curExpectedGames - curDoneGames);
  const futureRounds = Math.max(0, maxRounds - curRound - 1);
  return curLeft + futureRounds * Math.floor(table.activeCount / 2) * per * 2;
}

/** Builds the stateless director for a multi-elim qualifier. */
export function multiElim(format: MultiElimFormat, entrants: number): Director {
  const per = Math.max(1, format.pairs);
  return roundDirector(format.maxRounds, (prior, games) =>
    multiElimRound(entrants, per, format.losses, prior, games),
  );
}
