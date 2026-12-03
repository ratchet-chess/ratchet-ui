import type { Rules } from '../../chess/game.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import {
  ANCHOR_NAME,
  DEFAULT_ANCHOR,
  type Anchor,
  type RatingList,
  type Row,
} from '../../ratings/list.ts';
import { count } from '../../ui/format.ts';

/**
 * Ordering and rating transitions for the Ratings anchor picker: None first, the default engine
 * next when present, then the remaining engines by games played.
 */

export interface AnchorOption {
  /** engine name, or null for None (average 0) */
  name: string | null;
  label: string;
  games: number | null;
  /** true for the default anchor engine (stockfish-10) */
  isDefault: boolean;
  /** pool index from the current list; null for None */
  pool: number | null;
}

export interface AnchorOptions {
  hits: AnchorOption[];
  /** total matching engine options (excluding None) */
  matchedEngines: number;
  truncated: boolean;
}

/** maximum options shown at once; typing narrows a long list */
export const ANCHOR_LIMIT = 80;

/**
 * Builds the filtered, ordered option list for the anchor picker.
 *
 * @param rows - rows of the current filtered rating list
 * @param query - user's search text
 * @param selected - currently selected anchor engine name, or null for None
 * @returns visible options, total matching engine count, and truncation flag
 */
export function anchorOptions(
  rows: readonly Row[],
  query: string,
  selected: string | null,
): AnchorOptions {
  const q = query.trim().toLowerCase();
  const none: AnchorOption = {
    name: null,
    label: 'None (average 0)',
    games: null,
    isDefault: false,
    pool: null,
  };
  const showNone = !q || none.label.toLowerCase().includes(q);

  const defRow = rows.find((r) => r.name === ANCHOR_NAME);
  const rest = rows
    .filter((r) => r.name !== ANCHOR_NAME)
    .toSorted((a, b) => (b.games !== a.games ? b.games - a.games : a.name.localeCompare(b.name)));
  const ordered = defRow ? [defRow, ...rest] : rest;
  const matched = q ? ordered.filter((r) => r.name.toLowerCase().includes(q)) : ordered;

  const engineBudget = showNone ? ANCHOR_LIMIT - 1 : ANCHOR_LIMIT;
  let visible = matched.slice(0, engineBudget);
  if (!q && selected !== null && selected !== ANCHOR_NAME) {
    const selRow = matched.find((r) => r.name === selected);
    if (selRow && !visible.includes(selRow)) {
      visible = [...visible.slice(0, Math.max(0, engineBudget - 1)), selRow];
    }
  }

  const hits: AnchorOption[] = [];
  if (showNone) hits.push(none);
  for (const r of visible) {
    hits.push({
      name: r.name,
      label: r.name,
      games: r.games,
      isDefault: r.name === ANCHOR_NAME,
      pool: r.pool,
    });
  }
  return {
    hits,
    matchedEngines: matched.length,
    truncated: matched.length > visible.length,
  };
}

export interface PickedAnchor {
  name: string | null;
  rating: number | null;
  /** true when anchoring an engine that had no anchored scale yet, so the UI can focus the rating box */
  needsRating: boolean;
}

/**
 * Resolves the next anchor name and rating when the user picks an engine (or None):
 * - None clears both name and rating (average 0).
 * - The default engine restores its default CCRL rating for the rules.
 * - An engine already rated in an anchored pool keeps its rounded rating, preserving the scale.
 * - An engine in an unanchored pool starts at 0 and asks the UI to focus the rating input.
 *
 * @param list - current rating list before the switch
 * @param nextName - chosen engine name, or null for None
 * @param rules - the rules whose pool the anchor fixes
 * @returns next anchor name, rating, and whether the rating box should be focused
 */
export function pickAnchor(
  list: RatingList,
  nextName: string | null,
  rules: Rules = 'standard',
): PickedAnchor {
  if (nextName === null) return { name: null, rating: null, needsRating: false };
  if (nextName === ANCHOR_NAME) {
    return { name: ANCHOR_NAME, rating: DEFAULT_ANCHOR[rules].rating, needsRating: false };
  }
  const row = list.rows.find((r) => r.name === nextName);
  if (list.anchored && row?.pool === 0) {
    return { name: nextName, rating: Math.round(row.elo), needsRating: false };
  }
  return { name: nextName, rating: 0, needsRating: true };
}

/**
 * reference rating for an engine from the rules' CCRL default or engine metadata, else null;
 * metadata rates standard chess, so Chess960 reads only the default
 */
function metaRatingOf(
  name: string,
  byId: ReadonlyMap<string, ServedEngine>,
  rules: Rules,
): number | null {
  if (name === ANCHOR_NAME) return DEFAULT_ANCHOR[rules].rating;
  if (rules === 'chess960') return null;
  const r = byId.get(name)?.meta?.ratings?.find((x) => Number.isFinite(x.elo));
  return r ? Math.round(r.elo) : null;
}

/**
 * Picks a starting reference rating when adding an engine to a rigid-shift anchor set:
 * default CCRL or metadata rating first, else its current pool-0 anchored Elo, else 2000.
 */
