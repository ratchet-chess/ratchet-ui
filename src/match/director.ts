import { BYE, schedule, type Format, type Pairing } from './format.ts';
import { pointsOf, type GameRecord, type PairRecord } from './summary.ts';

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

/**
 * The director of a format, for a field of `entrants` engines. `paired` is the config's; Swiss,
 * knockout, placement and multi-elim always play pairs whatever it says.
 */
export function directorOf(format: Format, entrants: number, paired = true): Director {
  if (format.kind === 'swiss') return swiss(format.rounds, entrants);
  if (format.kind === 'knockout') return knockout(format.pairs, entrants);
  if (format.kind === 'placement') return placement(format, entrants);
  if (format.kind === 'multielim') return multiElim(format, entrants);
  const pairings = schedule(format, entrants, paired);
  return { next: (pairs) => pairings[pairs.length] ?? 'done' };
}

/** each pair's finished games, by pair number */
function gamesByPair(games: readonly GameRecord[]): Map<number, GameRecord[]> {
  const out = new Map<number, GameRecord[]>();
  for (const g of games) {
    const list = out.get(g.pair);
    if (list) list.push(g);
    else out.set(g.pair, [g]);
  }
  return out;
}

const scoreOf = (gs: readonly GameRecord[], who: number) =>
  gs.reduce((t, g) => t + pointsOf(g.result, g.white === who), 0);

const met = (x: number, y: number) => (x < y ? `${x}-${y}` : `${y}-${x}`);
/** first non-zero comparator delta, for multi-key sorts */
const cmp = (...ds: number[]) => ds.find((d) => d !== 0) ?? 0;

// ── Swiss ──────────────────────────────────────────────────────────────────

/** the most pairings tried before a Swiss round gives up avoiding rematches */
const SEARCH_BUDGET = 100_000;

/**
 * The pairs of the next Swiss round, from the rounds before it: engines ranked by points, then by
 * seed. An odd field's lowest ranked engine without a bye sits out. Each engine then meets the
 * nearest in points it has not met; among equal points the upper half meets the lower half, as the
 * Dutch system pairs. When no such pairing exists, rematches are allowed.
 */
export function swissRound(
  entrants: number,
  prior: readonly PairRecord[],
  games: readonly GameRecord[],
): Pairing[] {
  const played = gamesByPair(games);
  const points = Array.from({ length: entrants }, () => 0);
  const metBefore = new Set<string>();
  const byes = new Set<number>();
  const round = prior.reduce((r, p) => Math.max(r, p.round + 1), 0);
  for (const p of prior) {
    if (p.b === BYE) {
      byes.add(p.a);
      points[p.a] = (points[p.a] ?? 0) + 1;
      continue;
    }
    metBefore.add(met(p.a, p.b));
    const gs = played.get(p.pair) ?? [];
    points[p.a] = (points[p.a] ?? 0) + scoreOf(gs, p.a);
    points[p.b] = (points[p.b] ?? 0) + scoreOf(gs, p.b);
  }
  const pts = (i: number) => points[i] ?? 0;
  const ranked = Array.from({ length: entrants }, (_, i) => i).toSorted((x, y) =>
    pts(x) === pts(y) ? x - y : pts(y) - pts(x),
  );
  const out: Pairing[] = [];
  if (ranked.length % 2 === 1) {
    const bye = ranked.toReversed().find((i) => !byes.has(i)) ?? ranked.at(-1) ?? 0;
    ranked.splice(ranked.indexOf(bye), 1);
    out.push({ a: bye, b: BYE, round });
  }

  let budget = SEARCH_BUDGET;
  const pair = (left: number[], rematch: boolean): [number, number][] | null => {
    const [p, ...rest] = left;
    if (p === undefined) return [];
    if (--budget < 0) return null;
    // `left` stays sorted by descending points, so equal-point engines form a contiguous prefix
    const pPts = pts(p);
    let groupLen = 1;
    while (groupLen < left.length && pts(left[groupLen] ?? -1) === pPts) groupLen++;
    const half = Math.floor(groupLen / 2);
    const scored = rest.map((q, k) => {
      const idx = k + 1;
      const g = Math.abs(pPts - pts(q));
      const place = idx < groupLen ? Math.abs(idx - half) : idx;
      return { q, g, place };
    });
    const candidates = scored
      .toSorted((x, y) => (x.g === y.g ? x.place - y.place : x.g - y.g))
      .map((c) => c.q);
    for (const q of candidates) {
      if (!rematch && metBefore.has(met(p, q))) continue;
      const tail = pair(
        rest.filter((x) => x !== q),
        rematch,
      );
      if (tail) return [[p, q], ...tail];
      if (budget < 0) return null;
    }
    return null;
  };
  let pairs = pair(ranked, false);
  if (!pairs) {
    budget = SEARCH_BUDGET;
    pairs = pair(ranked, true) ?? [];
  }
  return [...pairs.map(([a, b]) => ({ a, b, round })), ...out];
}

