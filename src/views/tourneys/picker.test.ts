import { describe, expect, it } from 'vitest';
import type { EngineInspection } from '../../engine/cache.ts';
import {
  capabilityCountsOf,
  evalCountsOf,
  familiesOf,
  familyOf,
  filterEngines,
  formatEngineElo,
  kindCountsOf,
  kindsOf,
  ratingsByEngine,
  sortEngines,
  yearBoundsOf,
  type EngineFilter,
} from '../../engine/filter.ts';
import { IN_BROWSER_SOURCE, type ServedEngine } from '../../engine/manifest.ts';
import { evaluateClockProbe, evaluateNodesProbe } from '../../engine/probe.ts';
import type { RatingList, Row } from '../../ratings/list.ts';
import { autoLadder, referenceEloOf, sortFieldIds } from './picker.ts';

function makeEngine(
  id: string,
  name: string,
  opts: {
    source?: string;
    metaKind?: 'own' | 'adapted' | 'release';
    year?: number;
    historical?: boolean;
    eval?: 'hce' | 'nnue' | 'hybrid';
    nnueFeature?: boolean;
  } = {},
): ServedEngine {
  return {
    id,
    name,
    version: null,
    wasm: `${id}.wasm`,
    bytes: 1000,
    sha256: 'abc',
    source: opts.source ?? 'ratchet-chess/uci-over-wasi tag',
    license: 'MIT',
    ...(opts.metaKind
      ? {
          meta: {
            kind: opts.metaKind,
            buildBasis: 'adapted-from-code',
            ...(opts.historical !== undefined ? { historical: opts.historical } : {}),
            ...(opts.eval !== undefined ? { eval: opts.eval } : {}),
            date: `${opts.year ?? 2026}-01-01`,
            year: opts.year ?? 2026,
            originalAuthors: ['Author'],
            sources: [],
            blurb: 'blurb',
            features: opts.nnueFeature
              ? [{ key: 'NNUE', label: 'NNUE', group: 'Evaluation', implementation: 'NNUE net' }]
              : [],
          },
        }
      : {}),
  };
}

function makeRow(name: string, elo: number, overrides: Partial<Row> = {}): Row {
  return {
    name,
    elo,
    error: 18,
    model: false,
    bound: null,
    games: 100,
    wins: 50,
    draws: 30,
    losses: 20,
    forfeits: 0,
    score: 0.65,
    opponents: 2800,
    los: null,
    pool: 0,
    anchor: false,
    ...overrides,
  };
}

const emptyFilter = (overrides: Partial<EngineFilter> = {}): EngineFilter => ({
  query: '',
  familiesAll: true,
  families: new Set(),
  kinds: new Set(),
  rated: 'any',
  eloMin: '',
  eloMax: '',
  ...overrides,
});

const SF10 = makeEngine('stockfish-10', 'Stockfish', {
  metaKind: 'adapted',
  year: 2018,
  historical: true,
});
const SF11 = makeEngine('stockfish-11', 'Stockfish', {
  metaKind: 'adapted',
  year: 2020,
});
const STASH9 = makeEngine('stash-9.0.1', 'Stash', { metaKind: 'adapted', year: 2020 });
const STASH15 = makeEngine('stash-15.3', 'Stash', {
  metaKind: 'adapted',
  year: 2024,
  nnueFeature: true,
});
const RATCHET = makeEngine('ratchetHCE-0.4.0', 'RatchetHCE');
const CHESS46 = makeEngine('chess-4.6', 'Chess 4.x', { metaKind: 'release', year: 1977 });
const USER = makeEngine('my-engine-1.2', 'My Engine 1.2', { source: IN_BROWSER_SOURCE });

const ENGINES: ServedEngine[] = [SF10, SF11, STASH9, STASH15, RATCHET, CHESS46, USER];

const LIST: RatingList = {
  rows: [
    makeRow('stockfish-11', 3588, { error: 0, model: true, bound: 'floor' }),
    makeRow('stockfish-10', 3509, { error: 0, anchor: true }),
    makeRow('stash-15.3', 2630, { error: 24, model: true }),
    makeRow('ratchetHCE-0.4.0', 2645, { error: 14 }),
    makeRow('chess-4.6', 42, { error: 35, pool: 1 }),
  ],
  records: [],
  games: 200,
  pools: 2,
  anchored: true,
};

