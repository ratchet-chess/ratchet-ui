import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';

/** How long each move may take. */
export type TimeControl =
  /** a base time and an increment per move, as `10+0.1` */
  | { kind: 'clock'; label: string; baseMs: number; incMs: number }
  /** a number of moves in a period, repeating: the period's time is added after each, as `40/15` */
  | { kind: 'moves'; label: string; moves: number; periodMs: number }
  /** a node budget for each move, with no clock */
  | { kind: 'nodes'; label: string; nodes: number }
  /** a fixed time for each move, with no clock, as `1s/move` */
  | { kind: 'movetime'; label: string; ms: number }
  /** a fixed search depth for each move, with no clock, as `depth 12` */
  | { kind: 'depth'; label: string; depth: number };

/** The controls of engine testing and rating lists. */
export const TIME_CONTROLS: TimeControl[] = [
  { kind: 'clock', label: '10+0.1', baseMs: 10_000, incMs: 100 },
  { kind: 'clock', label: '60+0.6', baseMs: 60_000, incMs: 600 },
  { kind: 'clock', label: '2m+1', baseMs: 120_000, incMs: 1_000 },
  { kind: 'moves', label: '40/4', moves: 40, periodMs: 240_000 },
  { kind: 'moves', label: '40/15', moves: 40, periodMs: 900_000 },
  { kind: 'moves', label: '40/20', moves: 40, periodMs: 1_200_000 },
  { kind: 'nodes', label: '200k nodes', nodes: 200_000 },
];

const SCALE: Record<string, number> = { '': 1, k: 1e3, m: 1e6 };

/**
 * A typed control: `10+0.1` (seconds, then seconds a move, as fishtest and cutechess write it;
 * `2m+1` for minutes), `40/15` (moves in minutes, repeating, as rating lists write it; `40/900s`
 * for seconds), `200k nodes`, `1s/move`, and `depth 12`. Its label is the text as typed, trimmed,
 * so a saved tournament reads back as it was set; null when the text is none of those.
 */
export function parseControl(text: string): TimeControl | null {
  const label = text.trim().replaceAll(/\s+/g, ' ');
  const t = label.toLowerCase();
  let m = /^(\d+(?:\.\d+)?)(m|s)? ?\+ ?(\d+(?:\.\d+)?)s?$/.exec(t);
  if (m) {
    const baseMs = Math.round(Number(m[1]) * (m[2] === 'm' ? 60_000 : 1000));
    const incMs = Math.round(Number(m[3]) * 1000);
    return Number.isFinite(baseMs) && baseMs > 0 && Number.isFinite(incMs)
      ? { kind: 'clock', label, baseMs, incMs }
      : null;
  }
  m = /^(\d+) ?\/ ?(\d+(?:\.\d+)?)(m|s)?$/.exec(t);
  if (m) {
    const moves = Number(m[1]);
    const periodMs = Math.round(Number(m[2]) * (m[3] === 's' ? 1000 : 60_000));
    return Number.isFinite(moves) && moves > 0 && Number.isFinite(periodMs) && periodMs > 0
      ? { kind: 'moves', label, moves, periodMs }
      : null;
  }
  m = /^(\d+(?:\.\d+)?) ?([km]?) ?nodes$/.exec(t);
  if (m) {
    const nodes = Math.round(Number(m[1]) * (SCALE[m[2] ?? ''] ?? 1));
    return Number.isFinite(nodes) && nodes > 0 ? { kind: 'nodes', label, nodes } : null;
  }
  m = /^(\d+(?:\.\d+)?) ?s ?\/ ?move$/.exec(t);
  if (m) {
    const ms = Math.round(Number(m[1]) * 1000);
    return Number.isFinite(ms) && ms > 0 ? { kind: 'movetime', label, ms } : null;
  }
  m = /^depth ?(\d+)$/.exec(t);
  if (m) {
    const depth = Number(m[1]);
    return Number.isFinite(depth) && depth > 0 ? { kind: 'depth', label, depth } : null;
  }
  return null;
}

/** labels saved before the built-ins said their units */
const LEGACY: Record<string, string> = { '2+1': '2m+1' };

/** a saved control: a built-in by its label, then one typed; null when neither reads */
export function resolveControl(label: string): TimeControl | null {
  const trimmed = label.trim();
  const built = TIME_CONTROLS.find((t) => t.label === (LEGACY[trimmed] ?? trimmed));
  return built ?? parseControl(trimmed);
}

const secs = (ms: number) => `${Number((ms / 1000).toFixed(3))} s`;

