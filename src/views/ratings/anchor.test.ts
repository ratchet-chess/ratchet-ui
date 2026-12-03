import { describe, expect, it } from 'vitest';
import type { ServedEngine } from '../../engine/manifest.ts';
import {
  ANCHOR_960_RATING,
  ANCHOR_NAME,
  ANCHOR_RATING,
  type RatingList,
  type Row,
} from '../../ratings/list.ts';
import {
  ANCHOR_LIMIT,
  anchorFooterText,
  anchorOptions,
  anchorSetSummary,
  autoAnchorSet,
  pickAnchor,
  suggestedAnchorRating,
} from './anchor.ts';

function row(name: string, overrides: Partial<Row> = {}): Row {
  return {
    name,
    elo: 0,
    error: 20,
    model: false,
    bound: null,
    games: 100,
    wins: 40,
    draws: 20,
    losses: 40,
    forfeits: 0,
    score: 0.5,
    opponents: 0,
    los: null,
    pool: 0,
    anchor: false,
    ...overrides,
  };
}

function listOf(rows: Row[], anchored: boolean): RatingList {
  return {
    rows,
    records: [],
    games: rows.reduce((t, r) => t + r.games, 0) / 2,
    pools: new Set(rows.map((r) => r.pool)).size,
    anchored,
  };
}

describe('anchorOptions', () => {
  it('lists None first, stockfish-10 next when present, then others by games played', () => {
    const rows = [
      row('beta', { games: 50 }),
      row('alpha', { games: 200 }),
      row(ANCHOR_NAME, { games: 10 }),
      row('gamma', { games: 200 }),
    ];
    const res = anchorOptions(rows, '', ANCHOR_NAME);
    expect(res.hits.map((o) => o.name)).toEqual([null, ANCHOR_NAME, 'alpha', 'gamma', 'beta']);
    expect(res.hits[1]?.isDefault).toBe(true);
    expect(res.truncated).toBe(false);
  });

  it('omits stockfish-10 when not in the filtered games', () => {
    const rows = [row('Komodo 14', { games: 400 }), row('Stockfish 10 64 POPCNT', { games: 800 })];
    const res = anchorOptions(rows, '', ANCHOR_NAME);
    expect(res.hits.map((o) => o.name)).toEqual([null, 'Stockfish 10 64 POPCNT', 'Komodo 14']);
  });

  it('filters by query, matching None on average or none', () => {
    const rows = [row('stockfish-10', { games: 100 }), row('stash-37.0', { games: 200 })];
    expect(anchorOptions(rows, 'stash', ANCHOR_NAME).hits.map((o) => o.name)).toEqual([
      'stash-37.0',
    ]);
    expect(anchorOptions(rows, 'average', ANCHOR_NAME).hits.map((o) => o.name)).toEqual([null]);
  });

  it('caps visible items for 100+ engines while keeping the selected engine visible', () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(`eng-${i}`, { games: 120 - i }));
    const res = anchorOptions(rows, '', 'eng-119');
    expect(res.truncated).toBe(true);
    expect(res.matchedEngines).toBe(120);
    expect(res.hits).toHaveLength(ANCHOR_LIMIT);
    expect(res.hits[0]?.name).toBeNull();
    expect(res.hits.some((o) => o.name === 'eng-119')).toBe(true);
  });
});

