/**
 * How long a tournament takes by its time control, before its pace is known: a game's length,
 * played in the steps its format allows at the tournament's concurrency. A game's length is this
 * browser's mean under the control once it has enough games, else fastchess-gui's.
 */
import { resolveControl, type TimeControl } from '../../chess/clock.ts';
import {
  gamesPerPair,
  plannedGames,
  type Format,
  type TournamentConfig,
} from '../../match/format.ts';
import { problemOf } from '../../match/referee.ts';
import { sprtGames } from '../../match/stats.ts';
import type { GameRecord } from '../../match/summary.ts';
import { spanText } from '../../ui/format.ts';
import { formatBound } from './show.ts';

/** the moves a side makes in fastchess-gui's game, each adding its increment */
const MOVES_A_SIDE = 60;

/**
 * a game's length under a control, as fastchess-gui's `plannedSeconds` takes it: each side spends
 * its base and 60 increments, or 60 moves at a fixed time; a `40/15`-style period is spent over
 * its moves, for the same 60 moves. null under nodes or depth a move, which have no clock.
 */
export function gameMs(tc: TimeControl): number | null {
  if (tc.kind === 'clock') return 2 * (tc.baseMs + MOVES_A_SIDE * tc.incMs);
  if (tc.kind === 'moves') return (2 * tc.periodMs * MOVES_A_SIDE) / tc.moves;
  if (tc.kind === 'movetime') return 2 * MOVES_A_SIDE * tc.ms;
  return null;
}

/** the games of one control this browser needs before their mean replaces fastchess-gui's length */
export const PAST_GAMES = 20;

/** this browser's mean game time by control label, for each control with `PAST_GAMES` games */
export type GameLengths = ReadonlyMap<string, number>;

/**
 * the mean wall time of the finished games under each control, by its resolved label. A game that
 * ended for an illegal move, no move or a failed engine is left out, since it says nothing about
 * the control's length; a game lost on time ran its course and counts.
 */
export function lengthsOf(
  runs: Iterable<{ control: string; games: readonly GameRecord[] }>,
): GameLengths {
  const sums = new Map<string, { ms: number; n: number }>();
  for (const r of runs) {
    const label = resolveControl(r.control)?.label;
    if (!label) continue;
    for (const g of r.games) {
      if (g.ms === undefined || !(g.ms > 0)) continue;
      const p = problemOf(g.reason);
      if (p !== null && p !== 'time') continue;
      const s = sums.get(label) ?? { ms: 0, n: 0 };
      s.ms += g.ms;
      s.n += 1;
      sums.set(label, s);
    }
  }
  const out = new Map<string, number>();
  for (const [label, s] of sums) if (s.n >= PAST_GAMES) out.set(label, s.ms / s.n);
  return out;
}

/** a game's length under a control: this browser's mean when it has one, else fastchess-gui's */
function lengthOf(tc: TimeControl, lengths: GameLengths): { ms: number; byPast: boolean } | null {
  const past = lengths.get(tc.label);
  if (past !== undefined) return { ms: past, byPast: true };
  const ms = gameMs(tc);
  return ms === null ? null : { ms, byPast: false };
}

/** `n` steps of `games` each; none when `n` is not a whole count, as in a config typed in part */
const repeat = (n: number, games: number): number[] =>
  Number.isInteger(n) && n > 0 ? Array<number>(n).fill(games) : [];

/**
 * the games of each step that must end before the next step pairs: a Swiss or multi-elim round, a
 * knockout round, a placement probe; one step for a format that pairs its whole schedule ahead.
 * The steps hold `plannedGames` in all.
 */
export function stepsOf(f: Format, entrants: number, paired: boolean): number[] {
  const n = entrants;
  if (f.kind === 'swiss') return repeat(f.rounds, Math.floor(n / 2) * 2);
  if (f.kind === 'multielim') return repeat(f.maxRounds, Math.floor(n / 2) * f.pairs * 2);
  if (f.kind === 'knockout') {
    if (n < 2) return [];
    // a bracket of the next power of two: its first round's byes play no game
    const size = 2 ** Math.ceil(Math.log2(n));
    const steps = [(n - size / 2) * f.pairs * 2];
    for (let m = size / 4; m >= 1; m /= 2) steps.push(m * f.pairs * 2);
    return steps;
  }
  if (f.kind === 'placement') {
    const ladder = Math.max(0, n - f.candidates);
    if (f.candidates < 1 || ladder < 1) return [];
    const settle = Math.min(ladder, f.settleOpponents);
    const probes = Math.min(Math.max(0, ladder - settle), Math.ceil(Math.log2(ladder + 1)));
    return [
      ...repeat(probes, f.candidates * f.probePairs * 2),
      f.candidates * settle * Math.max(f.probePairs, f.settlePairs) * 2,
    ];
  }
  return [plannedGames(f, n, paired)];
}