function swiss(rounds: number, entrants: number): Director {
  return {
    next(pairs, games) {
      const played = gamesByPair(games);
      const finished = (p: PairRecord) => p.b === BYE || (played.get(p.pair)?.length ?? 0) === 2;
      const round = pairs.reduce((r, p) => Math.max(r, p.round), 0);
      if (pairs.length > 0) {
        const current = pairs.filter((p) => p.round === round);
        const pairing = swissRound(
          entrants,
          pairs.filter((p) => p.round < round),
          games,
        );
        const issue = pairing[current.length];
        if (issue) return issue;
        if (!current.every(finished)) return 'wait';
      }
      if (pairs.length > 0 && round + 1 >= rounds) return 'done';
      return swissRound(entrants, pairs, games)[0] ?? 'done';
    },
  };
}

// ── knockout ───────────────────────────────────────────────────────────────

/** the pairs a tied knockout match plays at most; after them the higher seed goes through */
export const TIEBREAK_PAIRS = 10;

/** One match of a knockout bracket. */
export interface KnockoutMatch {
  round: number;
  /** the higher seed, or null while the match before it is undecided */
  a: number | null;
  /** null for a bye in the first round, or while the match before it is undecided */
  b: number | null;
  /** issued pairs of this match */
  pairs: PairRecord[];
  /** points of `a` and of `b` over the finished pairs */
  points: [number, number];
  /** pairs with both games finished */
  done: number;
  /** null while the match is undecided */
  winner: number | null;
  /** how it was decided: on points, on seed after the tiebreak pairs, or by a bye */
  by: 'points' | 'seed' | 'bye' | null;
}

/** seeds in bracket order, so seed 1 meets seed 2 only in the final: 1 8 4 5 2 7 3 6 for 8 */
export function bracketOrder(size: number): number[] {
  let order = [0];
  while (order.length < size) {
    const m = order.length * 2;
    order = order.flatMap((s) => [s, m - 1 - s]);
  }
  return order;
}

/** a knockout's bracket as its records stand: each round's matches, with their pairs and points */
export function bracket(
  entrants: number,
  pairsPerMatch: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): KnockoutMatch[][] {
  const played = gamesByPair(games);
  let size = 2;
  while (size < entrants) size *= 2;
  const order = bracketOrder(size).map((s) => (s < entrants ? s : null));
  const limit = Math.max(pairsPerMatch, TIEBREAK_PAIRS);
  const rounds: KnockoutMatch[][] = [];
  let slots: (number | null)[] = order;
  for (let round = 0; slots.length >= 2; round++) {
    const matches: KnockoutMatch[] = [];
    for (let k = 0; k + 1 < slots.length; k += 2) {
      const x = slots[k] ?? null;
      const y = slots[k + 1] ?? null;
      const [a, b] = x !== null && y !== null && y < x ? [y, x] : [x, y];
      const match: KnockoutMatch = {
        round,
        a,
        b,
        pairs: [],
        points: [0, 0],
        done: 0,
        winner: null,
        by: null,
      };
      matches.push(match);
      if (a === null || b === null) {
        // a bye exists only in the first round; later a missing side is a match still to decide
        const only = a ?? b;
        if (round === 0 && only !== null) [match.winner, match.by] = [only, 'bye'];
        continue;
      }
      match.pairs = pairs.filter((p) => p.round === round && met(p.a, p.b) === met(a, b));
      for (const p of match.pairs) {
        const gs = played.get(p.pair) ?? [];
        if (gs.length < 2) continue;
        match.done++;
        match.points[0] += scoreOf(gs, a);
        match.points[1] += scoreOf(gs, b);
      }
      if (match.done < match.pairs.length || match.done < pairsPerMatch) continue;
      const [pa, pb] = match.points;
      if (pa !== pb) [match.winner, match.by] = [pa > pb ? a : b, 'points'];
      else if (match.done >= limit) [match.winner, match.by] = [a, 'seed'];
    }
    rounds.push(matches);
    slots = matches.map((t) => t.winner);
    if (matches.length === 1) break;
  }
  return rounds;
}

