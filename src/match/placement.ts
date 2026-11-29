import { BYE, type Format, type Pairing } from './format.ts';
import { cmp, gamesByPair, met, scoreOf, type Director } from './pairing.ts';
import { pointsOf, type GameRecord, type PairRecord } from './summary.ts';

/**
 * Placement tournament director and 1D logistic MLE rating estimator: Phase 1 bisects a rated
 * ladder by binary search (honoring optional hints and same-family exclusions); Phase 2 freezes the
 * nearest settling opponents and plays out settling pairs without replaying Phase-1 probe pairs.
 */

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

// ── 1D logistic MLE solver ──────────────────────────────────────────────────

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
  // Keep a strictly interior target even for a single game (0.75 / 0.25) so floor > oppElo > ceiling
  const margin = Math.min(0.5, opps.length * 0.25);
  if (pts === opps.length) {
    return {
      elo: logisticRating(elos, opps.length - margin, mean + 400),
      bound: 'floor',
    };
  }
  if (pts === 0) {
    return { elo: logisticRating(elos, margin, mean - 400), bound: 'ceiling' };
  }
  return { elo: logisticRating(elos, pts, mean), bound: null };
}

// ── placement replay & director ─────────────────────────────────────────────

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

function tallyRung(
  candidate: number,
  rung: LadderEntry,
  edgePairs: readonly PairRecord[],
  played: ReadonlyMap<number, GameRecord[]>,
): { entry: PlacementRung; finishedGames: number } {
  let done = 0;
  let points = 0;
  let finishedGames = 0;
  for (const p of edgePairs) {
    const gs = played.get(p.pair) ?? [];
    finishedGames += gs.length;
    if (gs.length === 2) {
      done++;
      points += scoreOf(gs, candidate);
    }
  }
  return {
    entry: {
      rung: rung.entrant,
      rungElo: rung.elo,
      pairs: edgePairs.length,
      done,
      points,
    },
    finishedGames,
  };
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
      const { entry, finishedGames } = tallyRung(c, rung, edgePairs, played);
      probes.push(entry);
      if (edgePairs.length < probePairs) {
        nextPair = { a: c, b: rung.entrant, round: step };
        currentProbeLeft = Math.max(0, 2 * probePairs - finishedGames);
        break;
      }
      if (entry.done < probePairs) {
        currentProbeLeft = Math.max(0, 2 * probePairs - finishedGames);
        break;
      }
      for (const p of edgePairs) {
        for (const g of played.get(p.pair) ?? []) {
          phase1Results.push({ elo: rung.elo, score: pointsOf(g.result, g.white === c) });
        }
      }
      const s = entry.points / (2 * probePairs);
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
      const { entry, finishedGames } = tallyRung(c, sr, edgePairs, played);
      settling.push(entry);
      settleLeft += Math.max(0, 2 * settleTarget - finishedGames);
      if (edgePairs.length < settleTarget && !nextPair) {
        nextPair = { a: c, b: sr.entrant, round: step };
      }
      if (entry.done < settleTarget) allSettled = false;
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

/** Builds the stateless director for a placement tournament. */
export function placement(format: PlacementFormat, entrants: number): Director {
  return {
    next(pairs, games) {
      const evals = evaluatePlacement(format, entrants, pairs, games);
      for (const e of evals) if (e.nextPair) return e.nextPair;
      return evals.every((e) => e.status.phase === 'done') ? 'done' : 'wait';
    },
  };
}
