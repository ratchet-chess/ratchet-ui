import type { Color, SquareName } from 'chessops/types';
import { pgnTimeControl, type Clock, type TimeControl } from '../chess/clock.ts';
import { UCI_CHESS960_ON } from '../chess/chess960.ts';
import { Game, type Outcome, type Rules } from '../chess/game.ts';
import type { Opening } from '../books/opening.ts';
import type { Info } from '../engine/info.ts';
import type { EngineHints } from '../engine/meta.ts';
import { UciEngine } from '../engine/uci.ts';
import { directorOf, type Director } from './director.ts';
import { BYE, gameNumber, gamesPerPair, type TournamentConfig } from './format.ts';
import { forfeitReason, playOut, type GameSpeed, type Side } from './referee.ts';
import { summarize, type GameRecord, type PairRecord, type Summary } from './summary.ts';

/** a game's search means, without its nodes/s, which only a timed game keeps */
const searchOnly = ({ wnps: _w, bnps: _b, ...rest }: GameSpeed): Omit<GameSpeed, 'wnps' | 'bnps'> =>
  rest;

// ── live snapshot types and helpers ────────────────────────────────────────

/** One engine of a tournament. */
export interface Entrant {
  /** the engine's id; a field may hold one engine twice */
  id: string;
  /** unique within the tournament */
  name: string;
  workerUrl: string;
  /** how the lines it is sent differ from plain UCI, from its metadata */
  hints?: EngineHints;
}

/** A game being played: who plays, and how far it has got. */
export interface LiveGame {
  pair: number;
  game: 0 | 1;
  white: number;
  black: number;
  plies: number;
  last: string;
}

/** Latest UCI search telemetry reported by one side of a live game. */
export interface SideSearch {
  /** `game.san.length` when this search started; matches current ply while searching */
  ply: number;
  depth?: number;
  seldepth?: number;
  /** centipawns from the searching side's point of view */
  cp?: number;
  /** moves to mate from the searching side's point of view */
  mate?: number;
  nodes?: number;
  nps?: number;
  hashfull?: number;
  pv?: string[];
}

/** Per-ply search metrics recorded as moves are played (1-based ply). */
export interface PlyMetric {
  ply: number;
  mover: Color;
  depth?: number;
  nodes?: number;
}

/** On-demand snapshot of a live or just-finished game, read only while the Live view is open. */
export interface LiveSnapshot {
  key: string;
  pair: number;
  game: 0 | 1;
  white: number;
  black: number;
  /** opening book plies played before engine moves */
  book: number;
  /** total plies played in the game (including book) */
  plies: number;
  fen: string;
  turn: Color;
  lastMove?: [SquareName, SquareName];
  check: boolean;
  clock: {
    white: number;
    black: number;
    baseMs: number;
    active: Color | null;
  } | null;
  search: Record<Color, SideSearch | null>;
  outcome: Outcome | null;
  /** increments on each move or finish so focused views avoid re-deriving move data on clock ticks */
  moveSeq: number;
  /** full move history and SAN PVs, populated only for the focused game */
  full?: {
    rules: Rules;
    startFen: string;
    fens: string[];
    san: string[];
    uci: string[];
    comments: string[];
    metrics: PlyMetric[];
    pvSan: Record<Color, string[]>;
  };
}

/** Snapshot bundle returned to the Live view on demand. */
export interface LiveSnapshots {
  active: LiveSnapshot[];
  focused: LiveSnapshot | null;
}

/** Plain non-reactive holder for one active or recently finished game inside `Run`. */
interface LiveSession {
  key: string;
  pair: number;
  gameNo: 0 | 1;
  white: number;
  black: number;
  book: number;
  game: Game;
  clock: Clock | null;
  search: Record<Color, SideSearch | null>;
  metrics: PlyMetric[];
  moveSeq: number;
}

/** Maximum finished sessions retained in memory so a focused or pinned board survives game end. */
const RECENT_SESSIONS_CAP = 12;
/** How long `identify()` or `ready()` may wait before timing out and retrying once. */
const ENGINE_START_TIMEOUT_MS = 30_000;

class StartTimeoutError extends Error {
  constructor(name: string, ms: number) {
    super(`${name} did not start within ${Math.round(ms / 1000)} s`);
  }
}

