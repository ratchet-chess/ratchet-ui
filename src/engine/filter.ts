import { engineCapabilities, type EngineInspection } from './cache.ts';
import { IN_BROWSER_SOURCE, type ServedEngine } from './manifest.ts';
import { evalTypeOf, isHistoricalMeta, type EvalType } from './meta.ts';
import type { RatingList, Row } from '../ratings/list.ts';
import { boundMark } from '../ratings/report.ts';
import { count, signed } from '../ui/format.ts';

/**
 * Shared filtering, sorting, and rating helpers for engine lists in Engines and Tourneys.
 */

export type EngineKindFilter = 'own' | 'adapted' | 'historical' | 'browser';
export type EvalFilter = EvalType;
export type CapabilityFilter = 'go-nodes' | 'nps' | 'chess960' | 'inspected';
export type LibraryFilter = 'any' | 'downloaded' | 'not-downloaded';
export type RatedFilter = 'any' | 'rated' | 'unrated';
export type EngineSortKey = 'name' | 'elo' | 'size' | 'year';

export interface EngineSort {
  key: EngineSortKey;
  dir: 'asc' | 'desc';
}

export interface EngineFilter {
  query: string;
  /** true selects every family; false filters to `families` */
  familiesAll: boolean;
  families: ReadonlySet<string>;
  /** empty selects every kind */
  kinds: ReadonlySet<EngineKindFilter>;
  /** empty ignores evaluation paradigm; non-empty requires one of the selected types */
  evals?: ReadonlySet<EvalFilter>;
  /** optional inclusive `meta.year` bounds */
  yearMin?: string;
  yearMax?: string;
  /** empty ignores capabilities; non-empty requires every selected capability */
  capabilities?: ReadonlySet<CapabilityFilter>;
  /** optional OPFS download filter (`'any'` ignores download status) */
  library?: LibraryFilter;
  rated: RatedFilter;
  eloMin: string;
  eloMax: string;
}

export interface EngineRatingLookup {
  row: Row;
  anchored: boolean;
}

export interface FormattedEngineElo {
  text: string;
  errorText: string;
  errorWarn: boolean;
  dimmed: boolean;
  unrated: boolean;
  title: string;
}

export const KIND_FILTERS: readonly { key: EngineKindFilter; label: string }[] = [
  { key: 'own', label: 'Ratchet' },
  { key: 'adapted', label: 'Adapted' },
  { key: 'historical', label: 'Historical' },
  { key: 'browser', label: 'Uploaded' },
];

export const EVAL_FILTERS: readonly { key: EvalFilter; label: string }[] = [
  { key: 'hce', label: 'HCE' },
  { key: 'nnue', label: 'NNUE' },
  { key: 'hybrid', label: 'Hybrid' },
];

export const CAPABILITY_FILTERS: readonly { key: CapabilityFilter; label: string }[] = [
  { key: 'go-nodes', label: 'Supports go nodes' },
  { key: 'nps', label: 'Reports NPS' },
  { key: 'chess960', label: 'Chess960' },
  { key: 'inspected', label: 'Inspected' },
];

export const LIBRARY_OPTIONS: readonly { value: LibraryFilter; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'downloaded', label: 'Downloaded' },
  { value: 'not-downloaded', label: 'Not downloaded' },
];

export const RATED_OPTIONS: readonly { value: RatedFilter; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'rated', label: 'Rated only' },
  { value: 'unrated', label: 'Unrated only' },
];

/** Returns a blank `EngineFilter` matching all engines. */
export function emptyEngineFilter(): EngineFilter {
  return {
    query: '',
    familiesAll: true,
    families: new Set(),
    kinds: new Set(),
    evals: new Set(),
    yearMin: '',
    yearMax: '',
    capabilities: new Set(),
    library: 'any',
    rated: 'any',
    eloMin: '',
    eloMax: '',
  };
}