/**
 * the fewest games a knockout still plays as its records stand: the pairs each undecided match
 * still needs, one more for a match tied after its pairs, less the games of pairs in play
 */
export function knockoutGamesLeft(
  entrants: number,
  pairsPerMatch: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): number {
  const played = gamesByPair(games);
  let left = 0;
  for (const t of bracket(entrants, pairsPerMatch, pairs, games).flat()) {
    if (t.winner !== null) continue;
    const target = t.done >= pairsPerMatch ? t.done + 1 : pairsPerMatch;
    const inPlay = t.pairs.reduce((n, p) => {
      const k = played.get(p.pair)?.length ?? 0;
      return n + (k < 2 ? k : 0);
    }, 0);
    left += Math.max(0, 2 * (target - t.done) - inPlay);
  }
  return left;
}

function knockout(pairsPerMatch: number, entrants: number): Director {
  return {
    next(pairs, games) {
      const rounds = bracket(entrants, pairsPerMatch, pairs, games);
      for (const matches of rounds) {
        for (const t of matches) {
          if (t.a === null || t.b === null || t.winner !== null) continue;
          const playing = t.done < t.pairs.length;
          // the first `pairsPerMatch` pairs may play at once; a tiebreak pair waits for the last
          if (t.pairs.length < pairsPerMatch || !playing) return { a: t.a, b: t.b, round: t.round };
        }
      }
      return rounds.at(-1)?.[0]?.winner == null ? 'wait' : 'done';
    },
  };
}

// ── placement ──────────────────────────────────────────────────────────────

const PLACEMENT_K = Math.LN10 / 400;
/** Phase-1 score thresholds: >= 75% steps up the ladder, <= 25% steps down, in between settles */
const PLACEMENT_HIGH = 0.75;
const PLACEMENT_LOW = 0.25;

type PlacementFormat = Extract<Format, { kind: 'placement' }>;

/** One rung probe or settling opponent in a candidate's placement record. */
export interface PlacementRung {
  rung: number;
  rungElo: number;
  pairs: number;
  done: number;
  points: number;
}

/** One candidate's live or finished state inside a placement tournament. */
export interface PlacementCandidate {
  entrant: number;
  phase: 'probing' | 'settling' | 'done';
  probes: PlacementRung[];
  settling: PlacementRung[];
  /** current logistic MLE across all finished games against the ladder; null before any game */
  estimate: number | null;
  /** set when the candidate won (`floor`) or lost (`ceiling`) every finished game */
  bound: 'floor' | 'ceiling' | null;
  games: number;
  points: number;
}

interface LadderEntry {
  entrant: number;
  elo: number;
  family: string;
}

function logisticRating(opponents: readonly number[], target: number, start: number): number {
  let r = start;
  for (let iter = 0; iter < 100; iter++) {
    let f = -target;
    let slope = 0;
    for (const o of opponents) {
      const e = 1 / (1 + 10 ** (-(r - o) / 400));
      f += e;
      slope += PLACEMENT_K * e * (1 - e);
    }
    if (!(slope > 0)) break;
    const step = Math.max(-400, Math.min(400, -f / slope));
    r += step;
    if (Math.abs(step) < 1e-9) break;
  }
  return r;
}

