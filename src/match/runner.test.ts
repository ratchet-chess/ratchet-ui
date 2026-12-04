import { describe, expect, it } from 'vitest';
import { parseControl } from '../chess/clock.ts';
import { BYE, type TournamentConfig } from './format.ts';
import { problemOf } from './referee.ts';
import { Run, stateOf, unfinished, type RunnerEngine } from './runner.ts';
import type { GameRecord, PairRecord } from './summary.ts';

const pair = (n: number, b = 1): PairRecord => ({ pair: n, a: 0, b, round: n, opening: '' });
const game = (n: number, g: 0 | 1): GameRecord => ({
  pair: n,
  game: g,
  white: 0,
  black: 1,
  result: '1-0',
  reason: '',
  plies: 40,
});

describe('a resumed run', () => {
  const pairs = [pair(0), pair(1), pair(2, BYE), pair(3)];

  it('replays every game of a pair that has no result, but not a bye', () => {
    const left = unfinished(pairs, [game(0, 0), game(0, 1), game(1, 1)], 2);
    expect(left.map((w) => [w.pair.pair, w.game])).toEqual([
      [1, 0],
      [3, 0],
      [3, 1],
    ]);
  });

  it('replays one game a pair with one game per opening', () => {
    const left = unfinished(pairs, [game(0, 0)], 1);
    expect(left.map((w) => [w.pair.pair, w.game])).toEqual([
      [1, 0],
      [3, 0],
    ]);
  });
});