function matchesCapability(insp: EngineInspection | undefined, cap: CapabilityFilter): boolean {
  const c = engineCapabilities(insp);
  switch (cap) {
    case 'go-nodes':
      return c.goNodes === 'pass';
    case 'nps':
      return c.reportsNps === true;
    case 'chess960':
      return c.chess960 === 'pass';
    case 'inspected':
      return c.inspected;
  }
}

/** engine count per capability filter derived from manifest and browser inspections */
export function capabilityCountsOf(
  engines: readonly ServedEngine[],
  inspections: ReadonlyMap<string, EngineInspection>,
): Record<CapabilityFilter, number> {
  const counts: Record<CapabilityFilter, number> = {
    'go-nodes': 0,
    nps: 0,
    chess960: 0,
    inspected: 0,
  };
  for (const e of engines) {
    const insp = inspections.get(e.id);
    for (const f of CAPABILITY_FILTERS) {
      if (matchesCapability(insp, f.key)) counts[f.key]++;
    }
  }
  return counts;
}

/** engine count per library download state (served builds only for downloaded/not-downloaded) */
export function libraryCountsOf(
  engines: readonly ServedEngine[],
  downloadedIds: ReadonlySet<string>,
): Record<LibraryFilter, number> {
  let downloaded = 0;
  let notDownloaded = 0;
  for (const e of engines) {
    if (e.source === IN_BROWSER_SOURCE) continue;
    if (downloadedIds.has(e.id)) downloaded++;
    else notDownloaded++;
  }
  return { any: engines.length, downloaded, 'not-downloaded': notDownloaded };
}

/** fallback family from an engine id without its trailing version, as `ratchet` for `ratchet-0.3.14` */
const programOf = (id: string) => id.replace(/[-_ ]v?\d[\w.]*$/, '') || id;

/** an engine's family name for grouping: manifest `name` for served builds, else stripped id */
export function familyOf(engine: ServedEngine): string {
  const name = engine.name.trim();
  return engine.source !== IN_BROWSER_SOURCE && name ? name : programOf(engine.id);
}

/** every kind bucket an engine belongs to (an adapted engine flagged `historical` matches both) */
export function kindsOf(engine: ServedEngine): EngineKindFilter[] {
  if (engine.source === IN_BROWSER_SOURCE) return ['browser'];
  if (engine.meta) {
    if (engine.meta.kind === 'release') return ['historical'];
    const base: EngineKindFilter = engine.meta.kind;
    return isHistoricalMeta(engine.meta) ? [base, 'historical'] : [base];
  }
  return [/^ratchet(?:HCE)?-/i.test(engine.id) ? 'own' : 'adapted'];
}

/** every family represented in `engines`, sorted alphabetically with its count */
export function familiesOf(engines: readonly ServedEngine[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const e of engines) {
    const f = familyOf(e);
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts].toSorted((a, b) => a[0].localeCompare(b[0]));
}

/** engine count per kind bucket */
export function kindCountsOf(engines: readonly ServedEngine[]): Record<EngineKindFilter, number> {
  const counts: Record<EngineKindFilter, number> = {
    own: 0,
    adapted: 0,
    historical: 0,
    browser: 0,
  };
  for (const e of engines) {
    for (const k of kindsOf(e)) counts[k]++;
  }
  return counts;
}

/** engine count per evaluation paradigm */
export function evalCountsOf(engines: readonly ServedEngine[]): Record<EvalFilter, number> {
  const counts: Record<EvalFilter, number> = { hce: 0, nnue: 0, hybrid: 0 };
  for (const e of engines) {
    const ev = evalTypeOf(e);
    if (ev) counts[ev]++;
  }
  return counts;
}

/** minimum and maximum `meta.year` across `engines`, or null when none carry a year */
export function yearBoundsOf(
  engines: readonly ServedEngine[],
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const e of engines) {
    const y = e.meta?.year;
    if (y === undefined) continue;
    if (y < min) min = y;
    if (y > max) max = y;
  }
  return min <= max ? { min, max } : null;
}

