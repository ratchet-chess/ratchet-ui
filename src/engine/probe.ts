import { UCI_CHESS960_ON } from '../chess/chess960.ts';
import { count, thousands } from '../ui/format.ts';
import type { Info } from './info.ts';

/** One parsed UCI `option` declaration. */
export interface UciOption {
  name: string;
  type: string;
  defaultValue: string;
  range: string;
  /** lower bound for a `spin` option */
  min?: number;
  /** upper bound for a `spin` option */
  max?: number;
  /** choices for a `combo` option */
  vars?: string[];
}

/** Target node count for the `go nodes` capability probe during UCI inspection. */
export const NODES_PROBE_TARGET = 10_000;
/** Upper node ceiling for `go nodes`: catches engines that ignore the node limit without false-failing coarse pollers. */
export const NODES_PROBE_CAP = 250_000;
/** Timeout in ms for each capability probe (`go movetime` and `go nodes`). */
export const CAPABILITY_PROBE_TIMEOUT_MS = 4_000;
/** Target movetime in ms for the brief timed-search probe during UCI inspection. */
export const CLOCK_PROBE_MS = 100;

export type ProbeCheckStatus = 'pass' | 'fail';

/** Result of probing `go nodes <target>` during UCI inspection. */
export interface NodesProbe {
  status: ProbeCheckStatus;
  move: string;
  nodes: number | null;
  elapsedMs: number;
  detail: string;
}

/** Result of probing a brief timed search (`go movetime`) during UCI inspection. */
export interface ClockProbe {
  status: ProbeCheckStatus;
  move: string;
  /** True when the engine emitted at least one positive `info ... nps` value. */
  reportsNps: boolean;
  nps: number | null;
  elapsedMs: number;
  detail: string;
}

/**
 * Result of the Chess960 probe: castling-only mates sent in Shredder-FEN, which an engine passes
 * only by playing every castle.
 */
export interface Chess960Probe {
  status: ProbeCheckStatus;
  /** the first position missed and why, as a reader sees it; empty on a pass */
  detail: string;
}

/**
 * The Chess960 probe's positions, each searched twice in a row. In each, a castle is the one mate in one: queen side with the king
 * staying on c1, king side with the king on d1, for White and then Black, every rook off the a and
 * h files. Engines that read castling rights as the a and h rooks, or that cannot castle with the
 * king standing still, miss one of them.
 */
export const CHESS960_PROBE = [
  {
    label: "White's queen-side castle",
    fen: '8/1b6/8/3k4/4R3/2R3N1/5P2/1RK5 w B - 0 1',
    castle: 'c1b1',
  },
  {
    label: "White's king-side castle",
    fen: '6N1/1R6/1p4p1/8/5p2/8/7Q/1k1K2R1 w G - 0 1',
    castle: 'd1g1',
  },
  {
    label: "Black's queen-side castle",
    fen: '1rk5/5p2/2r3n1/4r3/3K4/8/1B6/8 b b - 0 1',
    castle: 'c8b8',
  },
  {
    label: "Black's king-side castle",
    fen: '1K1k2r1/7q/8/5P2/8/1P4P1/1r6/6n1 b g - 0 1',
    castle: 'd8g8',
  },
] as const;

/** whether an engine declares UCI_Chess960, which earns it the Chess960 probe */
export const declaresChess960 = (options: readonly UciOption[]): boolean =>
  options.some((o) => o.name.toLowerCase() === 'uci_chess960');

/** the search each Chess960 position gets, as the probe run of the served builds used */
const CHESS960_PROBE_LIMIT = 'depth 6';

/**
 * how often each Chess960 position is searched in a row: Cinnamon 2.4 castles on its first search
 * of a position and plays another move on the next, which a game can meet
 */
const CHESS960_PROBE_REPEATS = ['first', 'second'] as const;

/**
 * Deterministic, timing-free UCI identity, option list, and capability summary for one pinned
 * `.wasm` release (stored in `engine-probes.json` keyed by sha256 and merged into `public/engines.json`).
 */
export interface StaticEngineProbe {
  idName: string;
  idAuthor: string;
  options: UciOption[];
  goNodes: ProbeCheckStatus;
  /** Non-timed failure reason when `goNodes` is `'fail'`. */
  goNodesDetail?: string;
  clock: ProbeCheckStatus;
  /** Non-timed failure reason when `clock` is `'fail'`. */
  clockDetail?: string;
  reportsNps: boolean;
  /** the Chess960 probe; absent for an engine that does not declare UCI_Chess960 */
  chess960?: ProbeCheckStatus;
  /** why the Chess960 probe failed */
  chess960Detail?: string;
}

const AFTER_TYPE = new Set(['default', 'min', 'max', 'var']);
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/i;

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const isString = (x: unknown): x is string => typeof x === 'string';