describe('pickAnchor', () => {
  it('clears name and rating for None', () => {
    const list = listOf([row(ANCHOR_NAME, { elo: ANCHOR_RATING, anchor: true })], true);
    expect(pickAnchor(list, null)).toEqual({ name: null, rating: null, needsRating: false });
  });

  it('restores the default CCRL rating when switching back to stockfish-10', () => {
    const list = listOf(
      [row('stash-37.0', { elo: 3400, anchor: true }), row(ANCHOR_NAME, { elo: 3512 })],
      true,
    );
    expect(pickAnchor(list, ANCHOR_NAME)).toEqual({
      name: ANCHOR_NAME,
      rating: ANCHOR_RATING,
      needsRating: false,
    });
    expect(pickAnchor(list, ANCHOR_NAME, 'chess960').rating).toBe(ANCHOR_960_RATING);
  });

  it('preserves the scale when switching within an anchored pool', () => {
    const list = listOf(
      [row(ANCHOR_NAME, { elo: ANCHOR_RATING, anchor: true }), row('stash-37.0', { elo: 3397.6 })],
      true,
    );
    expect(pickAnchor(list, 'stash-37.0')).toEqual({
      name: 'stash-37.0',
      rating: 3398,
      needsRating: false,
    });
  });

  it('starts at 0 and requests focus when picking an engine in an unanchored pool', () => {
    const list = listOf(
      [
        row(ANCHOR_NAME, { elo: ANCHOR_RATING, pool: 0, anchor: true }),
        row('Stockfish 10 64 POPCNT', { elo: 148, pool: 1 }),
      ],
      true,
    );
    expect(pickAnchor(list, 'Stockfish 10 64 POPCNT')).toEqual({
      name: 'Stockfish 10 64 POPCNT',
      rating: 0,
      needsRating: true,
    });

    const unanchored = listOf([row('Stockfish 10 64 POPCNT', { elo: 148, pool: 0 })], false);
    expect(pickAnchor(unanchored, 'Stockfish 10 64 POPCNT')).toEqual({
      name: 'Stockfish 10 64 POPCNT',
      rating: 0,
      needsRating: true,
    });
  });
});

function engine(id: string, elo?: number): ServedEngine {
  return {
    id,
    name: id,
    version: '1.0',
    wasm: `${id}.wasm`,
    bytes: 1000,
    sha256: 'abc',
    source: 'local',
    license: null,
    ...(elo !== undefined
      ? {
          meta: {
            kind: 'adapted' as const,
            buildBasis: 'adapted-from-code' as const,
            date: '2026-01-01',
            year: 2026,
            originalAuthors: [],
            sources: [],
            blurb: '',
            features: [],
            ratings: [{ label: 'CCRL', elo, error: 20, protocol: '2m+1' }],
          },
        }
      : {}),
  };
}

