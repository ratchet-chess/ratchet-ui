import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookEntry } from '../books/list.ts';
import type { DeviceCalibration } from '../engine/calibrate.ts';
import type { ServedEngine } from '../engine/manifest.ts';
import { buildBundleZip, readBundleZip, type ParsedBundle } from '../match/bundle.ts';
import type { TournamentConfig } from '../match/format.ts';
import { usePublishedRatings } from '../stores/published.ts';
import {
  consolidateBundles,
  mergePublishedList,
  parsePublishedRatings,
  publishedListToRatingList,
} from './published.ts';
import { ratingText } from './report.ts';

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
    rules: 'standard',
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

  it('rejects bundles exceeding the forfeit cap from either GameRecord prose or PGN Termination', async () => {
    const proseForfeit = await makeBundle('f-prose', 'stockfish-10', 'berserk-14');
    const firstGame = proseForfeit.games[0];
    if (!firstGame) throw new Error('expected game');
    proseForfeit.games[0] = {
      ...firstGame,
      result: '1-0',
      reason: 'berserk-14 ran out of time',
    };

    const pgnForfeit = await makeBundle('f-pgn', 'stockfish-10', 'berserk-14');
    const firstScanned = pgnForfeit.scanned[0];
    if (!firstScanned) throw new Error('expected scanned game');
    pgnForfeit.scanned[0] = { ...firstScanned, score: 1, forfeit: true };

    const res = consolidateBundles(
      [
        { label: 'prose.zip', bundle: proseForfeit },
        { label: 'pgn.zip', bundle: pgnForfeit },
      ],
      { id: 'wcrl', name: 'WCRL', pool: 'wasi', protocol: 'WASI' },
    );
    expect(res.accepted).toEqual([]);
    expect(res.rejected).toHaveLength(2);
    expect(res.rejected[0]?.reasons.some((r) => /forfeit rate/i.test(r))).toBe(true);
    expect(res.rejected[1]?.reasons.some((r) => /forfeit rate/i.test(r))).toBe(true);
  });

  it('publishes no Chess960 game, by its config or by its PGN tags', async () => {
    const byConfig = await makeBundle('c960-cfg', 'stockfish-10', 'berserk-14');
    byConfig.config = { ...byConfig.config, rules: 'chess960' };
    const byTags = await makeBundle('c960-pgn', 'stockfish-10', 'berserk-14');
    byTags.scanned = byTags.scanned.map((g) => ({ ...g, rules: 'chess960' as const }));
    const res = consolidateBundles(
      [
        { label: 'cfg.zip', bundle: byConfig },
        { label: 'pgn.zip', bundle: byTags },
      ],
      { id: 'wcrl', name: 'WCRL', pool: 'wasi', protocol: 'WASI' },
    );
    expect(res.accepted).toEqual([]);
    expect(res.rejected.map((r) => r.reasons.includes('Chess960 games are not published'))).toEqual(
      [true, true],
    );
  });

  it('recomputes readiness rather than trusting forged manifest.readiness.checks', async () => {
    const forgedFinished = await makeBundle('forged-end', 'stockfish-10', 'berserk-14');
    forgedFinished.ended = 'stopped';

    const forgedCal = await makeBundle('forged-cal', 'stockfish-10', 'berserk-14');
    forgedCal.manifest.calibration = { concurrency: null, idle: null };

    const res = consolidateBundles(
      [
        { label: 'end.zip', bundle: forgedFinished },
        { label: 'cal.zip', bundle: forgedCal },
      ],
      { id: 'wcrl', name: 'WCRL', pool: 'wasi', protocol: 'WASI' },
    );
    expect(res.accepted).toEqual([]);
    expect(res.rejected[0]?.reasons).toContain('tournament is not finished');
    expect(res.rejected[1]?.reasons).toContain('device is not calibrated');
  });

  it('verifies entrant/player coverage in manifest.engines, book id match, and cross-bundle sha256 consistency', async () => {
    const ok1 = await makeBundle('ok-1', 'stockfish-10', 'berserk-14');

    const missingEntrant = await makeBundle('miss-ent', 'stockfish-10', 'berserk-14');
    missingEntrant.manifest.engines = missingEntrant.manifest.engines.filter(
      (e) => e.id !== 'berserk-14',
    );

    const missingPlayer = await makeBundle('miss-pgn', 'stockfish-10', 'berserk-14');
    const mpFirst = missingPlayer.scanned[0];
    if (!mpFirst) throw new Error('expected scanned game');
    missingPlayer.scanned[0] = { ...mpFirst, black: 'rogue-engine' };

    const wrongBook = await makeBundle('wrong-book', 'stockfish-10', 'berserk-14');
    if (!wrongBook.manifest.book) throw new Error('expected book');
    wrongBook.manifest.book = { ...wrongBook.manifest.book, id: 'other-book.pgn' };

    const engineShaConflict = await makeBundle('eng-sha', 'stockfish-10', 'stash-37.0');
    engineShaConflict.manifest.engines = engineShaConflict.manifest.engines.map((e) =>
      e.id === 'stockfish-10' ? { ...e, sha256: 'sha-different' } : e,
    );

    const bookShaConflict = await makeBundle('book-sha', 'berserk-14', 'stash-37.0');
    if (!bookShaConflict.manifest.book) throw new Error('expected book');
    bookShaConflict.manifest.book = { ...bookShaConflict.manifest.book, sha256: 'sha-book-other' };

    const res = consolidateBundles(
      [
        { label: 'ok1.zip', bundle: ok1 },
        { label: 'miss-ent.zip', bundle: missingEntrant },
        { label: 'miss-pgn.zip', bundle: missingPlayer },
        { label: 'wrong-book.zip', bundle: wrongBook },
        { label: 'eng-sha.zip', bundle: engineShaConflict },
        { label: 'book-sha.zip', bundle: bookShaConflict },
      ],
      { id: 'wcrl', name: 'WCRL', pool: 'wasi', protocol: 'WASI' },
    );

    expect(res.accepted).toEqual(['ok1.zip']);
    expect(res.rejected.map((r) => r.label)).toEqual([
      'miss-ent.zip',
      'miss-pgn.zip',
      'wrong-book.zip',
      'eng-sha.zip',
      'book-sha.zip',
    ]);
    expect(res.rejected[0]?.reasons.some((r) => /entrants missing/i.test(r))).toBe(true);
    expect(res.rejected[1]?.reasons.some((r) => /PGN players missing/i.test(r))).toBe(true);
    expect(res.rejected[2]?.reasons.some((r) => /does not match config book/i.test(r))).toBe(true);
    expect(
      res.rejected[3]?.reasons.some((r) => /engine stockfish-10 sha256 conflicts/i.test(r)),
    ).toBe(true);
    expect(
      res.rejected[4]?.reasons.some((r) => /book 8moves_v3\.pgn sha256 conflicts/i.test(r)),
    ).toBe(true);
  });

  it('rejects negative counts in published ratings.json and guards zero-game rows in ratingText', async () => {
    const b1 = await makeBundle('t-counts', 'stockfish-10', 'berserk-14');
    const res = consolidateBundles([{ label: 'b1.zip', bundle: b1 }], {
      id: 'wcrl',
      name: 'WCRL',
      pool: 'wasi',
      protocol: 'WASI',
    });
    const baseDoc = mergePublishedList(null, res.list);

    const badRow = structuredClone(baseDoc);
    const badRowTarget = badRow.lists[0]?.rows[0];
    if (!badRowTarget) throw new Error('expected row');
    badRowTarget.games = -1;
    expect(() => parsePublishedRatings(badRow)).toThrow(/non-negative/);

    const badForfeits = structuredClone(baseDoc);
    const badForfeitsTarget = badForfeits.lists[0]?.rows[0];
    if (!badForfeitsTarget) throw new Error('expected row');
    badForfeitsTarget.forfeits = -2;
    expect(() => parsePublishedRatings(badForfeits)).toThrow(/non-negative/);

    const badRecord = structuredClone(baseDoc);
    const badRecordTarget = badRecord.lists[0]?.records?.[0];
    if (!badRecordTarget) throw new Error('expected record');
    badRecordTarget.wins = -1;
    expect(() => parsePublishedRatings(badRecord)).toThrow(/non-negative/);

    const firstRow = res.list.rows[0];
    if (!firstRow) throw new Error('expected row');
    const zeroGamesList = publishedListToRatingList({
      ...res.list,
      rows: [{ ...firstRow, games: 0, wins: 0, draws: 0, losses: 0, score: 0 }],
    });
    expect(ratingText(zeroGamesList, ['Test'])).not.toContain('NaN');
  });
});

describe('usePublishedRatings store', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates in-flight load(), retries after transient network failure, and surfaces JSON parse errors', async () => {
    setActivePinia(createPinia());
    const store = usePublishedRatings();

    // 1. Transient failure does not lock loaded=true; concurrent calls share one fetch
    let rejectFetch!: (e: Error) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      () =>
        new Promise<Response>((_, reject) => {
          rejectFetch = reject;
        }),
    );
    const p1 = store.load();
    const p2 = store.load();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rejectFetch(new Error('offline'));
    await Promise.all([p1, p2]);
    expect(store.error).toBe('');

    // 2. Retry succeeds in reaching server, and invalid JSON payload surfaces an error
    fetchMock.mockResolvedValueOnce(
      new Response('{"schemaVersion": 99, "lists": []}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await store.load();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.error).toMatch(/Could not read published ratings\.json/);

    // 3. After completed fetch, subsequent load() is a no-op
    await store.load();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