/** True when `move` is a syntactically valid UCI coordinate move (not `0000` or `(none)`). */
export const isValidBestMove = (move: string): boolean => UCI_MOVE.test(move.trim());

/**
 * Parses one UCI `option name ... type ...` line.
 * Returns null if the line lacks a name or type.
 */
export function parseOption(line: string): UciOption | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== 'option') return null;

  let section = '';
  const name: string[] = [];
  let type = '';
  const def: string[] = [];
  let min = '';
  let max = '';
  const vars: string[] = [];
  let currentVar: string[] = [];

  const flushVar = () => {
    if (currentVar.length > 0) {
      vars.push(currentVar.join(' '));
      currentVar = [];
    }
  };

  for (const tok of tokens.slice(1)) {
    const startsSection =
      (section === '' && tok === 'name') ||
      (section === 'name' && tok === 'type') ||
      (section === 'type' && Boolean(type) && AFTER_TYPE.has(tok)) ||
      (section === 'default' &&
        type !== 'string' &&
        (type === 'combo' ? tok === 'var' : AFTER_TYPE.has(tok))) ||
      (section === 'var' && tok === 'var') ||
      ((section === 'min' || section === 'max') && AFTER_TYPE.has(tok));
    if (startsSection) {
      if (section === 'var') flushVar();
      section = tok;
      continue;
    }
    if (section === 'name') name.push(tok);
    else if (section === 'type' && !type) type = tok;
    else if (section === 'default') def.push(tok);
    else if (section === 'min' && !min) min = tok;
    else if (section === 'max' && !max) max = tok;
    else if (section === 'var') currentVar.push(tok);
  }
  if (section === 'var') flushVar();

  if (name.length === 0 || !type) return null;
  let range = '';
  if (min !== '' || max !== '') range = `${min}..${max}`;
  else if (vars.length > 0) range = vars.join(', ');

  const opt: UciOption = {
    name: name.join(' '),
    type,
    defaultValue: def.join(' '),
    range,
  };
  const minNum = min !== '' ? Number(min) : Number.NaN;
  const maxNum = max !== '' ? Number(max) : Number.NaN;
  if (Number.isFinite(minNum)) opt.min = minNum;
  if (Number.isFinite(maxNum)) opt.max = maxNum;
  if (vars.length > 0) opt.vars = vars;
  return opt;
}

/** Sorts UCI options with Hash and Threads first, then alphabetically. */
export function sortOptions(options: readonly UciOption[]): UciOption[] {
  const rank = (name: string) => {
    const lo = name.toLowerCase();
    if (lo === 'hash') return 0;
    if (lo === 'threads') return 1;
    return 2;
  };
  return [...options].toSorted((a, b) => {
    const d = rank(a.name) - rank(b.name);
    return d !== 0 ? d : a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });
}

/** Parses and sorts a list of raw UCI `option` lines. */
export function parseOptionsList(raw: readonly string[]): UciOption[] {
  const out: UciOption[] = [];
  for (const line of raw) {
    const parsed = parseOption(line);
    if (parsed) out.push(parsed);
  }
  return sortOptions(out);
}

/** Validates a deserialized `UciOption`. */
export function isUciOption(x: unknown): x is UciOption {
  return (
    isRecord(x) &&
    isString(x.name) &&
    isString(x.type) &&
    isString(x.defaultValue) &&
    isString(x.range) &&
    (x.min === undefined || typeof x.min === 'number') &&
    (x.max === undefined || typeof x.max === 'number') &&
    (x.vars === undefined || (Array.isArray(x.vars) && x.vars.every(isString)))
  );
}

/** Validates a deserialized `StaticEngineProbe` from `engine-probes.json` or `public/engines.json`. */
export function isStaticEngineProbe(x: unknown): x is StaticEngineProbe {
  return (
    isRecord(x) &&
    isString(x.idName) &&
    isString(x.idAuthor) &&
    Array.isArray(x.options) &&
    x.options.every(isUciOption) &&
    (x.goNodes === 'pass' || x.goNodes === 'fail') &&
    (x.goNodesDetail === undefined || isString(x.goNodesDetail)) &&
    (x.clock === 'pass' || x.clock === 'fail') &&
    (x.clockDetail === undefined || isString(x.clockDetail)) &&
    typeof x.reportsNps === 'boolean' &&
    (x.chess960 === undefined || x.chess960 === 'pass' || x.chess960 === 'fail') &&
    (x.chess960Detail === undefined || isString(x.chess960Detail))
  );
}