describe('anchor set helpers', () => {
  it('auto-fills evenly spaced engines from metadata ratings and falls back to anchored Elos', () => {
    const engines = [
      engine('e1', 1800),
      engine('e2', 2100),
      engine('e3', 2400),
      engine('e4', 2700),
      engine('e5', 3000),
    ];
    const list = listOf(
      engines.map((e, k) => row(e.id, { elo: 1800 + k * 300, pool: 0 })),
      true,
    );
    expect(autoAnchorSet(list, engines, 3)).toEqual([
      { name: 'e5', rating: 3000 },
      { name: 'e3', rating: 2400 },
      { name: 'e1', rating: 1800 },
    ]);

    // no metadata ratings: falls back to pool-0 anchored Elos
    const bare = engines.map((e) => engine(e.id));
    expect(autoAnchorSet(list, bare, 3)).toEqual([
      { name: 'e5', rating: 3000 },
      { name: 'e3', rating: 2400 },
      { name: 'e1', rating: 1800 },
    ]);
  });

  it('suggests metadata rating first, then pool-0 Elo, else 2000', () => {
    const list = listOf(
      [row('alpha', { elo: 2642.4, pool: 0 }), row('beta', { elo: 120, pool: 1 })],
      true,
    );
    expect(suggestedAnchorRating(list, [engine('alpha', 2710)], 'alpha')).toBe(2710);
    expect(suggestedAnchorRating(list, [], 'alpha')).toBe(2642);
    expect(suggestedAnchorRating(list, [], 'beta')).toBe(2000);
    expect(suggestedAnchorRating(list, [], ANCHOR_NAME)).toBe(ANCHOR_RATING);
    // metadata rates standard chess: Chess960 takes only the default's FRC rating
    expect(suggestedAnchorRating(list, [engine('alpha', 2710)], 'alpha', 'chess960')).toBe(2642);
    expect(suggestedAnchorRating(list, [], ANCHOR_NAME, 'chess960')).toBe(ANCHOR_960_RATING);
  });

  it('summarizes active anchors and their mean reference rating', () => {
    const list = listOf(
      [
        row('a', { anchor: true, elo: 3000 }),
        row('b', { anchor: true, elo: 2600 }),
        row('c', { anchor: false, pool: 1 }),
      ],
      true,
    );
    const summary = anchorSetSummary(
      [
        { name: 'a', rating: 3010 },
        { name: 'b', rating: 2590 },
        { name: 'c', rating: 2200 },
        { name: 'missing', rating: 2000 },
      ],
      list,
    );
    expect(summary.active.map((x) => x.name)).toEqual(['a', 'b']);
    expect(summary.mean).toBe(2800);
  });

  it('falls back to the single largest pool in autoAnchorSet without merging disconnected pools', () => {
    const engines = [
      engine('p0-a', 3100),
      engine('p1-a', 2400),
      engine('p1-b', 2200),
      engine('p1-c', 2000),
      engine('p2-a', 1900),
      engine('p2-b', 1700),
    ];
    // pool 0 has only 1 non-bound row; pool 1 has 3; pool 2 has 2
    const list = listOf(
      [
        row('p0-a', { pool: 0 }),
        row('p0-swept', { pool: 0, bound: 'floor' }),
        row('p1-a', { pool: 1 }),
        row('p1-b', { pool: 1 }),
        row('p1-c', { pool: 1 }),
        row('p2-a', { pool: 2 }),
        row('p2-b', { pool: 2 }),
      ],
      false,
    );
    expect(autoAnchorSet(list, engines, 8).map((a) => a.name)).toEqual(['p1-a', 'p1-b', 'p1-c']);
  });

  it('formats anchorFooterText using only active pool-0 anchors', () => {
    const list = listOf(
      [
        row('a', { anchor: true, elo: 3000, pool: 0 }),
        row('b', { anchor: true, elo: 2600, pool: 0 }),
        row('c', { anchor: false, elo: 0, pool: 1 }),
      ],
      true,
    );
    // partial active set averages only active anchors (3010 and 2590 -> 2800), ignoring pool-1 c
    expect(
      anchorFooterText(
        [
          { name: 'a', rating: 3010 },
          { name: 'b', rating: 2590 },
          { name: 'c', rating: 1500 },
        ],
        list,
      ),
    ).toBe('2/3 anchors · mean held at 2,800');
    expect(
      anchorFooterText(
        [
          { name: 'a', rating: 3010 },
          { name: 'b', rating: 2590 },
        ],
        list,
      ),
    ).toBe('2 anchors · mean held at 2,800');
    expect(
      anchorFooterText(
        [
          { name: 'a', rating: 3010 },
          { name: 'c', rating: 1500 },
        ],
        list,
      ),
    ).toBe('a held at 3,010 (1/2 anchors active)');
    expect(anchorFooterText([{ name: 'a', rating: 3010 }], list)).toBe('a held at 3,010');
    expect(anchorFooterText([{ name: 'missing', rating: 3000 }], listOf([], false))).toBe(
      'missing not in these games · ratings average 0',
    );
    expect(
      anchorFooterText(
        [
          { name: 'm1', rating: 3000 },
          { name: 'm2', rating: 2500 },
        ],
        listOf([], false),
      ),
    ).toBe('No selected anchors in these games · ratings average 0');
    expect(anchorFooterText([], listOf([], false))).toBe('Ratings average 0');
    expect(anchorFooterText([], listOf([], false), 'missing')).toBe(
      'missing not in these games · ratings average 0',
    );
  });
});
