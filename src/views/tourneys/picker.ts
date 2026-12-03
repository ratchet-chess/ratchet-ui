import { compareEngineIds, type EngineRatingLookup } from '../../engine/filter.ts';
import type { Rules } from '../../chess/game.ts';
import type { ServedEngine } from '../../engine/manifest.ts';

/**
 * Tournament field sorting and Placement ladder helpers.
 */

export type PickerSortKey = 'name' | 'elo';

export interface PickerSort {
  key: PickerSortKey;
  dir: 'asc' | 'desc';
}

/** returns field engine ids sorted once by `sort` */
export function sortFieldIds(
  ids: readonly string[],
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  sort: PickerSort,
): string[] {
  return ids.toSorted((a, b) => compareEngineIds(a, b, ratings, sort));
}

/** One rated engine entry for a Placement ladder, sorted ascending by Elo. */
export interface LadderRung {
  id: string;
  elo: number;
  source: 'local' | 'meta' | 'custom';
}

/**
 * Best available reference Elo for an engine: local pool-0 rating first, else calibrated metadata.
 * Metadata rates standard chess, so under Chess960 only the local rating counts.
 */
export function referenceEloOf(
  engine: ServedEngine,
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  rules: Rules = 'standard',
): { elo: number; source: 'local' | 'meta' } | null {
  const local = ratings.get(engine.id);
  if (local?.row.pool === 0 && local.anchored && !local.row.bound) {
    return { elo: Math.round(local.row.elo), source: 'local' };
  }
  if (rules === 'chess960') return null;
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
  ratings: ReadonlyMap<string, EngineRatingLookup>,
  exclude: ReadonlySet<string>,
  maxRungs = 12,
  rules: Rules = 'standard',
): LadderRung[] {
  const all: LadderRung[] = [];
  for (const e of engines) {
    if (exclude.has(e.id)) continue;
    const ref = referenceEloOf(e, ratings, rules);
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