/** Evaluates a `go nodes` probe attempt against timeout, bestmove validity, and node sanity cap. */
export function evaluateNodesProbe(input: {
  move: string | null;
  nodes: number | null;
  elapsedMs: number;
  timedOut?: boolean;
  error?: string;
}): NodesProbe {
  const elapsedMs = Math.max(0, Math.round(input.elapsedMs));
  if (input.timedOut) {
    return {
      status: 'fail',
      move: '',
      nodes: input.nodes,
      elapsedMs,
      detail: `Timed out after ${Math.round(CAPABILITY_PROBE_TIMEOUT_MS / 1000)} s`,
    };
  }
  if (input.error) {
    return { status: 'fail', move: '', nodes: input.nodes, elapsedMs, detail: input.error };
  }
  const move = (input.move ?? '').trim();
  if (!isValidBestMove(move)) {
    return {
      status: 'fail',
      move,
      nodes: input.nodes,
      elapsedMs,
      detail: `Invalid bestmove (${move || 'empty'})`,
    };
  }
  if (input.nodes !== null && input.nodes > NODES_PROBE_CAP) {
    return {
      status: 'fail',
      move,
      nodes: input.nodes,
      elapsedMs,
      detail: `Searched ${count(input.nodes)} nodes (cap ${count(NODES_PROBE_CAP)})`,
    };
  }
  const nodesText =
    input.nodes !== null ? `${count(input.nodes)} nodes` : `${move} (no node count)`;
  return {
    status: 'pass',
    move,
    nodes: input.nodes,
    elapsedMs,
    detail: `${nodesText} in ${elapsedMs} ms`,
  };
}

/** Evaluates a brief timed-search probe for bestmove validity and `info nps` reporting. */
export function evaluateClockProbe(input: {
  move: string | null;
  nps: number | null;
  elapsedMs: number;
  timedOut?: boolean;
  error?: string;
}): ClockProbe {
  const elapsedMs = Math.max(0, Math.round(input.elapsedMs));
  const validNps = input.nps !== null && input.nps > 0 ? Math.round(input.nps) : null;
  const reportsNps = validNps !== null;
  if (input.timedOut) {
    return {
      status: 'fail',
      move: '',
      reportsNps,
      nps: validNps,
      elapsedMs,
      detail: `Timed out after ${Math.round(CAPABILITY_PROBE_TIMEOUT_MS / 1000)} s`,
    };
  }
  if (input.error) {
    return {
      status: 'fail',
      move: '',
      reportsNps,
      nps: validNps,
      elapsedMs,
      detail: input.error,
    };
  }
  const move = (input.move ?? '').trim();
  if (!isValidBestMove(move)) {
    return {
      status: 'fail',
      move,
      reportsNps,
      nps: validNps,
      elapsedMs,
      detail: `Invalid bestmove (${move || 'empty'})`,
    };
  }
  return {
    status: 'pass',
    move,
    reportsNps,
    nps: validNps,
    elapsedMs,
    detail: reportsNps
      ? `${move} in ${elapsedMs} ms · ${thousands(validNps)} nps`
      : `${move} in ${elapsedMs} ms`,
  };
}

/** Extracts a deterministic, timing-free `StaticEngineProbe` from live probe results. */
export function staticProbeFromResults(input: {
  idName: string;
  idAuthor: string;
  options: readonly UciOption[];
  nodesProbe: NodesProbe;
  clockProbe: ClockProbe;
  chess960Probe?: Chess960Probe;
}): StaticEngineProbe {
  const out: StaticEngineProbe = {
    idName: input.idName,
    idAuthor: input.idAuthor,
    options: [...input.options],
    goNodes: input.nodesProbe.status,
    clock: input.clockProbe.status,
    reportsNps: input.clockProbe.reportsNps,
  };
  if (input.nodesProbe.status === 'fail' && input.nodesProbe.detail) {
    out.goNodesDetail = input.nodesProbe.detail;
  }
  if (input.clockProbe.status === 'fail' && input.clockProbe.detail) {
    out.clockDetail = input.clockProbe.detail;
  }
  if (input.chess960Probe) {
    out.chess960 = input.chess960Probe.status;
    if (input.chess960Probe.status === 'fail') out.chess960Detail = input.chess960Probe.detail;
  }
  return out;
}

/** Error thrown when a capability probe step or startup handshake exceeds its timeout. */
export class ProbeTimeoutError extends Error {
  constructor() {
    super('timed out');
  }
}

/** Rejects with `ProbeTimeoutError` if `promise` does not settle within `ms` milliseconds. */
export function withProbeTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeoutError()), ms);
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

