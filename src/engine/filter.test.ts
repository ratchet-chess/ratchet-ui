import { describe, expect, it } from 'vitest';
import {
  emptyEngineFilter,
  filterEngines,
  libraryCountsOf,
  sortEngines,
  type EngineRatingLookup,
} from './filter.ts';
import { IN_BROWSER_SOURCE, type ServedEngine } from './manifest.ts';

function mk(
  id: string,
  opts: {
    name?: string;
    bytes?: number | null;
    year?: number;
    source?: string;
    authors?: string[];
  } = {},
): ServedEngine {
  return {
    id,
    name: opts.name ?? id,
    version: null,
    wasm: `${id}.wasm`,
    bytes: opts.bytes === undefined ? 1000 : opts.bytes,
    sha256: 'abc',
    source: opts.source ?? 'ratchet-chess/wasi-adapted tag',
    license: 'GPL-3.0-or-later',
    ...(opts.year !== undefined
      ? {
          meta: {
            kind: 'adapted' as const,
            buildBasis: 'adapted-from-code' as const,
            date: `${opts.year}-01-01`,
            year: opts.year,
            originalAuthors: opts.authors ?? ['Author'],
            sources: [],
            blurb: 'blurb',
            features: [],
          },
        }
      : {}),
  };
}

const NO_RATINGS = new Map<string, EngineRatingLookup>();

describe('shared engine filter and sort extensions', () => {
  const smallOld = mk('alpha-1', { bytes: 300_000, year: 2018, authors: ['Fabien Letouzey'] });
  const bigNew = mk('beta-2', { bytes: 95_000_000, year: 2026 });
  const noMeta = mk('gamma-3', { bytes: null });
  const uploaded = mk('local-4', { bytes: 500_000, source: IN_BROWSER_SOURCE });

  it('sorts by size and year with missing values last', () => {
    const list = [noMeta, smallOld, bigNew];
    expect(sortEngines(list, NO_RATINGS, { key: 'size', dir: 'desc' }).map((e) => e.id)).toEqual([
      'beta-2',
      'alpha-1',
      'gamma-3',
    ]);
    expect(sortEngines(list, NO_RATINGS, { key: 'size', dir: 'asc' }).map((e) => e.id)).toEqual([
      'alpha-1',
      'beta-2',
      'gamma-3',
    ]);
    expect(sortEngines(list, NO_RATINGS, { key: 'year', dir: 'desc' }).map((e) => e.id)).toEqual([
      'beta-2',
      'alpha-1',
      'gamma-3',
    ]);
    expect(sortEngines(list, NO_RATINGS, { key: 'year', dir: 'asc' }).map((e) => e.id)).toEqual([
      'alpha-1',
      'beta-2',
      'gamma-3',
    ]);
  });

  it('counts and filters served engines by Downloaded library state without counting Uploaded', () => {
    const all = [smallOld, bigNew, uploaded];
    const downloaded = new Set(['alpha-1']);
    expect(libraryCountsOf(all, downloaded)).toEqual({
      any: 3,
      downloaded: 1,
      'not-downloaded': 1,
    });
    expect(
      filterEngines(
        all,
        NO_RATINGS,
        { ...emptyEngineFilter(), library: 'downloaded' },
        undefined,
        downloaded,
      ).map((e) => e.id),
    ).toEqual(['alpha-1']);
    expect(
      filterEngines(
        all,
        NO_RATINGS,
        { ...emptyEngineFilter(), library: 'not-downloaded' },
        undefined,
        downloaded,
      ).map((e) => e.id),
    ).toEqual(['beta-2']);
  });

  it('matches author and uploaded keyword in text search', () => {
    const all = [smallOld, bigNew, uploaded];
    expect(
      filterEngines(all, NO_RATINGS, { ...emptyEngineFilter(), query: 'letouzey' }).map(
        (e) => e.id,
      ),
    ).toEqual(['alpha-1']);
    expect(
      filterEngines(all, NO_RATINGS, { ...emptyEngineFilter(), query: 'uploaded' }).map(
        (e) => e.id,
      ),
    ).toEqual(['local-4']);
  });
});