export function suggestedAnchorRating(
  list: RatingList,
  engines: readonly ServedEngine[],
  name: string,
  rules: Rules = 'standard',
): number {
  const byId = new Map(engines.map((e) => [e.id, e]));
  const meta = metaRatingOf(name, byId, rules);
  if (meta !== null) return meta;
  const row = list.rows.find((r) => r.name === name);
  if (list.anchored && row?.pool === 0) return Math.round(row.elo);
  return 2000;
}

/** evenly picks up to `max` items from a sorted array, keeping both ends */
function sampleEvenly<T>(sorted: readonly T[], max: number): T[] {
  if (sorted.length <= max) return [...sorted];
  if (max <= 1) return sorted.slice(0, max);
  const out: T[] = [];
  const last = sorted.length - 1;
  for (let k = 0; k < max; k++) {
    const idx = Math.round((k * last) / (max - 1));
    const item = sorted[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

/**
 * Selects up to `max` evenly spaced engines from one connected pool for a rigid-shift anchor set.
 * Prefers pool 0 (falling back to the single pool with the most non-bound rows when pool 0 has
 * fewer than two) with known reference ratings (`stockfish-10` or `meta.ratings`); falls back to
 * evenly spaced pool-0 engines at their current anchored Elos when fewer than two metadata-rated
 * engines are present.
 */
export function autoAnchorSet(
  list: RatingList,
  engines: readonly ServedEngine[],
  max = 8,
  rules: Rules = 'standard',
): Anchor[] {
  const byId = new Map(engines.map((e) => [e.id, e]));
  const pool0 = list.rows.filter((r) => r.pool === 0 && r.bound === null);
  let candidates = pool0;
  if (candidates.length < 2) {
    const byPool = new Map<number, Row[]>();
    for (const r of list.rows) {
      if (r.bound !== null) continue;
      const arr = byPool.get(r.pool) ?? [];
      arr.push(r);
      byPool.set(r.pool, arr);
    }
    let largest: Row[] = [];
    for (const [, rows] of [...byPool.entries()].toSorted((a, b) => a[0] - b[0])) {
      if (rows.length > largest.length) largest = rows;
    }
    candidates = largest;
  }

  const fromMeta: Anchor[] = [];
  for (const row of candidates) {
    const elo = metaRatingOf(row.name, byId, rules);
    if (elo !== null) fromMeta.push({ name: row.name, rating: elo });
  }
  if (fromMeta.length >= 2) {
    const asc = fromMeta.toSorted((a, b) =>
      a.rating !== b.rating ? a.rating - b.rating : a.name.localeCompare(b.name),
    );
    return sampleEvenly(asc, max).toReversed();
  }
  if (list.anchored && pool0.length >= 2) {
    const asc = pool0
      .map((r): Anchor => ({ name: r.name, rating: Math.round(r.elo) }))
      .toSorted((a, b) =>
        a.rating !== b.rating ? a.rating - b.rating : a.name.localeCompare(b.name),
      );
    return sampleEvenly(asc, Math.min(max, 6)).toReversed();
  }
  return fromMeta;
}

export interface AnchorSetSummary {
  /** anchors in `set` that are active in pool 0 of `list` */
  active: Anchor[];
  /** mean reference rating of `active`, or null when none are active */
  mean: number | null;
}

/** summarizes which entries in an anchor set are active in pool 0 and their mean reference rating */
export function anchorSetSummary(set: readonly Anchor[], list: RatingList): AnchorSetSummary {
  const activeNames = new Set(list.rows.filter((r) => r.anchor).map((r) => r.name));
  const active = set.filter((a) => activeNames.has(a.name));
  if (active.length === 0) return { active: [], mean: null };
  const sum = active.reduce((t, a) => t + a.rating, 0);
  return { active, mean: sum / active.length };
}

/**
 * Formats the anchor footer summary for a local or published rating list, counting only anchors
 * active in pool 0 (`row.anchor === true`).
 */
export function anchorFooterText(
  anchors: readonly Anchor[],
  list: RatingList,
  absentName: string | null = null,
): string {
  if (anchors.length === 0) {
    return absentName
      ? `${absentName} not in these games · ratings average 0`
      : 'Ratings average 0';
  }
  const summary = anchorSetSummary(anchors, list);
  const { active } = summary;
  if (!list.anchored || active.length === 0) {
    if (anchors.length === 1 && anchors[0]) {
      return `${anchors[0].name} not in these games · ratings average 0`;
    }
    return 'No selected anchors in these games · ratings average 0';
  }
  if (active.length === 1 && active[0]) {
    const a = active[0];
    return anchors.length > 1
      ? `${a.name} held at ${count(a.rating)} (1/${count(anchors.length)} anchors active)`
      : `${a.name} held at ${count(a.rating)}`;
  }
  const mean = Math.round(summary.mean ?? 0);
  const ratio =
    active.length < anchors.length
      ? `${count(active.length)}/${count(anchors.length)} anchors`
      : `${count(active.length)} anchors`;
  return `${ratio} · mean held at ${count(mean)}`;
}