/** Driver interface for running the standard timed-search and node-limit capability probes. */
export interface CapabilityProbeDriver {
  /**
   * Sends `commands`, then `ucinewgame`, and waits for `readyok`, throwing `ProbeTimeoutError` on
   * timeout.
   */
  prepare(timeoutMs: number, commands?: readonly string[]): Promise<void>;
  /**
   * Searches `position` with `limits`, invoking `onInfo` for each parsed `info` line, and returns
   * the reported bestmove token (throwing `ProbeTimeoutError` on timeout).
   */
  search(
    position: string,
    limits: string,
    timeoutMs: number,
    onInfo: (info: Info) => void,
  ): Promise<string | null>;
  /**
   * Terminates the current engine instance and starts a fresh ready instance after the timed probe
   * times out or throws (crash/exit).
   */
  respawn(): Promise<void>;
}

/** Combined results of the timed-search, fixed-node and Chess960 probes. */
export interface CapabilityProbeResults {
  clockProbe: ClockProbe;
  nodesProbe: NodesProbe;
  /** present when the Chess960 probe ran */
  chess960Probe?: Chess960Probe;
}

/** the Chess960 probe: each position in turn, stopping at the first one the engine misses */
async function probeChess960(
  driver: CapabilityProbeDriver,
  timeoutMs: number,
): Promise<Chess960Probe> {
  for (const p of CHESS960_PROBE) {
    for (const search of CHESS960_PROBE_REPEATS) {
      const where = search === 'first' ? p.label : `${p.label}, searched again`;
      let move: string | null;
      try {
        await driver.prepare(timeoutMs, [UCI_CHESS960_ON]);
        move = await driver.search(
          `fen ${p.fen}`,
          CHESS960_PROBE_LIMIT,
          timeoutMs,
          () => undefined,
        );
      } catch (err) {
        const why =
          err instanceof ProbeTimeoutError
            ? `timed out after ${Math.round(timeoutMs / 1000)} s`
            : err instanceof Error
              ? err.message
              : String(err);
        return { status: 'fail', detail: `${where}: ${why}` };
      }
      const played = (move ?? '').trim();
      if (played !== p.castle) {
        return {
          status: 'fail',
          detail: `${where}: played ${played || 'no move'}, not the mating castle ${p.castle}`,
        };
      }
    }
  }
  return { status: 'pass', detail: '' };
}

/**
 * Runs the `go movetime` and `go nodes` capability probes against `driver`, then the Chess960
 * probe when `chess960` is true, since it leaves UCI_Chess960 on. Respawns a clean instance after
 * a probe that times out or throws (e.g., engine crash or premature exit).
 */
export async function runCapabilityProbes(
  driver: CapabilityProbeDriver,
  timeoutMs = CAPABILITY_PROBE_TIMEOUT_MS,
  chess960 = false,
): Promise<CapabilityProbeResults> {
  // Probe 1: brief timed search (`go movetime`) for bestmove validity and `info nps` telemetry
  let clockProbe: ClockProbe;
  let clockCrashedOrTimedOut = false;
  {
    let lastNps: number | null = null;
    const t0 = performance.now();
    try {
      await driver.prepare(timeoutMs);
      const move = await driver.search(
        'startpos',
        `movetime ${CLOCK_PROBE_MS}`,
        timeoutMs,
        (info) => {
          if (info.nps !== undefined && info.nps > 0) lastNps = info.nps;
        },
      );
      clockProbe = evaluateClockProbe({
        move,
        nps: lastNps,
        elapsedMs: performance.now() - t0,
      });
    } catch (err) {
      clockCrashedOrTimedOut = true;
      const timedOut = err instanceof ProbeTimeoutError;
      clockProbe = evaluateClockProbe({
        move: null,
        nps: lastNps,
        elapsedMs: performance.now() - t0,
        timedOut,
        error: timedOut ? undefined : err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (clockCrashedOrTimedOut) {
    await driver.respawn();
  }

  // Probe 2: fixed-node search (`go nodes`) to catch engines that ignore node limits
  let nodesProbe: NodesProbe;
  let nodesCrashedOrTimedOut = false;
  {
    let lastNodes: number | null = null;
    const t0 = performance.now();
    try {
      await driver.prepare(timeoutMs);
      const move = await driver.search(
        'startpos',
        `nodes ${NODES_PROBE_TARGET}`,
        timeoutMs,
        (info) => {
          if (info.nodes !== undefined) lastNodes = info.nodes;
        },
      );
      nodesProbe = evaluateNodesProbe({
        move,
        nodes: lastNodes,
        elapsedMs: performance.now() - t0,
      });
    } catch (err) {
      nodesCrashedOrTimedOut = true;
      const timedOut = err instanceof ProbeTimeoutError;
      nodesProbe = evaluateNodesProbe({
        move: null,
        nodes: lastNodes,
        elapsedMs: performance.now() - t0,
        timedOut,
        error: timedOut ? undefined : err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!chess960) return { clockProbe, nodesProbe };
  if (nodesCrashedOrTimedOut) await driver.respawn();
  return { clockProbe, nodesProbe, chess960Probe: await probeChess960(driver, timeoutMs) };
}
