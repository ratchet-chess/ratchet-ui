import { describe, expect, it } from 'vitest';
import type { BookEntry } from '../books/list.ts';
import type { DeviceCalibration } from '../engine/calibrate.ts';
import type { ServedEngine } from '../engine/manifest.ts';
import { zipStored } from '../storage/zip.ts';
import {
  buildBundleZip,
  buildSeasonBundlePack,
  readBundleZip,
  readBundlesFromZip,
  type BuildBundleInput,
} from './bundle.ts';
import type { TournamentConfig } from './format.ts';

const CONFIG: TournamentConfig = {
  id: 'wcrl-s1-d1',
  name: 'WCRL S1 Div 1',
  created: '2026-11-28T09:00:00Z',
  format: { kind: 'roundrobin', cycles: 1 },
  entrants: ['stockfish-10', 'berserk-14'],
  control: '10+0.1',
  book: '8moves_v3.pgn',
  rules: 'standard',
  adjudication: null,
  concurrency: 4,
  seed: 42,
  paired: true,
};

const ENGINES: ServedEngine[] = [
  {
    id: 'stockfish-10',
    name: 'Stockfish',
    version: '10',
    wasm: 'stockfish-10.wasm',
    bytes: 500_000,
    sha256: 'aaaa1111',
    source: 'owner/ratchet v0.3.0',
    license: 'GPL-3.0-only',
  },
  {
    id: 'berserk-14',
    name: 'Berserk',
    version: '14',
    wasm: 'berserk-14.wasm',
    bytes: 400_000,
    sha256: 'bbbb2222',
    source: 'owner/ratchet v0.3.0',
    license: 'GPL-3.0-only',
  },
];

const BOOKS: BookEntry[] = [
  {
    id: '8moves_v3.pgn',
    format: 'pgn',
    positions: 34_700,
    bytes: 2_000_000,
    url: 'https://example.invalid/8moves_v3.zip',
    zipBytes: 800_000,
    sha256: 'cccc3333',
    repo: 'official-stockfish/books',
    commit: 'deadbeef',
    license: 'CC0-1.0',
  },
];

const CAL: DeviceCalibration = {
  idle: {
    concurrency: 1,
    nps: 1_280_000,
    ratio: 1,
    nodes: 500_000,
    elapsedMs: 390,
    sha256: 'aaaa1111',
    measuredAt: '2026-11-28T08:00:00Z',
    inputMode: 'sab',
    threads: 16,
  },
  concurrent: {
    4: {
      concurrency: 4,
      nps: 1_200_000,
      ratio: 0.9375,
      nodes: 500_000,
      elapsedMs: 416,
      sha256: 'aaaa1111',
      measuredAt: '2026-11-28T08:05:00Z',
      inputMode: 'sab',
      threads: 16,
    },
  },
};

const PAIRS = `${JSON.stringify({ pair: 0, a: 0, b: 1, round: 0, opening: '' })}\n`;
const GAMES = [
  {
    pair: 0,
    game: 0,
    white: 0,
    black: 1,
    result: '1-0',
    reason: 'mate',
    plies: 72,
    wnps: 1_200_000,
    bnps: 900_000,
  },
  {
    pair: 0,
    game: 1,
    white: 1,
    black: 0,
    result: '1/2-1/2',
    reason: 'draw',
    plies: 84,
    wnps: 910_000,
    bnps: 1_180_000,
  },
]
  .map((g) => JSON.stringify(g))
  .join('\n')
  .concat('\n');
const PGN = [
  '[Event "WCRL S1 Div 1"]',
  '[White "stockfish-10"]',
  '[Black "berserk-14"]',
  '[Round "1.1"]',
  '[TimeControl "10+0.1"]',
  '[Result "1-0"]',
  '',
  '1-0',
  '',
  '[Event "WCRL S1 Div 1"]',
  '[White "berserk-14"]',
  '[Black "stockfish-10"]',
  '[Round "1.2"]',
  '[TimeControl "10+0.1"]',
  '[Result "1/2-1/2"]',
  '',
  '1/2-1/2',
  '',
].join('\n');

const baseInput = (overrides: Partial<BuildBundleInput> = {}): BuildBundleInput => ({
  config: CONFIG,
  configText: JSON.stringify(CONFIG, null, 1),
  pairsText: PAIRS,
  gamesText: GAMES,
  endText: JSON.stringify({ status: 'done', at: '2026-11-28T09:15:00Z' }),
  pgnText: PGN,
  ended: 'done',
  calibration: CAL,
  engines: ENGINES,
  books: BOOKS,
  runtime: {
    userAgent: 'TestAgent/1.0',
    hardwareConcurrency: 16,
    crossOriginIsolated: true,
    inputMode: 'sab',
  },
  submitter: 'tester-1',
  ...overrides,
});

