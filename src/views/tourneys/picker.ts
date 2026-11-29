import { engineCapabilities, type EngineInspection } from '../../engine/cache.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import { evalTypeOf, isHistoricalMeta, type EvalType } from '../../engine/meta.ts';
import type { RatingList, Row } from '../../ratings/list.ts';
import { boundMark } from '../../ratings/report.ts';
import { IN_BROWSER_SOURCE } from '../../stores/engines.ts';
import { count, signed } from '../../ui/format.ts';

/**
 * Filtering, sorting, and Elo formatting for the tournament field picker.
 */

export type EngineKindFilter = 'own' | 'adapted' | 'historical' | 'browser';
export type EvalFilter = EvalType;
export type CapabilityFilter = 'go-nodes' | 'nps' | 'chess960' | 'inspected';
export type RatedFilter = 'any' | 'rated' | 'unrated';
export type PickerSortKey = 'name' | 'elo';

export interface PickerSort {
  key: PickerSortKey;
  dir: 'asc' | 'desc';
}

export interface PickerFilter {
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
  rated: RatedFilter;
  eloMin: string;
  eloMax: string;
}

export interface PickerRating {
  row: Row;
  anchored: boolean;
}

export interface FormattedPickerElo {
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

function matchesCapability(insp: EngineInspection | undefined, cap: CapabilityFilter): boolean {
  const c = engineCapabilities(insp);
  switch (cap) {
    case 'go-nodes':
      return c.goNodes === 'pass';
    case 'nps':
      return c.reportsNps === true;
    case 'chess960':
      return c.chess960;
    case 'inspected':
      return c.inspected;
  }
}

/** engine count per capability filter derived from cached inspections */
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

/** indexes a RatingList by engine PGN name for picker lookups */
export function ratingsByEngine(list: RatingList): Map<string, PickerRating> {
  const map = new Map<string, PickerRating>();
  for (const row of list.rows) map.set(row.name, { row, anchored: list.anchored });
  return map;
}

function parseBound(raw: string | number): number | null {
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** filters `engines` by name, family, kind, eval, year, capabilities, rated status, and Elo range */
export function filterEngines(
  engines: readonly ServedEngine[],
  ratings: ReadonlyMap<string, PickerRating>,
  filter: PickerFilter,
  inspections?: ReadonlyMap<string, EngineInspection>,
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

  return engines.filter((e) => {
    if (q && !e.id.toLowerCase().includes(q) && !familyOf(e).toLowerCase().includes(q))
      return false;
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

function compareName(a: string, b: string, dir: PickerSort['dir']): number {
  const d = a.localeCompare(b, 'en', { numeric: true });
  return dir === 'asc' ? d : -d;
}

/** compares two engine ids by name or Elo (pool 0 first, secondary pools next, unrated last) */
export function compareEngineIds(
  a: string,
  b: string,
  ratings: ReadonlyMap<string, PickerRating>,
  sort: PickerSort,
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

/** returns `engines` sorted by `sort` */
export function sortEngines(
  engines: readonly ServedEngine[],
  ratings: ReadonlyMap<string, PickerRating>,
  sort: PickerSort,
): ServedEngine[] {
  return engines.toSorted((a, b) => compareEngineIds(a.id, b.id, ratings, sort));
}

/** returns field engine ids sorted once by `sort` */
export function sortFieldIds(
  ids: readonly string[],
  ratings: ReadonlyMap<string, PickerRating>,
  sort: PickerSort,
): string[] {
  return ids.toSorted((a, b) => compareEngineIds(a, b, ratings, sort));
}

/** formats an engine's rating for the picker, matching RatingTable without game counts */
export function formatPickerElo(rating: PickerRating | undefined): FormattedPickerElo {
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

/** One rated engine entry for a Placement ladder, sorted ascending by Elo. */
export interface LadderRung {
  id: string;
  elo: number;
  source: 'local' | 'meta' | 'custom';
}

/** Best available reference Elo for an engine: local pool-0 rating first, else calibrated metadata. */
export function referenceEloOf(
  engine: ServedEngine,
  ratings: ReadonlyMap<string, PickerRating>,
): { elo: number; source: 'local' | 'meta' } | null {
  const local = ratings.get(engine.id);
  if (local?.row.pool === 0 && local.anchored && !local.row.bound) {
    return { elo: Math.round(local.row.elo), source: 'local' };
  }
  const meta = engine.meta?.ratings?.find((r) => Number.isFinite(r.elo));
  if (meta) return { elo: Math.round(meta.elo), source: 'meta' };
  return null;
}

/**
 * Selects up to `maxRungs` evenly spaced rated ladder engines (ascending by Elo), excluding
 * `exclude` (typically the candidates being placed).
 */
export function autoLadder(
  engines: readonly ServedEngine[],
  ratings: ReadonlyMap<string, PickerRating>,
  exclude: ReadonlySet<string>,
  maxRungs = 12,
): LadderRung[] {
  const all: LadderRung[] = [];
  for (const e of engines) {
    if (exclude.has(e.id)) continue;
    const ref = referenceEloOf(e, ratings);
    if (ref) all.push({ id: e.id, elo: ref.elo, source: ref.source });
  }
  all.sort((a, b) => (a.elo !== b.elo ? a.elo - b.elo : a.id.localeCompare(b.id)));
  if (all.length <= maxRungs || maxRungs < 2) return all;
  const picked: LadderRung[] = [];
  const used = new Set<number>();
  for (let k = 0; k < maxRungs; k++) {
    const idx = Math.round((k * (all.length - 1)) / (maxRungs - 1));
    if (!used.has(idx) && all[idx]) {
      used.add(idx);
      picked.push(all[idx]);
    }
  }
  return picked;
}