/** a control in words, to read a typed one back */
export function describeControl(tc: TimeControl): string {
  if (tc.kind === 'clock') return `${secs(tc.baseMs)}, then +${secs(tc.incMs)} a move`;
  if (tc.kind === 'moves')
    return `${tc.moves} moves in ${Number((tc.periodMs / 60_000).toFixed(3))} min, repeating`;
  if (tc.kind === 'nodes') return `${tc.nodes.toLocaleString('en-US')} nodes a move, no clock`;
  if (tc.kind === 'movetime') return `${secs(tc.ms)} a move, no clock`;
  return `depth ${tc.depth} a move, no clock`;
}

/** the control as PGN's TimeControl tag writes it; `-` for a control the tag cannot express */
export function pgnTimeControl(tc: TimeControl): string {
  if (tc.kind === 'clock') return `${tc.baseMs / 1000}+${tc.incMs / 1000}`;
  if (tc.kind === 'moves') return `${tc.moves}/${tc.periodMs / 1000}`;
  return '-';
}

/** Clock settings for one side of a game. */
export interface SideClock {
  baseMs: number;
  incMs?: number;
  /** moves in a period; 0 for no periods. The base time is added again after each period. */
  moves?: number;
}

export type ClockOptions =
  | (SideClock & {
      /** the time source, for tests; the page's own time by default */
      now?: () => number;
    })
  | {
      /** independent clock per side; null leaves that side unclocked */
      sides: Record<Color, SideClock | null>;
      /** the time source, for tests; the page's own time by default */
      now?: () => number;
    };

/**
 * A two-sided chess clock, symmetric or per-side. Only a side with a clock ticks on its turn; a
 * press banks its time, adds its increment and period time, then hands the turn to the other side.
 */
/** what a stopped clock holds between turns: each side's time left and moves made */
export interface ClockState {
  left: Record<Color, number>;
  made: Record<Color, number>;
}

export class Clock {
  private readonly cfg: Record<Color, { baseMs: number; incMs: number; moves: number } | null>;
  private readonly left: Record<Color, number>;
  private readonly made: Record<Color, number> = { white: 0, black: 0 };
  /** the side whose turn is active, whether or not it has a clock; null when stopped */
  private turn: Color | null = null;
  /** when the current turn started */
  private since = 0;
  private readonly now: () => number;

  constructor(o: ClockOptions) {
    this.now = o.now ?? (() => performance.now());
    const norm = (s: SideClock | null) =>
      s ? { baseMs: s.baseMs, incMs: s.incMs ?? 0, moves: s.moves ?? 0 } : null;
    if ('sides' in o) {
      this.cfg = { white: norm(o.sides.white), black: norm(o.sides.black) };
    } else {
      const both = norm(o);
      this.cfg = { white: both, black: both };
    }
    this.left = {
      white: this.cfg.white?.baseMs ?? 0,
      black: this.cfg.black?.baseMs ?? 0,
    };
  }

  /** whether `color` plays on a clock */
  hasClock(color: Color): boolean {
    return this.cfg[color] !== null;
  }

  /** increment in milliseconds for `color`; 0 when unclocked */
  increment(color: Color): number {
    return this.cfg[color]?.incMs ?? 0;
  }

  /** milliseconds left to `color`, counting the running side's time up to now; 0 when unclocked */
  remaining(color: Color): number {
    if (!this.cfg[color]) return 0;
    const used = this.turn === color ? this.now() - this.since : 0;
    return this.left[color] - used;
  }

  /** moves `color` has left in its period, for UCI's movestogo; undefined without periods */
  movesToGo(color: Color): number | undefined {
    const moves = this.cfg[color]?.moves ?? 0;
    return moves > 0 ? moves - (this.made[color] % moves) : undefined;
  }

  /** the side whose clock is currently ticking, if any */
  get side(): Color | null {
    return this.turn !== null && this.cfg[this.turn] !== null ? this.turn : null;
  }

  start(color: Color): void {
    this.turn = color;
    this.since = this.now();
  }

  press(): void {
    if (this.turn === null) return;
    const color = this.turn;
    const c = this.cfg[color];
    if (c) {
      this.made[color]++;
      const period = c.moves > 0 && this.made[color] % c.moves === 0 ? c.baseMs : 0;
      this.left[color] = this.remaining(color) + c.incMs + period;
    }
    this.start(opposite(color));
  }

  stop(): void {
    if (this.turn === null) return;
    if (this.cfg[this.turn]) this.left[this.turn] = this.remaining(this.turn);
    this.turn = null;
  }

  /** each side's time left as of now, and moves made, for `restore` to take up later */
  state(): ClockState {
    return {
      left: { white: this.remaining('white'), black: this.remaining('black') },
      made: { ...this.made },
    };
  }

  /** takes up a saved state; the clock stays stopped until `start` */
  restore(state: ClockState): void {
    this.turn = null;
    for (const c of ['white', 'black'] as const) {
      if (this.cfg[c]) this.left[c] = state.left[c];
      this.made[c] = state.made[c];
    }
  }
}