describe('familyOf and kindOf', () => {
  it('uses manifest name for served engines and stripped id for in-browser engines', () => {
    expect(familyOf(SF10)).toBe('Stockfish');
    expect(familyOf(USER)).toBe('my-engine');
    expect(familiesOf(ENGINES)).toEqual([
      ['Chess 4.x', 1],
      ['my-engine', 1],
      ['RatchetHCE', 1],
      ['Stash', 2],
      ['Stockfish', 2],
    ]);
  });

  it('infers Ratchet when build lacks meta, uploaded for user builds, and overlaps historical adapted engines', () => {
    expect(kindsOf(SF10)).toEqual(['adapted', 'historical']);
    expect(kindsOf(SF11)).toEqual(['adapted']);
    expect(kindsOf(RATCHET)).toEqual(['own']);
    expect(kindsOf(CHESS46)).toEqual(['historical']);
    expect(kindsOf(USER)).toEqual(['browser']);
    expect(kindCountsOf(ENGINES)).toEqual({ own: 1, adapted: 4, historical: 2, browser: 1 });
    expect(evalCountsOf(ENGINES)).toEqual({ hce: 5, nnue: 1, hybrid: 0 });
    expect(yearBoundsOf(ENGINES)).toEqual({ min: 1977, max: 2024 });
    expect(yearBoundsOf([RATCHET, USER])).toBeNull();
  });
});

describe('filterEngines', () => {
  const ratings = ratingsByEngine(LIST);

  it('filters by query matching id or family', () => {
    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ query: 'stash' })).map((e) => e.id),
    ).toEqual(['stash-9.0.1', 'stash-15.3']);
    expect(filterEngines(ENGINES, ratings, emptyFilter({ query: '4.x' })).map((e) => e.id)).toEqual(
      ['chess-4.6'],
    );
  });

  it('filters by explicit family set including empty selection', () => {
    expect(
      filterEngines(
        ENGINES,
        ratings,
        emptyFilter({ familiesAll: false, families: new Set(['Stash', 'RatchetHCE']) }),
      ).map((e) => e.id),
    ).toEqual(['stash-9.0.1', 'stash-15.3', 'ratchetHCE-0.4.0']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ familiesAll: false, families: new Set() })),
    ).toEqual([]);
  });

  it('filters by kind and rated status', () => {
    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ kinds: new Set(['own', 'browser']) })).map(
        (e) => e.id,
      ),
    ).toEqual(['ratchetHCE-0.4.0', 'my-engine-1.2']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ rated: 'unrated' })).map((e) => e.id),
    ).toEqual(['stash-9.0.1', 'my-engine-1.2']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ rated: 'rated' })).map((e) => e.id),
    ).toEqual(['stockfish-10', 'stockfish-11', 'stash-15.3', 'ratchetHCE-0.4.0', 'chess-4.6']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ kinds: new Set(['historical']) })).map(
        (e) => e.id,
      ),
    ).toEqual(['stockfish-10', 'chess-4.6']);
  });

  it('filters by evaluation paradigm and year range', () => {
    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ evals: new Set(['nnue']) })).map((e) => e.id),
    ).toEqual(['stash-15.3']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ evals: new Set(['hce']) })).map((e) => e.id),
    ).toEqual(['stockfish-10', 'stockfish-11', 'stash-9.0.1', 'ratchetHCE-0.4.0', 'chess-4.6']);

    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ yearMin: '1970', yearMax: '2019' })).map(
        (e) => e.id,
      ),
    ).toEqual(['stockfish-10', 'chess-4.6']);
  });

  it('hides unrated and secondary-pool engines when an Elo bound is set', () => {
    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ eloMin: '2600', eloMax: '3550' })).map(
        (e) => e.id,
      ),
    ).toEqual(['stockfish-10', 'stash-15.3', 'ratchetHCE-0.4.0']);

    // Even a bound covering +42 excludes secondary pools
    expect(
      filterEngines(ENGINES, ratings, emptyFilter({ eloMin: '0', eloMax: '5000' })).map(
        (e) => e.id,
      ),
    ).not.toContain('chess-4.6');
  });

  it('counts and filters by cached UCI capabilities', () => {
    const inspections = new Map<string, EngineInspection>([
      [
        'stockfish-10',
        {
          state: 'done',
          idName: 'Stockfish 10',
          idAuthor: 'SF',
          startMs: 50,
          options: [{ name: 'UCI_Chess960', type: 'check', defaultValue: 'false', range: '' }],
          nodesProbe: evaluateNodesProbe({ move: 'e2e4', nodes: 10_200, elapsedMs: 12 }),
          clockProbe: evaluateClockProbe({ move: 'e2e4', nps: 900_000, elapsedMs: 102 }),
          chess960Probe: { status: 'pass', detail: '' },
          error: '',
        },
      ],
      [
        'stash-9.0.1',
        {
          state: 'done',
          idName: 'Stash',
          idAuthor: 'St',
          startMs: 40,
          options: [],
          nodesProbe: evaluateNodesProbe({
            move: null,
            nodes: null,
            elapsedMs: 4000,
            timedOut: true,
          }),
          clockProbe: evaluateClockProbe({ move: 'd2d4', nps: null, elapsedMs: 105 }),
          error: '',
        },
      ],
    ]);

    expect(capabilityCountsOf(ENGINES, inspections)).toEqual({
      'go-nodes': 1,
      nps: 1,
      chess960: 1,
      inspected: 2,
    });
    expect(
      filterEngines(
        ENGINES,
        ratings,
        emptyFilter({ capabilities: new Set(['go-nodes', 'chess960']) }),
        inspections,
      ).map((e) => e.id),
    ).toEqual(['stockfish-10']);
    expect(
      filterEngines(
        ENGINES,
        ratings,
        emptyFilter({ capabilities: new Set(['inspected']) }),
        inspections,
      ).map((e) => e.id),
    ).toEqual(['stockfish-10', 'stash-9.0.1']);
  });
});