function fitCandidate(opps: readonly { elo: number; score: number }[]): {
  elo: number | null;
  bound: 'floor' | 'ceiling' | null;
} {
  if (opps.length === 0) return { elo: null, bound: null };
  const elos = opps.map((o) => o.elo);
  const mean = elos.reduce((s, x) => s + x, 0) / elos.length;
  const pts = opps.reduce((s, o) => s + o.score, 0);
  if (pts === opps.length) {
    return {
      elo: logisticRating(elos, Math.max(0.5, opps.length - 0.5), mean + 400),
      bound: 'floor',
    };
  }
  if (pts === 0) {
    return { elo: logisticRating(elos, 0.5, mean - 400), bound: 'ceiling' };
  }
  return { elo: logisticRating(elos, pts, mean), bound: null };
}

function pickSettling(
  eligible: readonly LadderEntry[],
  estimate: number,
  count: number,
): LadderEntry[] {
  const k = Math.min(eligible.length, Math.max(0, count));
  if (k === 0) return [];
  const below = eligible.filter((r) => r.elo <= estimate).toReversed();
  const above = eligible.filter((r) => r.elo > estimate);
  const wantBelow = Math.ceil(k / 2);
  const wantAbove = Math.floor(k / 2);
  const picked: LadderEntry[] = [...below.slice(0, wantBelow), ...above.slice(0, wantAbove)];
  if (picked.length < k) {
    const rest = [...below.slice(wantBelow), ...above.slice(wantAbove)].toSorted((a, b) =>
      cmp(Math.abs(a.elo - estimate) - Math.abs(b.elo - estimate), a.entrant - b.entrant),
    );
    picked.push(...rest.slice(0, k - picked.length));
  }
  return picked.toSorted((a, b) => cmp(a.elo - b.elo, a.entrant - b.entrant));
}

interface EvaluatedCandidate {
  status: PlacementCandidate;
  nextPair: Pairing | null;
  gamesLeft: number;
}