/**
 * a tournament's length by its game length; null under nodes or depth a move with too few past
 * games, or with no game
 */
export interface Estimate {
  /** the planned games' time: the most for an SPRT, placement or multi-elim, the least for a knockout */
  ms: number;
  /** an SPRT's time at the games it takes about with the true nElo on a bound; null for another format */
  likelyMs: number | null;
  /** true when the game length is this browser's mean under the control, not fastchess-gui's */
  byPast: boolean;
}

type Setup = Pick<TournamentConfig, 'format' | 'entrants' | 'paired' | 'concurrency' | 'control'>;

/** the games an SPRT takes about with the true nElo on a bound, up to its cap; null for another format */
function likelyGames(c: Setup): number | null {
  const f = c.format;
  if (f.kind !== 'match' || !f.sprt) return null;
  const cap = f.pairs * gamesPerPair(f, c.paired);
  return Math.min(cap, sprtGames(f.sprt.elo0, f.sprt.elo1, f.sprt.alpha, f.sprt.beta));
}

/** a step of `games` takes ⌈games ÷ concurrent⌉ game lengths */
const timeOf = (steps: readonly number[], concurrency: number, game: number): number =>
  steps.reduce((t, s) => t + Math.ceil(s / Math.max(1, concurrency)) * game, 0);

/** the time a setup takes by its game length, at its concurrency */
export function plannedMs(c: Setup, lengths: GameLengths): Estimate | null {
  const tc = resolveControl(c.control);
  const length = tc ? lengthOf(tc, lengths) : null;
  const steps = stepsOf(c.format, c.entrants.length, c.paired);
  if (
    length === null ||
    !(Number.isInteger(c.concurrency) && c.concurrency >= 1) ||
    !steps.some((s) => s > 0)
  )
    return null;
  const likely = likelyGames(c);
  return {
    ms: timeOf(steps, c.concurrency, length.ms),
    likelyMs: likely === null ? null : timeOf([likely], c.concurrency, length.ms),
    byPast: length.byPast,
  };
}

/**
 * the time a started tournament still needs by its control: the estimate's share of the games
 * left, with `planned` its games as they stand now and `done` those played; an SPRT past its
 * estimated games has only its cap's time
 */
export function leftMs(
  c: Setup,
  done: number,
  planned: number,
  lengths: GameLengths,
): Estimate | null {
  const e = plannedMs(c, lengths);
  const total = plannedGames(c.format, c.entrants.length, c.paired);
  if (!e || total <= 0) return null;
  const likely = likelyGames(c);
  return {
    ms: (e.ms * Math.max(0, planned - done)) / total,
    likelyMs:
      e.likelyMs === null || likely === null || likely <= done
        ? null
        : (e.likelyMs * Math.max(0, likely - done)) / likely,
    byPast: e.byPast,
  };
}

/** the mark of a format's estimate: about, at most, or at least, as its games count */
export const BOUND_MARKS = { exact: '≈', max: '≤', min: '≥' } as const;

/**
 * a setup's time as its summary shows it: `≈ 4 min`, or an SPRT's `≈ 33 h · ≤ 2 d 18 h`, with
 * `tail` after each figure (` left`); a control with no clock says it is `by past games`, since its
 * length rests on the engines and the machine
 */
export function estimateText(e: Estimate, f: Format, tc: TimeControl | null, tail = ''): string {
  const most = `${BOUND_MARKS[formatBound(f)]} ${spanText(e.ms)}${tail}`;
  const text =
    e.likelyMs === null || e.likelyMs >= e.ms ? most : `≈ ${spanText(e.likelyMs)}${tail} · ${most}`;
  return tc !== null && gameMs(tc) === null ? `${text} by past games` : text;
}

/** the time an estimate gives: an SPRT's at its estimated games, else its planned games' */
export const likelyMs = (e: Estimate): number => Math.min(e.ms, e.likelyMs ?? e.ms);