describe('submission bundles', () => {
  it('builds a verified WCRL-eligible bundle zip and reads it back intact', async () => {
    const built = await buildBundleZip(baseInput());
    expect(built.filename).toBe('wcrl-s1-d1-bundle.zip');
    expect(built.manifest.readiness.eligible).toBe(true);
    expect(built.manifest.engines.every((e) => e.pinned)).toBe(true);
    expect(built.manifest.book?.pinned).toBe(true);

    const parsed = await readBundleZip(built.blob);
    expect(parsed.config.id).toBe('wcrl-s1-d1');
    expect(parsed.ended).toBe('done');
    expect(parsed.games).toHaveLength(2);
    expect(parsed.scanned).toHaveLength(2);
    expect(parsed.manifest.submitter).toBe('tester-1');
    expect(parsed.verifiedDrift.drops).toEqual([]);
  });

  it('detects GameRecord referee prose forfeits against the 2% fault cap', async () => {
    const forfeitGames = [
      {
        pair: 0,
        game: 0,
        white: 0,
        black: 1,
        result: '1-0',
        reason: 'black ran out of time',
        plies: 40,
      },
      {
        pair: 0,
        game: 1,
        white: 1,
        black: 0,
        result: '1/2-1/2',
        reason: 'white ran out of time, and black cannot mate',
        plies: 80,
      },
    ]
      .map((g) => JSON.stringify(g))
      .join('\n')
      .concat('\n');
    const built = await buildBundleZip(baseInput({ gamesText: forfeitGames }));
    expect(built.manifest.readiness.forfeits).toBe(1);
    expect(built.manifest.readiness.forfeitRate).toBe(0.5);
    expect(built.manifest.readiness.eligible).toBe(false);
    expect(built.manifest.readiness.checks.find((c) => c.id === 'faults')?.ok).toBe(false);
  });

  it('parses end.json status into ParsedBundle.ended and handles absent end.json', async () => {
    const stopped = await buildBundleZip(
      baseInput({
        ended: 'stopped',
        endText: JSON.stringify({ status: 'stopped', at: '2026-11-28T09:15:00Z' }),
      }),
    );
    expect((await readBundleZip(stopped.blob)).ended).toBe('stopped');

    const unfinished = await buildBundleZip(baseInput({ ended: null, endText: null }));
    expect((await readBundleZip(unfinished.blob)).ended).toBeNull();
  });

  it('includes the inner zip filename when unpacking a corrupt season pack', async () => {
    const good = await buildBundleZip(baseInput());
    const badPack = await zipStored([
      { name: 'good-bundle.zip', data: good.blob, modified: Date.now() },
      { name: 'broken-div2.zip', data: new Blob(['not a zip']), modified: Date.now() },
    ]);
    await expect(readBundlesFromZip(badPack, 'season.zip')).rejects.toThrow(/broken-div2\.zip:/);
  });

  it('flags unmet WCRL readiness checks without blocking export', async () => {
    const built = await buildBundleZip(
      baseInput({
        ended: 'stopped',
        calibration: { idle: null, concurrent: {} },
        engines: ENGINES.map((e) => ({ ...e, source: 'local' })),
        books: [],
      }),
    );
    expect(built.manifest.readiness.eligible).toBe(false);
    const failed = built.manifest.readiness.checks.filter((c) => !c.ok).map((c) => c.id);
    expect(failed).toEqual(['finished', 'calibrated', 'engines-pinned', 'book-pinned']);
  });

  it('rejects a bundle whose PGN was tampered with after manifest hashing', async () => {
    const built = await buildBundleZip(baseInput());
    const tampered = await zipStored([
      {
        name: 'manifest.json',
        data: new Blob([JSON.stringify(built.manifest)]),
        modified: Date.now(),
      },
      {
        name: 'config.json',
        data: new Blob([JSON.stringify(CONFIG, null, 1)]),
        modified: Date.now(),
      },
      { name: 'pairs.jsonl', data: new Blob([PAIRS]), modified: Date.now() },
      { name: 'games.jsonl', data: new Blob([GAMES]), modified: Date.now() },
      {
        name: 'end.json',
        data: new Blob([JSON.stringify({ status: 'done', at: '2026-11-28T09:15:00Z' })]),
        modified: Date.now(),
      },
      { name: 'games.pgn', data: new Blob([`${PGN}\n% tampered\n`]), modified: Date.now() },
    ]);
    await expect(readBundleZip(tampered)).rejects.toThrow(/games\.pgn sha256 mismatch/);
  });

  it('packs and automatically unpacks a multi-bundle season archive', async () => {
    const b1 = await buildBundleZip(baseInput());
    const b2 = await buildBundleZip({
      ...baseInput(),
      config: { ...CONFIG, id: 'wcrl-s1-d2', name: 'WCRL S1 Div 2' },
      configText: JSON.stringify({ ...CONFIG, id: 'wcrl-s1-d2', name: 'WCRL S1 Div 2' }),
    });
    const pack = await buildSeasonBundlePack([b1, b2], 'wcrl', 1);
    expect(pack.filename).toBe('wcrl-s1-bundles.zip');

    const unpacked = await readBundlesFromZip(pack.blob, pack.filename);
    expect(unpacked.map((u) => u.bundle.config.id)).toEqual(['wcrl-s1-d1', 'wcrl-s1-d2']);

    const single = await readBundlesFromZip(b1.blob, b1.filename);
    expect(single.map((u) => u.bundle.config.id)).toEqual(['wcrl-s1-d1']);
  });
});