/** indexes a RatingList by engine PGN name for engine list lookups */
export function ratingsByEngine(list: RatingList): Map<string, EngineRatingLookup> {
  const map = new Map<string, EngineRatingLookup>();
  for (const row of list.rows) map.set(row.name, { row, anchored: list.anchored });
  return map;
}

function parseBound(raw: string | number): number | null {
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function matchesQuery(e: ServedEngine, q: string): boolean {
  if (
    e.id.toLowerCase().includes(q) ||
    e.name.toLowerCase().includes(q) ||
    familyOf(e).toLowerCase().includes(q) ||
    e.source.toLowerCase().includes(q) ||
    (e.source === IN_BROWSER_SOURCE && 'uploaded'.includes(q)) ||
    (e.license?.toLowerCase().includes(q) ?? false) ||
    (evalTypeOf(e)?.includes(q) ?? false)
  ) {
    return true;
  }
  const m = e.meta;
  if (!m) return false;
  return (
    String(m.year).includes(q) ||
    m.kind.includes(q) ||
    (isHistoricalMeta(m) && 'historical'.includes(q)) ||
    m.originalAuthors.some((a) => a.toLowerCase().includes(q)) ||
    m.features.some((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q))
  );
}

/** filters `engines` by search text, family, kind, eval, year, capabilities, library state, rated status, and Elo range */
export function filterEngines(
  engines: readonly ServedEngine[],
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  filter: EngineFilter,
  inspections?: ReadonlyMap<string, EngineInspection>,
  downloadedIds?: ReadonlySet<string>,
): ServedEngine[] {
  const q = filter.query.trim().toLowerCase();
  const min = parseBound(filter.eloMin);
  const max = parseBound(filter.eloMax);
  const hasEloBound = min !== null || max !== null;
  const yearMin = parseBound(filter.yearMin ?? '');
  const yearMax = parseBound(filter.yearMax ?? '');
  const hasYearBound = yearMin !== null || yearMax !== null;
  const evals = filter.evals;
  const caps = filter.capabilities;
  const library = filter.library ?? 'any';

  return engines.filter((e) => {
    if (q && !matchesQuery(e, q)) return false;
    if (!filter.familiesAll && !filter.families.has(familyOf(e))) return false;
    if (filter.kinds.size > 0 && !kindsOf(e).some((k) => filter.kinds.has(k))) return false;
    if (evals && evals.size > 0) {
      const ev = evalTypeOf(e);
      if (!ev || !evals.has(ev)) return false;
    }
    if (hasYearBound) {
      const y = e.meta?.year;
      if (y === undefined) return false;
      if (yearMin !== null && y < yearMin) return false;
      if (yearMax !== null && y > yearMax) return false;
    }
    if (caps && caps.size > 0) {
      const insp = inspections?.get(e.id);
      for (const cap of caps) {
        if (!matchesCapability(insp, cap)) return false;
      }
    }
    if (library !== 'any' && downloadedIds) {
      if (e.source === IN_BROWSER_SOURCE) return false;
      const isDl = downloadedIds.has(e.id);
      if (library === 'downloaded' && !isDl) return false;
      if (library === 'not-downloaded' && isDl) return false;
    }
    const rating = ratings.get(e.id);
    if (filter.rated === 'rated' && !rating) return false;
    if (filter.rated === 'unrated' && rating) return false;
    if (hasEloBound) {
      // an Elo bound hides unrated engines and secondary pools whose scale averages 0
      if (rating?.row.pool !== 0) return false;
      if (min !== null && rating.row.elo < min) return false;
      if (max !== null && rating.row.elo > max) return false;
    }
    return true;
  });
}

function compareName(a: string, b: string, dir: EngineSort['dir']): number {
  const d = a.localeCompare(b, 'en', { numeric: true });
  return dir === 'asc' ? d : -d;
}

/** compares two engine ids by name or Elo (pool 0 first, secondary pools next, unrated last) */
export function compareEngineIds(
  a: string,
  b: string,
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  sort: { key: 'name' | 'elo'; dir: 'asc' | 'desc' },
): number {
  if (sort.key === 'name') return compareName(a, b, sort.dir);
  const ra = ratings.get(a);
  const rb = ratings.get(b);
  if (Boolean(ra) !== Boolean(rb)) return ra ? -1 : 1;
  if (!ra || !rb) return compareName(a, b, 'asc');
  if (ra.row.pool !== rb.row.pool) return ra.row.pool - rb.row.pool;
  const d = sort.dir === 'desc' ? rb.row.elo - ra.row.elo : ra.row.elo - rb.row.elo;
  return d !== 0 ? d : compareName(a, b, 'asc');
}

/** returns `engines` sorted by `sort` (missing values sort last, ties broken by natural id) */
export function sortEngines(
  engines: readonly ServedEngine[],
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  sort: EngineSort,
): ServedEngine[] {
  return engines.toSorted((a, b) => {
    if (sort.key === 'name' || sort.key === 'elo') {
      return compareEngineIds(a.id, b.id, ratings, { key: sort.key, dir: sort.dir });
    }
    const va = sort.key === 'size' ? a.bytes : (a.meta?.year ?? null);
    const vb = sort.key === 'size' ? b.bytes : (b.meta?.year ?? null);
    if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
    if (va === null || vb === null) return compareName(a.id, b.id, 'asc');
    const d = sort.dir === 'desc' ? vb - va : va - vb;
    return d !== 0 ? d : compareName(a.id, b.id, 'asc');
  });
}

/** formats an engine's rating for compact lists, matching RatingTable without game counts */
export function formatEngineElo(rating: EngineRatingLookup | undefined): FormattedEngineElo {
  if (!rating) {
    return {
      text: '—',
      errorText: '',
      errorWarn: false,
      dimmed: false,
      unrated: true,
      title: 'No rated games',
    };
  }
  const { row, anchored } = rating;
  const mark = boundMark(row);
  const num = anchored && row.pool === 0 ? count(Math.round(row.elo)) : signed(row.elo, 0);
  const text = `${mark}${num}`;
  const errorText =
    row.bound || (row.anchor && row.error === 0) ? '' : `±${count(Math.round(row.error))}`;
  const errorWarn = row.model && !row.bound && !(row.anchor && row.error === 0);
  const dimmed = row.pool > 0;

  let title: string;
  if (dimmed) {
    title = `Separate pool (averages 0; not comparable with main pool) · ${text}${errorText ? ` ${errorText}` : ''}`;
  } else if (row.anchor) {
    title = `Anchor · ${text}`;
  } else if (row.bound) {
    title = `${row.bound === 'floor' ? 'Won' : 'Lost'} every game: no finite rating. Shown is the ${row.bound === 'floor' ? 'floor' : 'ceiling'} one draw would give`;
  } else if (row.model) {
    title = `Elo ${text} ${errorText} (too few pairs, or no spread in them: the interval is the model's)`;
  } else {
    title = `Elo ${text} ${errorText}`;
  }
  return { text, errorText, errorWarn, dimmed, unrated: false, title };
}

/** Number of active sections inside the Filters popover. */
export function activeFilterPopoverCount(filter: EngineFilter): number {
  const hasYear = (filter.yearMin ?? '').trim() !== '' || (filter.yearMax ?? '').trim() !== '';
  return (
    (filter.kinds.size > 0 ? 1 : 0) +
    ((filter.evals?.size ?? 0) > 0 ? 1 : 0) +
    (hasYear ? 1 : 0) +
    ((filter.capabilities?.size ?? 0) > 0 ? 1 : 0) +
    ((filter.library ?? 'any') !== 'any' ? 1 : 0) +
    (filter.rated !== 'any' ? 1 : 0)
  );
}

/** True when any structured filter (family, Elo, or popover section) is active. */
export function hasActiveStructuredFilters(filter: EngineFilter): boolean {
  return (
    !filter.familiesAll ||
    filter.eloMin.trim() !== '' ||
    filter.eloMax.trim() !== '' ||
    activeFilterPopoverCount(filter) > 0
  );
}
