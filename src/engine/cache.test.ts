import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NODES_PROBE_CAP,
  engineCapabilities,
  evaluateClockProbe,
  evaluateNodesProbe,
  hasFullInspection,
  isValidBestMove,
  loadEngineCache,
  persistEngineInspection,
  persistEngineProbe,
  persistEngineWasi,
  type EngineInspection,
  type EngineProbe,
  type WasiCheckReport,
} from './cache.ts';

const storage = new Map<string, string>();
const fakeStorage: Storage = {
  get length() {
    return storage.size;
  },
  clear: () => storage.clear(),
  getItem: (k: string) => storage.get(k) ?? null,
  key: (i: number) => [...storage.keys()][i] ?? null,
  removeItem: (k: string) => {
    storage.delete(k);
  },
  setItem: (k: string, v: string) => {
    storage.set(k, v);
  },
};

const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  if (origLocalStorageDesc) {
    Object.defineProperty(globalThis, 'localStorage', origLocalStorageDesc);
  }
});

const sampleInspection: EngineInspection = {
  state: 'done',
  idName: 'TestEngine',
  idAuthor: 'Author',
  startMs: 12,
  options: [
    { name: 'Hash', type: 'spin', defaultValue: '16', range: '1..1024', min: 1, max: 1024 },
  ],
  error: '',
};

const sampleProbe: EngineProbe = {
  state: 'done',
  suite: 'startpos',
  depth: 10,
  startMs: 15,
  rows: [
    { label: 'Startpos', state: 'done', last: null, nodes: 5000, elapsedMs: 50, best: 'e2e4' },
  ],
  error: '',
};

const sampleWasi: WasiCheckReport = {
  fileName: 'test.wasm',
  size: 1024,
  state: 'pass',
  info: {
    profile: 'polls',
    requires: [],
    threadSpawn: false,
    sharedMemory: false,
    atomics: false,
    exceptionHandling: false,
    relaxed: [],
  },
  identity: { name: 'TestEngine', author: 'Author' },
  results: [{ name: 'uci', status: 'pass', detail: 'ok' }],
  fatalError: '',
  staticNote: '',
};

describe('engine cache persistence and validation', () => {
  it('merges inspection, probe, and WASI reports without dropping sibling engines or fields', () => {
    persistEngineInspection('eng-a', 'sha-a', sampleInspection);
    persistEngineProbe('eng-a', 'sha-a', sampleProbe);
    persistEngineWasi('eng-a', 'sha-a', sampleWasi);
    persistEngineInspection('eng-b', 'sha-b', sampleInspection);

    const loaded = loadEngineCache();
    expect(loaded['eng-a']?.inspection).toEqual(sampleInspection);
    expect(loaded['eng-a']?.probe).toEqual(sampleProbe);
    expect(loaded['eng-a']?.wasi).toEqual(sampleWasi);
    expect(loaded['eng-b']?.inspection).toEqual(sampleInspection);
  });

  it('drops malformed nested options, probe rows, and WASI reports on load', () => {
    fakeStorage.setItem(
      'ratchet-ui.engine-cache',
      JSON.stringify({
        bad: {
          sha256: 'sha-bad',
          inspection: { ...sampleInspection, options: [{ name: 42 }] },
          probe: { ...sampleProbe, rows: [{ label: 'Startpos', state: 'bogus' }] },
          wasi: { ...sampleWasi, info: { profile: 'polls', requires: 'not-array' } },
        },
      }),
    );

    const loaded = loadEngineCache();
    expect(loaded.bad).toEqual({ sha256: 'sha-bad' });
  });

  it('persists and validates nodesProbe and clockProbe while preserving backward compatibility', () => {
    const full: EngineInspection = {
      ...sampleInspection,
      options: [
        ...sampleInspection.options,
        { name: 'UCI_Chess960', type: 'check', defaultValue: 'false', range: '' },
      ],
      nodesProbe: evaluateNodesProbe({ move: 'e2e4', nodes: 10_412, elapsedMs: 24 }),
      clockProbe: evaluateClockProbe({ move: 'd2d4', nps: 420_000, elapsedMs: 102 }),
    };
    persistEngineInspection('eng-full', 'sha-full', full);
    persistEngineInspection('eng-legacy', 'sha-legacy', sampleInspection);

    const loaded = loadEngineCache();
    expect(loaded['eng-full']?.inspection).toEqual(full);
    expect(loaded['eng-legacy']?.inspection).toEqual(sampleInspection);
    expect(hasFullInspection(loaded['eng-full']?.inspection)).toBe(true);
    expect(hasFullInspection(loaded['eng-legacy']?.inspection)).toBe(false);
    expect(engineCapabilities(loaded['eng-full']?.inspection)).toEqual({
      inspected: true,
      chess960: true,
      goNodes: 'pass',
      clock: 'pass',
      reportsNps: true,
    });
  });

  it('drops inspections with malformed nodesProbe or clockProbe payloads', () => {
    fakeStorage.setItem(
      'ratchet-ui.engine-cache',
      JSON.stringify({
        badProbe: {
          sha256: 'sha-1',
          inspection: { ...sampleInspection, nodesProbe: { status: 'maybe' } },
        },
      }),
    );
    expect(loadEngineCache().badProbe).toEqual({ sha256: 'sha-1' });
  });
});

describe('capability probe evaluators', () => {
  it('validates UCI bestmove syntax', () => {
    expect(isValidBestMove('e2e4')).toBe(true);
    expect(isValidBestMove('e7e8q')).toBe(true);
    expect(isValidBestMove('0000')).toBe(false);
    expect(isValidBestMove('(none)')).toBe(false);
    expect(isValidBestMove('')).toBe(false);
  });

  it('evaluates go nodes pass, timeout, invalid move, and node-cap overshoot', () => {
    expect(evaluateNodesProbe({ move: 'e2e4', nodes: 12_000, elapsedMs: 31 }).status).toBe('pass');
    expect(evaluateNodesProbe({ move: 'e2e4', nodes: null, elapsedMs: 18 }).status).toBe('pass');
    expect(
      evaluateNodesProbe({ move: 'e2e4', nodes: NODES_PROBE_CAP + 1, elapsedMs: 400 }),
    ).toMatchObject({ status: 'fail' });
    expect(
      evaluateNodesProbe({ move: null, nodes: null, elapsedMs: 4000, timedOut: true }),
    ).toMatchObject({ status: 'fail', detail: 'Timed out after 4 s' });
    expect(evaluateNodesProbe({ move: '0000', nodes: 100, elapsedMs: 5 }).status).toBe('fail');
  });

  it('evaluates timed search pass, missing nps, and failure', () => {
    expect(evaluateClockProbe({ move: 'd2d4', nps: 500_000, elapsedMs: 105 })).toMatchObject({
      status: 'pass',
      reportsNps: true,
      nps: 500_000,
    });
    expect(evaluateClockProbe({ move: 'd2d4', nps: null, elapsedMs: 105 })).toMatchObject({
      status: 'pass',
      reportsNps: false,
      nps: null,
    });
    expect(
      evaluateClockProbe({ move: null, nps: null, elapsedMs: 4000, timedOut: true }),
    ).toMatchObject({ status: 'fail', reportsNps: false });
  });
});