function evaluatePlacement(
  format: PlacementFormat,
  entrants: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): EvaluatedCandidate[] {
  const played = gamesByPair(games);
  const candCount = Math.min(Math.max(0, format.candidates), entrants);
  const probePairs = Math.max(1, format.probePairs);
  const settleTarget = Math.max(1, format.settlePairs);
  const ladder: LadderEntry[] = [];
  for (let i = candCount; i < entrants; i++) {
    const k = i - candCount;
    ladder.push({
      entrant: i,
      elo: format.rungElos[k] ?? 0,
      family: format.families?.[i] ?? '',
    });
  }
  ladder.sort((a, b) => cmp(a.elo - b.elo, a.entrant - b.entrant));

  // index pairs by candidate-opponent key, preserving pair order
  const byEdge = new Map<string, PairRecord[]>();
  for (const p of pairs) {
    if (p.b === BYE) continue;
    const k = met(p.a, p.b);
    const list = byEdge.get(k);
    if (list) list.push(p);
    else byEdge.set(k, [p]);
  }
  const rungEloByEntrant = new Map(ladder.map((r) => [r.entrant, r.elo]));

  const out: EvaluatedCandidate[] = [];
  for (let c = 0; c < candCount; c++) {
    const fam = format.families?.[c] ?? '';
    const nonFamily = fam ? ladder.filter((r) => r.family !== fam) : ladder;
    // fall back to full ladder if every ladder engine belongs to the candidate's own family
    const eligible = nonFamily.length > 0 ? nonFamily : ladder;

    // collect all finished games of candidate `c` against the ladder for live Elo readout
    const allResults: { elo: number; score: number }[] = [];
    let totalPoints = 0;
    for (const g of games) {
      if (g.white !== c && g.black !== c) continue;
      const opp = g.white === c ? g.black : g.white;
      const oppElo = rungEloByEntrant.get(opp);
      if (oppElo === undefined) continue;
      const s = pointsOf(g.result, g.white === c);
      totalPoints += s;
      allResults.push({ elo: oppElo, score: s });
    }
    const liveFit = fitCandidate(allResults);

    if (eligible.length === 0) {
      out.push({
        status: {
          entrant: c,
          phase: 'done',
          probes: [],
          settling: [],
          estimate: liveFit.elo,
          bound: liveFit.bound,
          games: allResults.length,
          points: totalPoints,
        },
        nextPair: null,
        gamesLeft: 0,
      });
      continue;
    }

    // Phase 1: deterministic replay of binary rung search using only the first `probePairs` per rung
    let lo = 0;
    let hi = eligible.length - 1;
    let step = 0;
    const probes: PlacementRung[] = [];
    const phase1Results: { elo: number; score: number }[] = [];
    const hint = format.hints[c] ?? null;
    let nextPair: Pairing | null = null;
    let phase1Done = false;
    let currentProbeLeft = 0;

    while (lo <= hi) {
      let mid = Math.floor((lo + hi) / 2);
      if (step === 0 && hint !== null && Number.isFinite(hint)) {
        let bestIdx = lo;
        let bestDist = Infinity;
        for (let j = lo; j <= hi; j++) {
          const d = Math.abs((eligible[j]?.elo ?? 0) - hint);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        mid = bestIdx;
      }
      const rung = eligible[mid];
      if (!rung) break;
      const edgePairs = (byEdge.get(met(c, rung.entrant)) ?? []).slice(0, probePairs);
      let done = 0;
      let pts = 0;
      let finishedGames = 0;
      for (const p of edgePairs) {
        const gs = played.get(p.pair) ?? [];
        finishedGames += gs.length;
        if (gs.length === 2) {
          done++;
          pts += scoreOf(gs, c);
        }
      }
      probes.push({
        rung: rung.entrant,
        rungElo: rung.elo,
        pairs: edgePairs.length,
        done,
        points: pts,
      });
      if (edgePairs.length < probePairs) {
        nextPair = { a: c, b: rung.entrant, round: step };
        currentProbeLeft = Math.max(0, 2 * probePairs - finishedGames);
        break;
      }
      if (done < probePairs) {
        currentProbeLeft = Math.max(0, 2 * probePairs - finishedGames);
        break;
      }
      for (const p of edgePairs) {
        for (const g of played.get(p.pair) ?? []) {
          phase1Results.push({ elo: rung.elo, score: pointsOf(g.result, g.white === c) });
        }
      }
      const s = pts / (2 * probePairs);
      step++;
      if (s >= PLACEMENT_HIGH) lo = mid + 1;
      else if (s <= PLACEMENT_LOW) hi = mid - 1;
      else {
        phase1Done = true;
        break;
      }
      if (lo > hi) phase1Done = true;
    }

    if (!phase1Done) {
      const remSpan = Math.max(0, hi - lo + 1);
      const maxMoreProbes = remSpan > 1 ? Math.ceil(Math.log2(remSpan)) : 0;
      const settleCount = Math.min(eligible.length, format.settleOpponents);
      const settleEstGames = settleCount * settleTarget * 2;
      const gamesLeft = currentProbeLeft + maxMoreProbes * probePairs * 2 + settleEstGames;
      out.push({
        status: {
          entrant: c,
          phase: 'probing',
          probes,
          settling: [],
          estimate: liveFit.elo,
          bound: liveFit.bound,
          games: allResults.length,
          points: totalPoints,
        },
        nextPair,
        gamesLeft,
      });
      continue;
    }

    // Phase 2: frozen settling opponent list from Phase-1 probe results alone
    const p1Fit = fitCandidate(phase1Results);
    const est = p1Fit.elo ?? eligible[Math.floor(eligible.length / 2)]?.elo ?? 0;
    const chosen = pickSettling(eligible, est, format.settleOpponents);
    const settling: PlacementRung[] = [];
    let settleLeft = 0;
    let allSettled = true;
    for (const sr of chosen) {
      const edgePairs = byEdge.get(met(c, sr.entrant)) ?? [];
      let done = 0;
      let pts = 0;
      let finishedGames = 0;
      for (const p of edgePairs) {
        const gs = played.get(p.pair) ?? [];
        finishedGames += gs.length;
        if (gs.length === 2) {
          done++;
          pts += scoreOf(gs, c);
        }
      }
      settling.push({
        rung: sr.entrant,
        rungElo: sr.elo,
        pairs: edgePairs.length,
        done,
        points: pts,
      });
      settleLeft += Math.max(0, 2 * settleTarget - finishedGames);
      if (edgePairs.length < settleTarget && !nextPair) {
        nextPair = { a: c, b: sr.entrant, round: step };
      }
      if (done < settleTarget) allSettled = false;
    }

    out.push({
      status: {
        entrant: c,
        phase: allSettled ? 'done' : 'settling',
        probes,
        settling,
        estimate: liveFit.elo,
        bound: liveFit.bound,
        games: allResults.length,
        points: totalPoints,
      },
      nextPair,
      gamesLeft: allSettled ? 0 : settleLeft,
    });
  }
  return out;
}

/** Per-candidate state of a placement tournament: probes, settling opponents, and live Elo estimate. */
export function placementStatus(
  format: PlacementFormat,
  entrants: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): PlacementCandidate[] {
  return evaluatePlacement(format, entrants, pairs, games).map((e) => e.status);
}

/** Upper bound on games remaining for a placement tournament, tightening once candidates enter Phase 2. */
export function placementGamesLeft(
  format: PlacementFormat,
  entrants: number,
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
): number {
  return evaluatePlacement(format, entrants, pairs, games).reduce((s, e) => s + e.gamesLeft, 0);
}

function placement(format: PlacementFormat, entrants: number): Director {
  return {
    next(pairs, games) {
      const evals = evaluatePlacement(format, entrants, pairs, games);
      for (const e of evals) if (e.nextPair) return e.nextPair;
      return evals.every((e) => e.status.phase === 'done') ? 'done' : 'wait';
    },
  };
}

// ── multi-elim ─────────────────────────────────────────────────────────────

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
    let roundComplete = true;
    const matches = new Map<string, { a: number; b: number; list: PairRecord[] }>();
    for (const p of rPairs) {
      if (p.b === BYE) {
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
      if (donePairs < pairsPerRound) {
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

  let budget = SEARCH_BUDGET;
  const pair = (left: number[], rematch: boolean): [number, number][] | null => {
    const [p, ...rest] = left;
    if (p === undefined) return [];
    if (--budget < 0) return null;
    const pLoss = lossOf(p);
    const pWin = winOf(p);
    let groupLen = 1;
    while (
      groupLen < left.length &&
      lossOf(left[groupLen] ?? -1) === pLoss &&
      winOf(left[groupLen] ?? -1) === pWin
    ) {
      groupLen++;
    }
    const half = Math.floor(groupLen / 2);
    const scored = rest.map((q, k) => {
      const idx = k + 1;
      const lossGap = Math.abs(pLoss - lossOf(q));
      const winGap = Math.abs(pWin - winOf(q));
      const place = idx < groupLen ? Math.abs(idx - half) : idx;
      return { q, lossGap, winGap, place };
    });
    const candidates = scored
      .toSorted((x, y) => cmp(x.lossGap - y.lossGap, x.winGap - y.winGap, x.place - y.place))
      .map((c) => c.q);
    for (const q of candidates) {
      if (!rematch && metBefore.has(met(p, q))) continue;
      const tail = pair(
        rest.filter((x) => x !== q),
        rematch,
      );
      if (tail) return [[p, q], ...tail];
      if (budget < 0) return null;
    }
    return null;
  };

  let matches = pair(active, false);
  if (!matches) {
    budget = SEARCH_BUDGET;
    matches = pair(active, true) ?? [];
  }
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

function multiElim(format: MultiElimFormat, entrants: number): Director {
  const per = Math.max(1, format.pairs);
  return {
    next(pairs, games) {
      const played = gamesByPair(games);
      const finished = (p: PairRecord) => p.b === BYE || (played.get(p.pair)?.length ?? 0) === 2;
      const round = pairs.reduce((r, p) => Math.max(r, p.round), 0);
      if (pairs.length > 0) {
        const current = pairs.filter((p) => p.round === round);
        const pairing = multiElimRound(
          entrants,
          per,
          format.losses,
          pairs.filter((p) => p.round < round),
          games,
        );
        const issue = pairing[current.length];
        if (issue) return issue;
        if (!current.every(finished)) return 'wait';
      }
      if (pairs.length > 0 && round + 1 >= format.maxRounds) return 'done';
      return multiElimRound(entrants, per, format.losses, pairs, games)[0] ?? 'done';
    },
  };
}
