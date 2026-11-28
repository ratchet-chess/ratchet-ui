import { describe, expect, it } from 'vitest';
import type { BookEntry } from '../books/list.ts';
import type { DeviceCalibration } from '../engine/calibrate.ts';
import type { ServedEngine } from '../engine/manifest.ts';
import { buildBundleZip, readBundleZip, type ParsedBundle } from '../match/bundle.ts';
import type { TournamentConfig } from '../match/format.ts';
import {
  consolidateBundles,
  mergePublishedList,
  parsePublishedRatings,
  publishedListToRatingList,
} from './published.ts';

const ENGINES: ServedEngine[] = [
  {
    id: 'stockfish-10',
    name: 'Stockfish',
    version: '10',
    wasm: 'stockfish-10.wasm',
    bytes: 500_000,
    sha256: 'sha-sf10',
    source: 'owner/ratchet v0.3.0',
    license: 'GPL-3.0-only',
  },
  {
    id: 'berserk-14',
    name: 'Berserk',
    version: '14',
    wasm: 'berserk-14.wasm',
    bytes: 400_000,
    sha256: 'sha-b14',
    source: 'owner/ratchet v0.3.0',
    license: 'GPL-3.0-only',
  },
  {
    id: 'stash-37.0',
    name: 'Stash',
    version: '37.0',
    wasm: 'stash-37.0.wasm',
    bytes: 300_000,
    sha256: 'sha-s37',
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
    url: 'https://example.invalid/8moves.zip',
    zipBytes: 800_000,
    sha256: 'sha-8moves',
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
    sha256: 'sha-sf10',
    measuredAt: '2026-11-28T08:00:00Z',
    inputMode: 'sab',
    threads: 16,
  },
  concurrent: {},
};

async function makeBundle(
  id: string,
  a: string,
  b: string,
  opts: {
    pool?: 'wasi' | 'native';
    submitter?: string;
    unpinned?: boolean;
    division?: number;
  } = {},
): Promise<ParsedBundle> {
  const cfg: TournamentConfig = {
    id,
    name: id,
    created: '2026-11-28T09:00:00Z',
    format: { kind: 'match', pairs: 4, sprt: null },
    entrants: [a, b],
    control: '10+0.1',
    book: '8moves_v3.pgn',
    adjudication: null,
    concurrency: 2,
    seed: 1,
    paired: true,
    ...(opts.division !== undefined
      ? { league: { id: 'wcrl', season: 1, role: 'division' as const, division: opts.division } }
      : {}),
  };
  const pairs: string[] = [];
  const games: string[] = [];
  const pgn: string[] = [];
  let gno = 1;
  for (let p = 0; p < 4; p++) {
    pairs.push(JSON.stringify({ pair: p, a: 0, b: 1, round: 0, opening: '' }));
    const r1 = p === 0 ? '1/2-1/2' : '1-0';
    const r2 = p === 1 ? '1-0' : '1/2-1/2';
    games.push(
      JSON.stringify({
        pair: p,
        game: 0,
        white: 0,
        black: 1,
        result: r1,
        reason: 'mate',
        plies: 70,
        wnps: 1_000_000,
        bnps: 950_000,
      }),
      JSON.stringify({
        pair: p,
        game: 1,
        white: 1,
        black: 0,
        result: r2,
        reason: 'mate',
        plies: 76,
        wnps: 960_000,
        bnps: 990_000,
      }),
    );
    pgn.push(
      `[Event "${id}"]\n[White "${a}"]\n[Black "${b}"]\n[Round "1.${gno++}"]\n[TimeControl "10+0.1"]\n[Result "${r1}"]\n\n${r1}\n`,
      `[Event "${id}"]\n[White "${b}"]\n[Black "${a}"]\n[Round "1.${gno++}"]\n[TimeControl "10+0.1"]\n[Result "${r2}"]\n\n${r2}\n`,
    );
  }
  const built = await buildBundleZip({
    config: cfg,
    configText: JSON.stringify(cfg),
    pairsText: `${pairs.join('\n')}\n`,
    gamesText: `${games.join('\n')}\n`,
    endText: JSON.stringify({ status: 'done', at: '2026-11-28T09:10:00Z' }),
    pgnText: pgn.join('\n'),
    ended: 'done',
    calibration: CAL,
    engines: opts.unpinned ? ENGINES.map((e) => ({ ...e, source: 'local' })) : ENGINES,
    books: BOOKS,
    runtime: {
      userAgent: 'Test/1.0',
      hardwareConcurrency: 8,
      crossOriginIsolated: true,
      inputMode: 'sab',
    },
    pool: opts.pool ?? 'wasi',
    submitter: opts.submitter,
  });
  return readBundleZip(built.blob);
}

