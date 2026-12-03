import type { Color } from 'chessops/types';
import { resolveControl, type ClockState } from '../chess/clock.ts';
import { Game, type Outcome, type Rules } from '../chess/game.ts';
import type { OptionValue, OptionValues } from '../engine/options.ts';
import type { Player, SideConfig } from './usePlay.ts';

/**
 * What Play keeps across a reload, or a visit to another section: the setup, the start, and the
 * game it had going or had just ended. The page reads it back as it loads.
 */
export interface PlayMemory {
  players: Record<Color, Player>;
  sides: Record<Color, SideConfig>;
  /** the game's time control label; empty for no clock */
  control: string;
  /** the start, as `useStart`'s `record` writes it and its `restore` reads it */
  start: unknown;
  game: GameMemory | null;
}

/** a game as Play keeps it: enough to show it again, or to play on from where it stood */
export interface GameMemory {
  startFen: string;
  rules: Rules;
  /** UCI moves, the book's first */
  moves: string[];
  /** each move's PGN comment */
  comments: string[];
  /** the moves from the book, which Takeback does not undo */
  bookPlies: number;
  openingLabel: string;
  /** each side's name as the game ran it */
  names: Record<Color, string>;
  outcome: Outcome | null;
  /** `playing` plays on, its clocks as they stood when it was kept; `over` shows it */
  phase: 'playing' | 'over';
  /** whether it is in Games */
  saved: boolean;
  /** null for a game with no clock */
  clock: ClockState | null;
}

/** Play's memory as read back: players or a control that do not read are null, for Play's own */
export type ReadMemory = Omit<PlayMemory, 'players' | 'control'> & {
  players: Record<Color, Player> | null;
  control: string | null;
};

/**
 * The browser storage key that holds Play's memory. It holds one game, and a page that closes
 * saves it synchronously, which only localStorage does; games that are kept go to Games, in OPFS.
 */
const KEY = 'ratchet-ui.play';
/** the Web Lock a tab holds while it keeps Play's memory */
export const MEMORY_LOCK = 'ratchet-ui.play';
const RESULTS: readonly Outcome['result'][] = ['1-0', '0-1', '1/2-1/2'];
const TERMINATIONS: readonly Outcome['termination'][] = [
  'normal',
  'time forfeit',
  'rules infraction',
  'adjudication',
];
const isResult = (x: unknown): x is Outcome['result'] => RESULTS.some((r) => r === x);
const isTermination = (x: unknown): x is Outcome['termination'] =>
  TERMINATIONS.some((t) => t === x);

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === 'string';
const isTexts = (x: unknown): x is string[] => Array.isArray(x) && x.every(isText);
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isOptionValue = (x: unknown): x is OptionValue =>
  typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x));

/** both sides' values read by `read`, or null when either does not read */
function sidesOf<T>(x: unknown, read: (v: unknown) => T | null): Record<Color, T> | null {
  if (!isRecord(x)) return null;
  const white = read(x.white);
  const black = read(x.black);
  return white === null || black === null ? null : { white, black };
}

function playerOf(x: unknown): Player | null {
  if (!isRecord(x)) return null;
  if (x.kind === 'person') return { kind: 'person' };
  return x.kind === 'engine' && isText(x.id) && x.id ? { kind: 'engine', id: x.id } : null;
}

function sideOf(x: unknown): SideConfig {
  const options: OptionValues = {};
  if (isRecord(x) && isRecord(x.options)) {
    for (const [k, v] of Object.entries(x.options)) if (k && isOptionValue(v)) options[k] = v;
  }
  const limit = isRecord(x) && isText(x.limit) && resolveControl(x.limit) ? x.limit : '';
  return { options, limit };
}

function outcomeOf(x: unknown): Outcome | null {
  if (!isRecord(x) || !isResult(x.result) || !isText(x.reason)) return null;
  return isTermination(x.termination)
    ? { result: x.result, reason: x.reason, termination: x.termination }
    : null;
}

function clockOf(x: unknown): ClockState | null {
  if (!isRecord(x)) return null;
  const left = sidesOf(x.left, (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  const made = sidesOf(x.made, (v) => (isCount(v) ? v : null));
  return left && made ? { left, made } : null;
}

/** a kept game, checked by playing its moves again; null when it does not hold one */
export function gameMemoryOf(x: unknown): GameMemory | null {
  if (!isRecord(x) || !isText(x.startFen) || !isTexts(x.moves) || !isTexts(x.comments)) return null;
  if (x.comments.length !== x.moves.length || !isCount(x.bookPlies)) return null;
  if (x.bookPlies > x.moves.length || !isText(x.openingLabel)) return null;
  if (x.phase !== 'playing' && x.phase !== 'over') return null;
  const names = sidesOf(x.names, (v) => (isText(v) ? v : null));
  const outcome = x.outcome === null ? null : outcomeOf(x.outcome);
  if (!names || (x.outcome !== null && !outcome)) return null;
  const clock = x.clock === null ? null : clockOf(x.clock);
  if (x.clock !== null && !clock) return null;
  // a game kept before Chess960 was offered is standard chess
  const rules = x.rules === undefined ? 'standard' : x.rules;
  if (rules !== 'standard' && rules !== 'chess960') return null;
  const kept: GameMemory = {
    startFen: x.startFen,
    rules,
    moves: x.moves,
    comments: x.comments,
    bookPlies: x.bookPlies,
    openingLabel: x.openingLabel,
    names,
    outcome,
    phase: x.phase,
    saved: x.saved === true,
    clock,
  };
  try {
    gameOf(kept);
  } catch {
    return null;
  }
  return kept;
}

/** the game a kept one holds, its moves played again; throws on a move that is not legal */
export function gameOf(kept: GameMemory): Game {
  const g = new Game(kept.startFen, kept.rules);
  kept.moves.forEach((uci, i) => {
    if (!g.play(uci)) throw new Error(`move ${i + 1}, ${uci}, is not legal`);
    g.annotate(kept.comments[i] ?? '');
  });
  if (kept.outcome) g.outcome = { ...kept.outcome };
  return g;
}

/**
 * Play's memory read from what browser storage held, each part checked; null when it holds none.
 */
export function playMemoryOf(x: unknown): ReadMemory | null {
  if (!isRecord(x)) return null;
  const control =
    isText(x.control) && (x.control === '' || resolveControl(x.control)) ? x.control : null;
  return {
    players: sidesOf(x.players, playerOf),
    sides: sidesOf(x.sides, sideOf) ?? { white: sideOf(null), black: sideOf(null) },
    control,
    start: x.start,
    game: gameMemoryOf(x.game),
  };
}

/** Play's memory as browser storage holds it; null when it holds none, or storage is refused */
export function readPlayMemory(): ReadMemory | null {
  try {
    return playMemoryOf(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
}

/** keeps Play's memory in browser storage; with storage refused or full, it lasts this page only */
export function keepPlayMemory(memory: PlayMemory): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // nothing to keep it in
  }
}