function withStartTimeout<T>(promise: Promise<T>, ms: number, name: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StartTimeoutError(name, ms)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function clockBaseMs(tc: TimeControl): number {
  if (tc.kind === 'clock') return tc.baseMs;
  if (tc.kind === 'moves') return tc.periodMs;
  return 0;
}

function copySearch(s: SideSearch | null): SideSearch | null {
  if (!s) return null;
  return s.pv ? { ...s, pv: [...s.pv] } : { ...s };
}

function pvToSan(game: Game, s: SideSearch | null): string[] {
  if (!s?.pv || s.pv.length === 0) return [];
  if (s.ply === game.san.length) return game.lineSan(s.pv, 8);
  const fen = game.fens[s.ply];
  if (!fen) return [];
  try {
    return new Game(fen, game.rules).lineSan(s.pv, 8);
  } catch {
    return [];
  }
}

// ── run state and resumption helpers ───────────────────────────────────────

/** The state a page shows; the runner changes it in place, so a reactive copy follows it. */
export interface RunState {
  status: 'running' | 'stopping' | 'done' | 'stopped';
  pairs: PairRecord[];
  games: GameRecord[];
  live: LiveGame[];
  summary: Summary;
  error: string;
}

/** Minimal engine Worker surface `Run` drives; matches `UciEngine` and allows test doubles. */
export type RunnerEngine = Pick<
  UciEngine,
  'identify' | 'send' | 'ready' | 'go' | 'stop' | 'terminate'
>;

/** What the runner needs from the app: openings, engine URLs, and where finished work goes. */
export interface RunDeps {
  /** the opening of a pair; undefined for the start position */
  opening: (pair: number) => Promise<Opening | undefined>;
  /** resolves an entrant's Worker URL before each game starts (e.g. from the OPFS engine cache) */
  workerUrl?: (entrant: Entrant) => Promise<string>;
  /** overrides Worker construction in tests */
  createEngine?: (workerUrl: string, hints?: EngineHints) => RunnerEngine;
  /** overrides the per-phase engine startup timeout in tests */
  startTimeoutMs?: number;
  savePair: (pair: PairRecord) => Promise<void>;
  saveGame: (record: GameRecord, pgn: string) => Promise<void>;
  saveEnd: (status: RunState['status']) => Promise<void>;
}

/** the state of a tournament before any game, or as its saved records left it */
export function stateOf(
  config: TournamentConfig,
  pairs: PairRecord[],
  games: GameRecord[],
): RunState {
  return {
    status: 'stopped',
    pairs,
    games,
    live: [],
    summary: summarize(config.format, config.entrants.length, games, pairs, config.paired),
    error: '',
  };
}

/** a pair's games, in order: both of a pair, or the one of an opening played once */
const pairGames = (per: 1 | 2): (0 | 1)[] => (per === 2 ? [0, 1] : [0]);

/** the games of issued pairs that have no result, in order, for a resumed run to play first */
export function unfinished(
  pairs: readonly PairRecord[],
  games: readonly GameRecord[],
  per: 1 | 2,
): { pair: PairRecord; game: 0 | 1 }[] {
  const finished = new Set(games.map((g) => `${g.pair}:${g.game}`));
  return pairs
    .filter((pair) => pair.b !== BYE)
    .flatMap((pair) =>
      pairGames(per)
        .filter((game) => !finished.has(`${pair.pair}:${game}`))
        .map((game) => ({ pair, game })),
    );
}

/** A game waiting for a free slot; a resumed pair's opening is fetched again when it starts. */
interface Waiting {
  pair: PairRecord;
  game: 0 | 1;
  opening: Opening | undefined;
  /** false for a resumed pair's game, whose opening is not fetched yet */
  fetched: boolean;
}

// ── tournament runner ──────────────────────────────────────────────────────

/**
 * Plays a tournament in this browser: the pairs its director issues, up to `concurrency` games at a
 * time, each game with two fresh engine Workers. A match with an SPRT issues no pair once the LLR
 * crosses a bound; the games in play finish and count. Started on saved records, it first plays
 * the games of issued pairs that have no result, then continues.
 */
export class Run {
  private readonly config: TournamentConfig;
  private readonly entrants: Entrant[];
  private readonly control: TimeControl;
  private readonly state: RunState;
  private readonly deps: RunDeps;
  private readonly director: Director;
  /** the games waiting for a free slot, all of a pair's at once */
  private readonly waiting: Waiting[] = [];
  /** the games of each pair: 2, or 1 when each opening is one game */
  private readonly per: 1 | 2;
  private running = 0;
  private filling = false;
  /** false once the run is stopped at once; games in play then end without a result */
  private alive = true;
  private readonly workers = new Set<RunnerEngine>();
  /** plain non-reactive live sessions; read on demand only when the Live view is open */
  private readonly sessions = new Map<string, LiveSession>();
  /** recently finished sessions kept briefly so a focused or pinned board shows its final state */
  private readonly recent = new Map<string, LiveSession>();
  private readonly baseMs: number;

  constructor(
    config: TournamentConfig,
    entrants: Entrant[],
    control: TimeControl,
    state: RunState,
    deps: RunDeps,
  ) {
    this.config = config;
    this.entrants = entrants;
    this.control = control;
    this.baseMs = clockBaseMs(control);
    this.state = state;
    this.deps = deps;
    this.per = gamesPerPair(config.format, config.paired);
    this.director = directorOf(config.format, entrants.length, config.paired);
    for (const { pair, game } of unfinished(state.pairs, state.games, this.per))
      this.waiting.push({ pair, game, opening: undefined, fetched: false });
  }

  /** reads live board and search snapshots on demand; does no work when Live is closed */
  snapshots(focusKey?: string | null): LiveSnapshots {
    const active: LiveSnapshot[] = [];
    for (const s of this.sessions.values()) active.push(this.snapshotOf(s, false));
    let focused: LiveSnapshot | null = null;
    if (focusKey) {
      const target = this.sessions.get(focusKey) ?? this.recent.get(focusKey);
      if (target) focused = this.snapshotOf(target, true);
    }
    return { active, focused };
  }

  private snapshotOf(s: LiveSession, includeFull: boolean): LiveSnapshot {
    const { game, clock } = s;
    const lastMove = game.lastMove();
    const snap: LiveSnapshot = {
      key: s.key,
      pair: s.pair,
      game: s.gameNo,
      white: s.white,
      black: s.black,
      book: s.book,
      plies: game.san.length,
      fen: game.fens.at(-1) ?? game.startFen,
      turn: game.turn,
      ...(lastMove ? { lastMove } : {}),
      check: game.pos.isCheck(),
      clock: clock
        ? {
            white: Math.max(0, clock.remaining('white')),
            black: Math.max(0, clock.remaining('black')),
            baseMs: this.baseMs,
            active: clock.side,
          }
        : null,
      search: {
        white: copySearch(s.search.white),
        black: copySearch(s.search.black),
      },
      outcome: game.outcome ? { ...game.outcome } : null,
      moveSeq: s.moveSeq,
    };
    if (includeFull) {
      snap.full = {
        rules: game.rules,
        startFen: game.startFen,
        fens: [...game.fens],
        san: [...game.san],
        uci: [...game.uci],
        comments: [...game.comments],
        metrics: [...s.metrics],
        pvSan: {
          white: pvToSan(game, s.search.white),
          black: pvToSan(game, s.search.black),
        },
      };
    }
    return snap;
  }

  start(): void {
    this.state.status = 'running';
    void this.fill();
  }

  /** issues no new games; with `now`, also ends the games in play, which then do not count */
  stop(now: boolean): void {
    if (this.state.status === 'running') this.state.status = 'stopping';
    if (now) {
      this.alive = false;
      for (const w of this.workers) w.terminate();
      this.workers.clear();
      this.sessions.clear();
      this.state.live.splice(0);
      this.running = 0;
      void this.end('stopped');
    }
  }

  /** read through a call, since a stop between awaits changes `alive` out of the type checker's sight */
  private stopped(): boolean {
    return !this.alive;
  }

  /** read through a call, since a graceful stop between awaits changes `status` out of sight */
  private stopping(): boolean {
    return this.state.status !== 'running';
  }

  private decided(): boolean {
    return this.state.summary.match?.verdict != null;
  }

  private async fill(): Promise<void> {
    if (this.filling) return;
    this.filling = true;
    try {
      while (
        this.alive &&
        this.state.status === 'running' &&
        this.running < this.config.concurrency
      ) {
        let next = this.waiting.shift();
        if (!next) {
          if (this.decided()) break;
          const m = this.director.next(this.state.pairs, this.state.games);
          if (m === 'wait' || m === 'done') break;
          const index = this.state.pairs.length;
          if (m.b === BYE) {
            const bye: PairRecord = { pair: index, a: m.a, b: BYE, round: m.round, opening: '' };
            this.state.pairs.push(bye);
            this.state.summary = summarize(
              this.config.format,
              this.entrants.length,
              this.state.games,
              this.state.pairs,
              this.config.paired,
            );
            await this.deps.savePair(bye);
            if (this.stopped()) return;
            if (this.stopping()) break;
            continue;
          }
          const opening = await this.deps.opening(index);
          if (this.stopped()) return;
          if (this.stopping()) break;
          const pair: PairRecord = {
            pair: index,
            a: m.a,
            b: m.b,
            round: m.round,
            opening: opening?.label ?? '',
          };
          this.state.pairs.push(pair);
          await this.deps.savePair(pair);
          if (this.stopped()) return;
          for (const game of pairGames(this.per))
            this.waiting.push({ pair, game, opening, fetched: true });
          if (this.stopping()) break;
          next = this.waiting.shift();
          if (!next) break;
        }
        if (!next.fetched) {
          const opening = await this.deps.opening(next.pair.pair);
          if (this.stopped()) return;
          if ((opening?.label ?? '') !== next.pair.opening) {
            throw new Error(
              `pair ${next.pair.pair + 1} cannot be replayed: its opening is no longer in the book`,
            );
          }
          for (const w of [next, ...this.waiting]) {
            if (w.pair === next.pair) Object.assign(w, { opening, fetched: true });
          }
          if (this.stopping()) {
            this.waiting.unshift(next);
            break;
          }
        }
        this.running++;
        void this.play(next.pair, next.game, next.opening);
      }
    } catch (e) {
      this.state.error = e instanceof Error ? e.message : String(e);
      this.stop(true);
    } finally {
      this.filling = false;
    }
    if (!this.alive || this.running > 0) return;
    if (this.state.status === 'stopping') void this.end('stopped');
    else if (this.state.status !== 'running' || this.waiting.length > 0) return;
    else if (this.decided()) void this.end('done');
    else {
      const next = this.director.next(this.state.pairs, this.state.games);
      if (next === 'done') void this.end('done');
      else {
        // nothing in play and nothing to issue: the director would wait for ever
        this.state.error = 'the tournament has no pair to play and no game in play';
        void this.end('stopped');
      }
    }
  }

  private async end(status: 'done' | 'stopped'): Promise<void> {
    if (this.state.status === 'done' || (this.state.status === 'stopped' && status === 'stopped'))
      return;
    this.state.status = status;
    await this.deps.saveEnd(status);
  }

  private async play(pair: PairRecord, n: 0 | 1, opening: Opening | undefined): Promise<void> {
    const white = n === 0 ? pair.a : pair.b;
    const black = n === 0 ? pair.b : pair.a;
    const key = `${pair.pair}.${n}`;
    const started = Date.now();
    const live: LiveGame = { pair: pair.pair, game: n, white, black, plies: 0, last: '' };
    this.state.live.push(live);
    const game = new Game(opening?.fen, this.config.rules);
    for (const m of opening?.moves ?? []) game.play(m);
    const book = game.san.length;
    const session: LiveSession = {
      key,
      pair: pair.pair,
      gameNo: n,
      white,
      black,
      book,
      game,
      clock: null,
      search: { white: null, black: null },
      metrics: [],
      moveSeq: 0,
    };
    this.sessions.set(key, session);
    const updateSearch = (color: Color, info: Info): void => {
      if (
        info.depth === undefined &&
        info.cp === undefined &&
        info.mate === undefined &&
        info.nodes === undefined &&
        info.nps === undefined &&
        info.pv === undefined
      ) {
        return;
      }
      const ply = game.san.length;
      const prev = session.search[color];
      const next: SideSearch = prev?.ply === ply ? prev : { ply };
      if (info.depth !== undefined) next.depth = info.depth;
      if (info.seldepth !== undefined) next.seldepth = info.seldepth;
      if (info.cp !== undefined) {
        next.cp = info.cp;
        delete next.mate;
      }
      if (info.mate !== undefined) {
        next.mate = info.mate;
        delete next.cp;
      }
      if (info.nodes !== undefined) next.nodes = info.nodes;
      if (info.nps !== undefined) next.nps = info.nps;
      if (info.hashfull !== undefined) next.hashfull = info.hashfull;
      if (info.pv && info.pv.length > 0) next.pv = info.pv;
      session.search[color] = next;
    };
    const engines: RunnerEngine[] = [];
    /** the side whose engine is starting, which loses the game if it does not start */
    let starting: 'white' | 'black' | null = null;
    let speed: GameSpeed = {};
    const makeEngine =
      this.deps.createEngine ?? ((url: string, hints?: EngineHints) => new UciEngine(url, hints));
    const startTimeoutMs = this.deps.startTimeoutMs ?? ENGINE_START_TIMEOUT_MS;
    try {
      const startOnce = async (e: Entrant): Promise<Side> => {
        if (this.stopped()) throw new Error('stopped');
        const url = this.deps.workerUrl ? await this.deps.workerUrl(e) : e.workerUrl;
        if (this.stopped()) throw new Error('stopped');
        const engine = makeEngine(url, e.hints);
        engines.push(engine);
        this.workers.add(engine);
        try {
          await withStartTimeout(engine.identify(), startTimeoutMs, e.name);
          if (this.stopped()) throw new Error('stopped');
          if (this.config.rules === 'chess960') engine.send(UCI_CHESS960_ON);
          engine.send('ucinewgame');
          await withStartTimeout(engine.ready(), startTimeoutMs, e.name);
          if (this.stopped()) throw new Error('stopped');
          return { engine, name: e.name };
        } catch (err) {
          engine.terminate();
          this.workers.delete(engine);
          const idx = engines.indexOf(engine);
          if (idx >= 0) engines.splice(idx, 1);
          throw err;
        }
      };
      const side = async (i: number): Promise<Side> => {
        if (this.stopped()) throw new Error('stopped');
        const e = this.entrants[i];
        if (!e) throw new Error(`no entrant ${i}`);
        try {
          return await startOnce(e);
        } catch (err) {
          if (this.stopped() || !(err instanceof StartTimeoutError)) throw err;
          return await startOnce(e);
        }
      };
      starting = 'white';
      const whiteSide = await side(white);
      starting = 'black';
      const blackSide = await side(black);
      starting = null;
      const sides = { white: whiteSide, black: blackSide };
      speed = await playOut({
        game,
        sides,
        control: this.control,
        adjudication: this.config.adjudication,
        live: () => this.alive,
        onClock: (c) => {
          session.clock = c;
        },
        onInfo: updateSearch,
        onMove: (report) => {
          live.plies = game.san.length - book;
          live.last = game.san.at(-1) ?? '';
          session.moveSeq++;
          session.metrics.push({
            ply: game.san.length,
            mover: report.color,
            ...(report.depth !== undefined ? { depth: report.depth } : {}),
            ...(report.nodes !== undefined ? { nodes: report.nodes } : {}),
          });
        },
      });
    } catch (e) {
      // an engine that does not start loses the game it was to play
      const failed = starting ?? game.turn;
      if (this.alive)
        game.forfeit(
          failed,
          forfeitReason.start(e instanceof Error ? e.message : String(e)),
          'rules infraction',
        );
    } finally {
      for (const e of engines) {
        e.terminate();
        this.workers.delete(e);
      }
    }
    this.sessions.delete(key);
    if (this.stopped()) return;
    session.moveSeq++;
    this.recent.delete(key);
    this.recent.set(key, session);
    if (this.recent.size > RECENT_SESSIONS_CAP) {
      const oldest = this.recent.keys().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
    const i = this.state.live.indexOf(live);
    if (i >= 0) this.state.live.splice(i, 1);
    const outcome = game.outcome;
    if (outcome) {
      const timed = this.control.kind !== 'nodes' && this.control.kind !== 'depth';
      const record: GameRecord = {
        pair: pair.pair,
        game: n,
        white,
        black,
        result: outcome.result,
        reason: outcome.reason,
        plies: game.san.length - book,
        ...(timed && speed.wnps !== undefined ? { wnps: speed.wnps } : {}),
        ...(timed && speed.bnps !== undefined ? { bnps: speed.bnps } : {}),
        ms: Math.max(1, Date.now() - started),
        ...searchOnly(speed),
      };
      try {
        await this.deps.saveGame(record, this.pgn(game, pair, n, white, black));
      } catch (e) {
        if (!this.stopped()) {
          this.state.error = e instanceof Error ? e.message : String(e);
          this.stop(true);
        }
        return;
      }
      // a game counts once it is saved, so a resumed run in this tab sees what a reload would
      this.state.games.push(record);
      this.state.summary = summarize(
        this.config.format,
        this.entrants.length,
        this.state.games,
        this.state.pairs,
        this.config.paired,
      );
      if (this.stopped()) return;
    }
    this.running--;
    void this.fill();
  }

  private pgn(game: Game, pair: PairRecord, n: 0 | 1, white: number, black: number): string {
    const d = new Date();
    const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
    return game.pgn({
      Event: this.config.name,
      Site: 'ratchet-ui',
      Date: date,
      // the tournament's page finds a game by this number, so it counts two a pair even with one game per opening
      Round: `${pair.round + 1}.${gameNumber(pair.pair, n, this.per)}`,
      White: this.entrants[white]?.name ?? '?',
      Black: this.entrants[black]?.name ?? '?',
      TimeControl: pgnTimeControl(this.control),
    });
  }
}