describe('consolidateBundles and published ratings.json', () => {
  it('consolidates eligible bundles, enforces pool and pin gates, and round-trips ratings.json', async () => {
    const b1 = await makeBundle('t1', 'stockfish-10', 'berserk-14', {
      submitter: 'alice',
      division: 0,
    });
    const b2 = await makeBundle('t2', 'berserk-14', 'stash-37.0', {
      submitter: 'bob',
      division: 1,
    });
    const wrongPool = await makeBundle('t3', 'stockfish-10', 'stash-37.0', { pool: 'native' });
    const unpinned = await makeBundle('t4', 'stockfish-10', 'stash-37.0', { unpinned: true });

    const res = consolidateBundles(
      [
        { label: 'b1.zip', bundle: b1 },
        { label: 'b2.zip', bundle: b2 },
        { label: 'dup.zip', bundle: b1 },
        { label: 'native.zip', bundle: wrongPool },
        { label: 'local.zip', bundle: unpinned },
      ],
      {
        id: 'wcrl-blitz',
        name: 'WCRL Blitz',
        pool: 'wasi',
        protocol: 'Scaled 2m+1 · WASI no TB',
        anchors: [
          { name: 'stockfish-10', rating: 3509 },
          { name: 'stash-37.0', rating: 3100 },
        ],
        allowedEngines: new Map(ENGINES.map((e) => [e.id, e.sha256])),
        allowedBooks: new Map(BOOKS.map((b) => [b.id, b.sha256])),
      },
    );

    expect(res.accepted).toEqual(['b1.zip', 'b2.zip']);
    expect(res.rejected.map((r) => r.label)).toEqual(['dup.zip', 'native.zip', 'local.zip']);
    expect(res.list.games).toBe(16);
    expect(res.list.bundles).toBe(2);
    expect(res.list.contributors).toBe(2);
    expect(res.list.anchored).toBe(true);
    expect(res.list.rows).toHaveLength(3);
    expect(res.list.records).toHaveLength(2);
    expect(res.list.divisions?.map((d) => d.name)).toEqual(['Division 1', 'Division 2']);

    const doc = mergePublishedList(null, res.list);
    const parsed = parsePublishedRatings(JSON.parse(JSON.stringify(doc)));
    expect(parsed.lists).toHaveLength(1);
    const first = parsed.lists[0];
    expect(first?.id).toBe('wcrl-blitz');
    if (!first) return;
    const asRatingList = publishedListToRatingList(first);
    expect(asRatingList.rows).toHaveLength(3);
    expect(asRatingList.records).toHaveLength(2);
  });

  it('merges separate WASI and native lists side by side in one ratings.json', async () => {
    const wasiB = await makeBundle('w1', 'stockfish-10', 'berserk-14', { pool: 'wasi' });
    const natB = await makeBundle('n1', 'stockfish-10', 'berserk-14', { pool: 'native' });
    const wasiRes = consolidateBundles([{ label: 'w1.zip', bundle: wasiB }], {
      id: 'wcrl-blitz',
      name: 'WCRL Blitz',
      pool: 'wasi',
      protocol: 'WASI',
      includeRecords: false,
    });
    const natRes = consolidateBundles([{ label: 'n1.zip', bundle: natB }], {
      id: 'cluster-53',
      name: 'Cluster 53+0.44',
      pool: 'native',
      protocol: 'Native tb6 · 8moves_v3',
    });
    const doc1 = mergePublishedList(null, wasiRes.list);
    const doc2 = mergePublishedList(doc1, natRes.list);
    expect(doc2.lists.map((l) => [l.id, l.pool])).toEqual([
      ['wcrl-blitz', 'wasi'],
      ['cluster-53', 'native'],
    ]);
    expect(doc2.lists[0]?.records).toBeUndefined();
    expect(doc2.lists[1]?.records?.length).toBeGreaterThan(0);
  });
});