describe('Run stop and error invariants', () => {
  const baseConfig: TournamentConfig = {
    id: 'test-run',
    name: 'Test',
    created: '2026-01-01T00:00:00.000Z',
    format: { kind: 'match', pairs: 4, sprt: null },
    entrants: ['a', 'b'],
    control: '10+0.1',
    book: 'book.epd',
    rules: 'standard',
    adjudication: null,
    concurrency: 1,
    paired: true,
    seed: 1,
  };

  it('writes no new pair when stop(false) is called while opening() is pending', async () => {
    let releaseOpening: (() => void) | undefined;
    const savedPairs: PairRecord[] = [];
    const savedEnds: string[] = [];
    const state = stateOf(baseConfig, [], []);
    const tc = parseControl('10+0.1');
    if (!tc) throw new Error('control');
    const run = new Run(
      baseConfig,
      [
        { id: 'a', name: 'a', workerUrl: 'about:blank' },
        { id: 'b', name: 'b', workerUrl: 'about:blank' },
      ],
      tc,
      state,
      {
        opening: () =>
          new Promise((resolve) => {
            releaseOpening = () => resolve({ fen: undefined, moves: ['e2e4'], label: 'e4' });
          }),
        savePair: async (p) => {
          savedPairs.push(p);
        },
        saveGame: async () => undefined,
        saveEnd: async (status) => {
          savedEnds.push(status);
        },
      },
    );

    run.start();
    // stop gracefully while fill() is awaiting opening()
    run.stop(false);
    releaseOpening?.();
    await new Promise<void>((r) => {
      setTimeout(r, 10);
    });

    expect(savedPairs).toEqual([]);
    expect(state.pairs).toEqual([]);
    expect(state.live).toEqual([]);
    expect(savedEnds).toEqual(['stopped']);
  });

  it('stops, counting no game, when a game cannot be saved', async () => {
    const savedEnds: string[] = [];
    const state = stateOf(baseConfig, [], []);
    const tc = parseControl('10+0.1');
    if (!tc) throw new Error('control');
    // with no Worker in Node, each game ends at its start as a forfeit, which is then saved
    const run = new Run(
      baseConfig,
      [
        { id: 'a', name: 'a', workerUrl: 'about:blank' },
        { id: 'b', name: 'b', workerUrl: 'about:blank' },
      ],
      tc,
      state,
      {
        opening: async () => undefined,
        savePair: async () => undefined,
        saveGame: async () => {
          throw new Error('quota exceeded');
        },
        saveEnd: async (status) => {
          savedEnds.push(status);
        },
      },
    );

    run.start();
    await new Promise<void>((r) => {
      setTimeout(r, 20);
    });

    expect(state.status).toBe('stopped');
    expect(state.error).toBe('quota exceeded');
    expect(savedEnds).toEqual(['stopped']);
    expect(state.games).toEqual([]);
  });

  it('retries once when an engine stalls on startup, then plays out the game', async () => {
    const cfg: TournamentConfig = {
      ...baseConfig,
      format: { kind: 'match', pairs: 1, sprt: null },
      book: '',
      paired: false,
    };
    const tc = parseControl('10+0.1');
    if (!tc) throw new Error('control');
    const state = stateOf(cfg, [], []);
    const resolvedUrls: string[] = [];
    const terminated: number[] = [];
    // Fool's mate in 4 plies so the game ends cleanly once both sides start
    const moves = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
    let moveIdx = 0;
    let calls = 0;
    let doneResolve: (() => void) | undefined;
    const finished = new Promise<void>((r) => {
      doneResolve = r;
    });

    const run = new Run(
      cfg,
      [
        { id: 'a', name: 'Engine A', workerUrl: 'http://raw/a' },
        { id: 'b', name: 'Engine B', workerUrl: 'http://raw/b' },
      ],
      tc,
      state,
      {
        opening: async () => undefined,
        workerUrl: async (e) => {
          const url = `blob:cached/${e.id}`;
          resolvedUrls.push(url);
          return url;
        },
        startTimeoutMs: 25,
        createEngine: (): RunnerEngine => {
          const id = ++calls;
          // First attempt for White hangs forever in identify()
          if (id === 1) {
            return {
              identify: () =>
                new Promise(() => {
                  // intentionally never resolves to simulate a hung startup
                }),
              send: () => undefined,
              ready: async () => undefined,
              go: async () => ({ move: '0000' }),
              stop: () => undefined,
              terminate: () => {
                terminated.push(id);
              },
            };
          }
          return {
            identify: async () => ({ name: 'ok', author: '', options: [] }),
            send: () => undefined,
            ready: async () => undefined,
            go: async () => ({ move: moves[moveIdx++] ?? '0000' }),
            stop: () => undefined,
            terminate: () => {
              terminated.push(id);
            },
          };
        },
        savePair: async () => undefined,
        saveGame: async () => undefined,
        saveEnd: async () => {
          doneResolve?.();
        },
      },
    );

    run.start();
    await finished;

    expect(calls).toBe(3);
    expect(terminated).toContain(1);
    expect(resolvedUrls).toEqual(['blob:cached/a', 'blob:cached/a', 'blob:cached/b']);
    expect(state.status).toBe('done');
    expect(state.games).toHaveLength(1);
    expect(state.games[0]?.result).toBe('0-1');
    expect(state.games[0]?.reason).toBe('checkmate');
    // the game's duration counts from its engines' start, so it holds the 25 ms start that hung
    expect(state.games[0]?.ms).toBeGreaterThanOrEqual(20);
  });

  it('forfeits the stalled side after one retry instead of hanging live forever', async () => {
    const cfg: TournamentConfig = {
      ...baseConfig,
      format: { kind: 'match', pairs: 1, sprt: null },
      book: '',
      paired: false,
    };
    const tc = parseControl('10+0.1');
    if (!tc) throw new Error('control');
    const state = stateOf(cfg, [], []);
    let blackAttempts = 0;
    let terminated = 0;
    let doneResolve: (() => void) | undefined;
    const finished = new Promise<void>((r) => {
      doneResolve = r;
    });

    const run = new Run(
      cfg,
      [
        { id: 'a', name: 'Engine A', workerUrl: 'blob:a' },
        { id: 'b', name: 'Engine B', workerUrl: 'blob:b' },
      ],
      tc,
      state,
      {
        opening: async () => undefined,
        startTimeoutMs: 20,
        createEngine: (url): RunnerEngine => {
          if (url === 'blob:b') {
            blackAttempts++;
            // Both Black attempts hang in ready()
            return {
              identify: async () => ({ name: 'b', author: '', options: [] }),
              send: () => undefined,
              ready: () =>
                new Promise(() => {
                  // intentionally never resolves to simulate a hung ready()
                }),
              go: async () => ({ move: '0000' }),
              stop: () => undefined,
              terminate: () => {
                terminated++;
              },
            };
          }
          return {
            identify: async () => ({ name: 'a', author: '', options: [] }),
            send: () => undefined,
            ready: async () => undefined,
            go: async () => ({ move: 'e2e4' }),
            stop: () => undefined,
            terminate: () => {
              terminated++;
            },
          };
        },
        savePair: async () => undefined,
        saveGame: async () => undefined,
        saveEnd: async () => {
          doneResolve?.();
        },
      },
    );

    run.start();
    await finished;

    expect(blackAttempts).toBe(2);
    expect(terminated).toBe(3);
    expect(state.status).toBe('done');
    expect(state.live).toEqual([]);
    expect(state.games).toHaveLength(1);
    expect(state.games[0]?.result).toBe('1-0');
    expect(problemOf(state.games[0]?.reason ?? '')).toBe('failed');
  });
});