describe('sortEngines and sortFieldIds', () => {
  const ratings = ratingsByEngine(LIST);

  it('sorts names naturally ascending and descending', () => {
    const asc = sortEngines(ENGINES, ratings, { key: 'name', dir: 'asc' }).map((e) => e.id);
    expect(asc.indexOf('stash-9.0.1')).toBeLessThan(asc.indexOf('stash-15.3'));
    const desc = sortEngines(ENGINES, ratings, { key: 'name', dir: 'desc' }).map((e) => e.id);
    expect(desc.indexOf('stash-15.3')).toBeLessThan(desc.indexOf('stash-9.0.1'));
  });

  it('sorts Elo with pool 0 first, secondary pools next, and unrated at the bottom', () => {
    const highFirst = sortEngines(ENGINES, ratings, { key: 'elo', dir: 'desc' }).map((e) => e.id);
    expect(highFirst).toEqual([
      'stockfish-11',
      'stockfish-10',
      'ratchetHCE-0.4.0',
      'stash-15.3',
      'chess-4.6',
      'my-engine-1.2',
      'stash-9.0.1',
    ]);

    const lowFirst = sortFieldIds(
      ['stockfish-10', 'stash-9.0.1', 'chess-4.6', 'stash-15.3'],
      ratings,
      { key: 'elo', dir: 'asc' },
    );
    expect(lowFirst).toEqual(['stash-15.3', 'stockfish-10', 'chess-4.6', 'stash-9.0.1']);
  });
});

describe('formatEngineElo', () => {
  const ratings = ratingsByEngine(LIST);

  it('formats anchor, normal, model-interval, bounded, secondary pool, and unrated', () => {
    expect(formatEngineElo(ratings.get('stockfish-10'))).toMatchObject({
      text: '3,509',
      errorText: '',
      errorWarn: false,
      dimmed: false,
      unrated: false,
    });
    expect(formatEngineElo(ratings.get('ratchetHCE-0.4.0'))).toMatchObject({
      text: '2,645',
      errorText: '±14',
      errorWarn: false,
      dimmed: false,
    });
    expect(formatEngineElo(ratings.get('stash-15.3'))).toMatchObject({
      text: '2,630',
      errorText: '±24',
      errorWarn: true,
      dimmed: false,
    });
    expect(formatEngineElo(ratings.get('stockfish-11'))).toMatchObject({
      text: '>3,588',
      errorText: '',
      errorWarn: false,
      dimmed: false,
    });
    expect(formatEngineElo(ratings.get('chess-4.6'))).toMatchObject({
      text: '+42',
      errorText: '±35',
      dimmed: true,
      unrated: false,
    });
    expect(formatEngineElo(undefined)).toMatchObject({
      text: '—',
      errorText: '',
      unrated: true,
    });
  });
});

describe('autoLadder and referenceEloOf', () => {
  const ratings = ratingsByEngine(LIST);
  const withMeta: ServedEngine = {
    ...STASH9,
    meta: {
      kind: 'adapted',
      buildBasis: 'adapted-from-code',
      date: '2020-02-27',
      year: 2020,
      originalAuthors: ['Author'],
      sources: [],
      blurb: 'blurb',
      features: [],
      ratings: [{ label: 'CCRL Blitz', elo: 1271, error: 24, protocol: '2m+1' }],
    },
  };

  it('prefers anchored pool-0 local ratings and falls back to calibrated metadata', () => {
    expect(referenceEloOf(SF10, ratings)).toEqual({ elo: 3509, source: 'local' });
    expect(referenceEloOf(withMeta, ratings)).toEqual({ elo: 1271, source: 'meta' });
    // Bounded (floor) and secondary-pool ratings are skipped in favor of un-bounded / meta
    expect(referenceEloOf(SF11, ratings)).toBeNull();
    expect(referenceEloOf(CHESS46, ratings)).toBeNull();
  });

  it('reads no metadata under Chess960, which rates standard chess', () => {
    expect(referenceEloOf(SF10, ratings, 'chess960')).toEqual({ elo: 3509, source: 'local' });
    expect(referenceEloOf(withMeta, ratings, 'chess960')).toBeNull();
  });

  it('picks evenly spaced ascending rungs and excludes candidates', () => {
    const rungs = autoLadder(
      [SF10, withMeta, STASH15, RATCHET],
      ratings,
      new Set(['ratchetHCE-0.4.0']),
      2,
    );
    expect(rungs).toEqual([
      { id: 'stash-9.0.1', elo: 1271, source: 'meta' },
      { id: 'stockfish-10', elo: 3509, source: 'local' },
    ]);
  });
});