describe('a run under its rules', () => {
  // the castle c1b1 (king takes the b1 rook, king stays on c1) is White's one mate
  const castleMate = '8/1b6/8/3k4/4R3/2R3N1/5P2/1RK5 w B - 0 1';

  async function playOne(rules: TournamentConfig['rules'], fen: string | undefined, move: string) {
    const sent: string[] = [];
    const pgns: string[] = [];
    let done: (() => void) | undefined;
    const finished = new Promise<void>((r) => {
      done = r;
    });
    const config: TournamentConfig = {
      id: 'rules',
      name: 'Rules',
      created: '2026-01-01T00:00:00.000Z',
      format: { kind: 'match', pairs: 1, sprt: null },
      entrants: ['a', 'b'],
      control: '200k nodes',
      book: '',
      rules,
      adjudication: null,
      concurrency: 1,
      paired: false,
      seed: 1,
    };
    const tc = parseControl('200k nodes');
    if (!tc) throw new Error('control');
    const run = new Run(
      config,
      [
        { id: 'a', name: 'a', workerUrl: 'blob:a' },
        { id: 'b', name: 'b', workerUrl: 'blob:b' },
      ],
      tc,
      stateOf(config, [], []),
      {
        opening: async () => ({ fen, moves: [], label: '' }),
        createEngine: (url): RunnerEngine => ({
          identify: async () => ({ name: url, author: '', options: [] }),
          send: (line) => {
            if (url === 'blob:a') sent.push(line);
          },
          ready: async () => undefined,
          go: async (position) => {
            if (url === 'blob:a') sent.push(`position ${position}`);
            return { move };
          },
          stop: () => undefined,
          terminate: () => undefined,
        }),
        savePair: async () => undefined,
        saveGame: async (_record, pgn) => {
          pgns.push(pgn);
        },
        saveEnd: async () => {
          done?.();
        },
      },
    );
    run.start();
    await finished;
    return { sent, pgn: pgns[0] ?? '' };
  }

  it('turns on UCI_Chess960 before ucinewgame and sends the start in Shredder-FEN', async () => {
    const { sent, pgn } = await playOne('chess960', castleMate, 'c1b1');
    expect(sent.slice(0, 3)).toEqual([
      'setoption name UCI_Chess960 value true',
      'ucinewgame',
      `position fen ${castleMate}`,
    ]);
    expect(pgn).toContain('[Variant "Chess960"]');
    expect(pgn).toContain('O-O-O#');
  });

  it('sends a standard game as before: no UCI_Chess960, the start as startpos', async () => {
    const { sent, pgn } = await playOne('standard', undefined, '0000');
    expect(sent.slice(0, 2)).toEqual(['ucinewgame', 'position startpos']);
    expect(sent.some((l) => l.includes('UCI_Chess960'))).toBe(false);
    expect(pgn).not.toContain('Variant');
  });
});
