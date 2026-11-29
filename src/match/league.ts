/**
 * Pure League -> Season -> Division engine: target-headcount slicing, family filtering, opening
 * book band rules, seam link generation (Boundary playoff / Overlap / None), Season N -> N+1
 * transitions (Promotion/relegation with newcomer cascade or Re-slice by Elo), and OPFS record
 * readers for `leagues/<id>/config.json` and `seasons.json`.
 */
import type { Adjudication } from './adjudicate.ts';
import type { TournamentConfig } from './format.ts';

// ── types ───────────────────────────────────────────────────────────────────

export type SeamKind = 'playoff' | 'overlap' | 'none';
export type TransitionKind = 'promo-rel' | 'reslice';
export type EntrantTag = 'promoted' | 'relegated' | 'new';

/** Opening-book rule: divisions whose top Elo is at least `minElo` use `book`; `null` is fallback. */
export interface BookRule {
  minElo: number | null;
  book: string;
}

/** Persistent configuration of a League, saved as `leagues/<id>/config.json`. */
export interface LeagueConfig {
  id: string;
  name: string;
  created: string;
  targetSize: number;
  cycles: number;
  seam: {
    kind: SeamKind;
    /** engines per side in a boundary playoff or engines duplicated in an overlap seam */
    count: number;
    /** pairs per pairing in a boundary playoff gauntlet */
    pairs: number;
  };
  transition: TransitionKind;
  /** top/bottom engines moving directly between adjacent divisions in promo-rel mode */
  movers: number;
  latestPerFamily: boolean;
  control: string;
  bookRules: BookRule[];
  adjudication: Adjudication | null;
  concurrency: number;
  paired: boolean;
}

/** One division recorded in a League season. */
export interface DivisionRecord {
  index: number;
  name: string;
  tournamentId: string;
  entrants: string[];
  tags: Record<string, EntrantTag>;
  book: string;
  eloMin: number | null;
  eloMax: number | null;
}

/** One boundary playoff gauntlet recorded between adjacent divisions in a League season. */
export interface PlayoffRecord {
  upperDivision: number;
  lowerDivision: number;
  tournamentId: string;
  upperEntrants: string[];
  lowerEntrants: string[];
  book: string;
}

/** One season of a League, saved as an element of `leagues/<id>/seasons.json`. */
export interface SeasonRecord {
  number: number;
  created: string;
  divisions: DivisionRecord[];
  playoffs: PlayoffRecord[];
  placements: string[];
}

/** One engine candidate supplied to League slicing or transition planning. */
export interface LeagueEntry {
  id: string;
  family: string;
  elo: number | null;
  version?: string | null;
}

export type DivisionWarning =
  | { kind: 'wide-span'; span: number }
  | { kind: 'same-family'; family: string; engines: string[] };

/** Planned division before its tournament is queued. */
export interface DivisionPlan {
  index: number;
  name: string;
  entrants: string[];
  tags: Record<string, EntrantTag>;
  book: string;
  eloMin: number | null;
  eloMax: number | null;
  warnings: DivisionWarning[];
}

/** Planned boundary playoff gauntlet between two adjacent divisions. */
export interface PlayoffPlan {
  upperDivision: number;
  lowerDivision: number;
  upperEntrants: string[];
  lowerEntrants: string[];
  book: string;
}

/** Elo gap above which a division raises a wide-span warning. */
export const WIDE_SPAN_ELO = 400;

// ── helpers: families & books ───────────────────────────────────────────────

/** Derives a fallback engine family name by stripping a trailing version suffix from `id`. */
export function fallbackFamily(id: string): string {
  return id.replace(/[-_ ]v?\d[\w.]*$/, '') || id;
}

/** Extracts a leading or trailing dotted numeric version tuple plus remainder for natural comparison. */
function versionKey(raw: string): { nums: number[]; tail: string } | null {
  const trimmed = raw.trim();
  const body = /^v?\d/i.test(trimmed)
    ? trimmed.replace(/^v/i, '')
    : /[-_ ]v?(\d[\w.-]*)$/.exec(trimmed)?.[1];
  if (!body) return null;
  const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(body);
  if (!m?.[1]) return null;
  return { nums: m[1].split('.').map(Number), tail: m[2] ?? '' };
}

/**
 * Keeps only the latest version per engine family, ordering numeric versions naturally (highest
 * first) with higher Elo breaking ties.
 */
export function filterLatestPerFamily(entries: readonly LeagueEntry[]): LeagueEntry[] {
  const best = new Map<string, LeagueEntry>();
  const rank = (a: LeagueEntry, b: LeagueEntry): number => {
    const va = a.version?.trim() || a.id;
    const vb = b.version?.trim() || b.id;
    const ka = versionKey(va);
    const kb = versionKey(vb);
    if (ka && kb) {
      const len = Math.max(ka.nums.length, kb.nums.length);
      for (let i = 0; i < len; i++) {
        const na = ka.nums[i] ?? 0;
        const nb = kb.nums[i] ?? 0;
        if (na !== nb) return nb - na;
      }
      const tailCmp = kb.tail.localeCompare(ka.tail, 'en', { numeric: true });
      if (tailCmp !== 0) return tailCmp;
    } else {
      const cmp = vb.localeCompare(va, 'en', { numeric: true });
      if (cmp !== 0) return cmp;
    }
    const ea = a.elo ?? -Infinity;
    const eb = b.elo ?? -Infinity;
    if (ea !== eb) return eb - ea;
    return b.id.localeCompare(a.id, 'en', { numeric: true });
  };
  for (const e of entries) {
    const key = e.family.trim().toLowerCase() || e.id.toLowerCase();
    const cur = best.get(key);
    if (!cur || rank(e, cur) < 0) best.set(key, e);
  }
  return [...best.values()];
}

const pickBook = (available: ReadonlySet<string>, prefs: readonly string[]): string =>
  prefs.find((b) => available.has(b)) ?? '';

/**
 * Builds default Elo-band opening book rules from the books currently available in browser:
 * `>= 3200` uses UHO Lichess, `>= 2600` uses UHO 4060, and lower bands fall back to `8moves_v3`,
 * gracefully stepping down to whichever pinned books are pulled.
 */
export function defaultBookRules(available: ReadonlySet<string>): BookRule[] {
  return [
    {
      minElo: 3200,
      book: pickBook(available, ['UHO_Lichess_4852_v1.epd', 'UHO_4060_v4.epd', '8moves_v3.pgn']),
    },
    {
      minElo: 2600,
      book: pickBook(available, ['UHO_4060_v4.epd', '8moves_v3.pgn']),
    },
    {
      minElo: null,
      book: pickBook(available, ['8moves_v3.pgn', 'noob_3moves.epd']),
    },
  ];
}

function orderedRules(rules: readonly BookRule[]): BookRule[] {
  return rules.toSorted((a, b) => {
    if (a.minElo === null && b.minElo === null) return 0;
    if (a.minElo === null) return 1;
    if (b.minElo === null) return -1;
    return b.minElo - a.minElo;
  });
}

/** Picks the opening book for a division given its top rated Elo and ordered Elo-band rules. */
export function bookForBand(eloMax: number | null, rules: readonly BookRule[]): string {
  const sorted = orderedRules(rules);
  if (eloMax !== null) {
    for (const r of sorted) {
      if (r.minElo !== null && eloMax >= r.minElo) return r.book;
    }
  }
  const fallback = sorted.find((r) => r.minElo === null);
  return fallback?.book ?? sorted.at(-1)?.book ?? '';
}

/**
 * Returns the milder of two adjacent divisions' opening books: the one associated with the lower
 * Elo band (or start position `''` when either uses it).
 */
export function milderBook(
  upperBook: string,
  lowerBook: string,
  rules: readonly BookRule[],
): string {
  if (upperBook === lowerBook) return upperBook;
  if (upperBook === '' || lowerBook === '') return '';
  const sorted = orderedRules(rules);
  const rankOf = (book: string): number => {
    // larger index = lower Elo band = milder book
    let best = -1;
    sorted.forEach((r, idx) => {
      if (r.book === book) best = idx;
    });
    return best;
  };
  const ru = rankOf(upperBook);
  const rl = rankOf(lowerBook);
  if (ru >= 0 && rl >= 0) return rl >= ru ? lowerBook : upperBook;
  return lowerBook;
}

/** Computes wide-span and same-family warnings for a division's entrant list. */
export function divisionWarnings(
  entrants: readonly string[],
  byId: ReadonlyMap<string, LeagueEntry>,
  wideSpanThreshold = WIDE_SPAN_ELO,
): DivisionWarning[] {
  const warnings: DivisionWarning[] = [];
  const elos: number[] = [];
  const byFamily = new Map<string, string[]>();
  for (const id of entrants) {
    const entry = byId.get(id);
    if (entry?.elo !== null && entry?.elo !== undefined && Number.isFinite(entry.elo)) {
      elos.push(entry.elo);
    }
    const fam = entry?.family.trim() || id;
    const key = fam.toLowerCase();
    const list = byFamily.get(key) ?? [];
    list.push(id);
    byFamily.set(key, list);
  }
  if (elos.length >= 2) {
    const span = Math.round(Math.max(...elos) - Math.min(...elos));
    if (span > wideSpanThreshold) warnings.push({ kind: 'wide-span', span });
  }
  for (const engines of byFamily.values()) {
    if (engines.length >= 2) {
      const first = engines[0];
      const family = (first ? byId.get(first)?.family : undefined) || first || '';
      warnings.push({ kind: 'same-family', family, engines });
    }
  }
  return warnings;
}

function eloBounds(
  entrants: readonly string[],
  byId: ReadonlyMap<string, LeagueEntry>,
): { eloMin: number | null; eloMax: number | null } {
  const elos: number[] = [];
  for (const id of entrants) {
    const e = byId.get(id)?.elo;
    if (e !== null && e !== undefined && Number.isFinite(e)) elos.push(e);
  }
  if (elos.length === 0) return { eloMin: null, eloMax: null };
  return {
    eloMin: Math.round(Math.min(...elos)),
    eloMax: Math.round(Math.max(...elos)),
  };
}

function makeDivisionPlan(
  index: number,
  entrants: string[],
  allTags: Readonly<Record<string, EntrantTag>>,
  byId: ReadonlyMap<string, LeagueEntry>,
  bookRules: readonly BookRule[],
  bookOverride?: string,
): DivisionPlan {
  const { eloMin, eloMax } = eloBounds(entrants, byId);
  const tags: Record<string, EntrantTag> = {};
  for (const id of entrants) {
    const t = allTags[id];
    if (t) tags[id] = t;
  }
  return {
    index,
    name: `Division ${index + 1}`,
    entrants,
    tags,
    book: bookOverride ?? bookForBand(eloMax, bookRules),
    eloMin,
    eloMax,
    warnings: divisionWarnings(entrants, byId),
  };
}

// ── slicing ─────────────────────────────────────────────────────────────────

function applyOverlap(chunks: readonly string[][], seam: LeagueConfig['seam']): string[][] {
  return chunks.map((chunk, d) => {
    if (seam.kind !== 'overlap' || d === 0 || seam.count <= 0) return chunk;
    const prev = chunks[d - 1] ?? [];
    const overlapCount = Math.min(seam.count, Math.max(1, prev.length - 1));
    const bridge = prev.slice(-overlapCount).filter((id) => !chunk.includes(id));
    return [...bridge, ...chunk];
  });
}

/**
 * Slices `entries` into balanced divisions around `config.targetSize`, strongest first. Applies
 * overlap seam duplication when `config.seam.kind === 'overlap'`.
 */
export function sliceDivisions(
  entries: readonly LeagueEntry[],
  config: Pick<LeagueConfig, 'targetSize' | 'seam' | 'bookRules'>,
  tags: Readonly<Record<string, EntrantTag>> = {},
): DivisionPlan[] {
  const seen = new Set<string>();
  const unique: LeagueEntry[] = [];
  for (const e of entries) {
    if (!seen.has(e.id)) {
      seen.add(e.id);
      unique.push(e);
    }
  }
  if (unique.length < 2) return [];
  const byId = new Map(unique.map((e) => [e.id, e]));
  const sorted = unique.toSorted((a, b) => {
    const aRated = a.elo !== null && Number.isFinite(a.elo);
    const bRated = b.elo !== null && Number.isFinite(b.elo);
    if (aRated !== bRated) return aRated ? -1 : 1;
    if (aRated && bRated && a.elo !== b.elo) return (b.elo ?? 0) - (a.elo ?? 0);
    return a.id.localeCompare(b.id, 'en', { numeric: true });
  });

  const target = Math.max(2, Math.floor(config.targetSize));
  const maxDivs = Math.max(1, Math.floor(sorted.length / 2));
  const numDivs = Math.min(maxDivs, Math.max(1, Math.round(sorted.length / target)));
  const base = Math.floor(sorted.length / numDivs);
  const extra = sorted.length % numDivs;

  const chunks: string[][] = [];
  let cursor = 0;
  for (let d = 0; d < numDivs; d++) {
    const size = base + (d < extra ? 1 : 0);
    chunks.push(sorted.slice(cursor, cursor + size).map((e) => e.id));
    cursor += size;
  }

  return applyOverlap(chunks, config.seam).map((entrants, index) =>
    makeDivisionPlan(index, entrants, tags, byId, config.bookRules),
  );
}

// ── boundary playoffs ───────────────────────────────────────────────────────

/**
 * Plans boundary playoff gauntlets between each adjacent pair of divisions (bottom `seam.count`
 * of upper vs top `seam.count` of lower), choosing the milder of the two adjacent opening books.
 */
export function planPlayoffs(
  season: Pick<SeasonRecord, 'divisions'>,
  standingsByDivision: ReadonlyMap<number, readonly string[]>,
  config: Pick<LeagueConfig, 'seam' | 'bookRules'>,
): PlayoffPlan[] {
  if (config.seam.kind !== 'playoff' || season.divisions.length < 2) return [];
  const seamCount = Math.max(1, Math.floor(config.seam.count));
  const out: PlayoffPlan[] = [];
  for (let k = 0; k < season.divisions.length - 1; k++) {
    const upper = season.divisions[k];
    const lower = season.divisions[k + 1];
    if (!upper || !lower) continue;
    const upperOrder = standingsByDivision.get(upper.index) ?? upper.entrants;
    const lowerOrder = standingsByDivision.get(lower.index) ?? lower.entrants;
    const mUpper = Math.min(seamCount, Math.max(1, Math.floor(upperOrder.length / 2)));
    const upperEntrants = upperOrder.slice(-mUpper);
    const upperSet = new Set(upperEntrants);
    const lowerPool = lowerOrder.filter((id) => !upperSet.has(id));
    const mLower = Math.min(seamCount, Math.max(1, Math.floor(lowerPool.length / 2)));
    const lowerEntrants = lowerPool.slice(0, mLower);
    if (upperEntrants.length === 0 || lowerEntrants.length === 0) continue;
    out.push({
      upperDivision: upper.index,
      lowerDivision: lower.index,
      upperEntrants,
      lowerEntrants,
      book: milderBook(upper.book, lower.book, config.bookRules),
    });
  }
  return out;
}

// ── season transitions ──────────────────────────────────────────────────────

export interface NextSeasonInput {
  prevSeason: SeasonRecord;
  /** ordered standings (strongest first) per division index */
  standingsByDivision: ReadonlyMap<number, readonly string[]>;
  /** ordered playoff standings per `upperDivision` index, when boundary playoffs finished */
  playoffStandings: ReadonlyMap<number, readonly string[]>;
  /** updated Elo ratings by engine id (e.g. from Ratings pool 0) */
  ratingsById: ReadonlyMap<string, number>;
  /** newcomer entries to place into the new season */
  newcomers: readonly LeagueEntry[];
  /** engine ids removed before the new season */
  retired: ReadonlySet<string>;
  /** metadata map for family/fallback Elo lookup */
  allById: ReadonlyMap<string, LeagueEntry>;
  config: Pick<LeagueConfig, 'targetSize' | 'seam' | 'transition' | 'movers' | 'bookRules'>;
}

function entryWithUpdatedElo(
  id: string,
  ratingsById: ReadonlyMap<string, number>,
  allById: ReadonlyMap<string, LeagueEntry>,
): LeagueEntry {
  const base = allById.get(id);
  const rated = ratingsById.get(id);
  return {
    id,
    family: base?.family ?? fallbackFamily(id),
    elo: rated ?? base?.elo ?? null,
    version: base?.version,
  };
}

/**
 * Computes the next season's divisions from the previous season's standings, playoff results,
 * updated ratings, newcomers, and retirements. Supports `reslice` and `promo-rel` modes.
 */
export function planNextSeason(input: NextSeasonInput): DivisionPlan[] {
  const {
    prevSeason,
    standingsByDivision,
    playoffStandings,
    ratingsById,
    newcomers,
    retired,
    allById,
    config,
  } = input;

  const entryMap = new Map<string, LeagueEntry>();
  const register = (id: string, fallback?: LeagueEntry) => {
    const e = fallback ?? entryWithUpdatedElo(id, ratingsById, allById);
    const updatedElo = ratingsById.get(id);
    entryMap.set(id, updatedElo !== undefined ? { ...e, elo: updatedElo } : e);
  };
  for (const div of prevSeason.divisions) {
    for (const id of div.entrants) if (!retired.has(id)) register(id);
  }
  const activeNewcomers: LeagueEntry[] = [];
  for (const n of newcomers) {
    if (retired.has(n.id) || entryMap.has(n.id)) continue;
    register(n.id, n);
    activeNewcomers.push(entryMap.get(n.id) ?? n);
  }

  if (config.transition === 'reslice' || prevSeason.divisions.length === 0) {
    const tags: Record<string, EntrantTag> = {};
    for (const n of activeNewcomers) tags[n.id] = 'new';
    return sliceDivisions([...entryMap.values()], config, tags);
  }

  // ── promo-rel mode ────────────────────────────────────────────────────────
  const assigned = new Set<string>();
  const prevDivIndex = new Map<string, number>();
  const divs: string[][] = prevSeason.divisions.map((div, dIdx) => {
    const order = standingsByDivision.get(div.index) ?? div.entrants;
    const list: string[] = [];
    for (const id of order) {
      if (retired.has(id) || assigned.has(id)) continue;
      assigned.add(id);
      prevDivIndex.set(id, dIdx);
      list.push(id);
    }
    return list;
  });

  // Apply seam promotion/relegation from boundary playoffs (if played) or direct movers
  const playoffByUpper = new Map(prevSeason.playoffs.map((p) => [p.upperDivision, p]));
  const directMovers = Math.max(0, Math.floor(config.movers));

  // Snapshot original seam candidates before mutating divs so adjacent seams don't double-move one engine
  interface SeamSwap {
    upperIdx: number;
    lowerIdx: number;
    toUpper: string[];
    toLower: string[];
  }
  const swaps: SeamSwap[] = [];
  for (let k = 0; k < divs.length - 1; k++) {
    const upper = divs[k] ?? [];
    const lower = divs[k + 1] ?? [];
    const divRecord = prevSeason.divisions[k];
    const po = divRecord ? playoffByUpper.get(divRecord.index) : undefined;
    const poRank = po ? playoffStandings.get(po.upperDivision) : undefined;

    if (po && poRank && poRank.length > 0) {
      const upperSide = po.upperEntrants.filter((id) => upper.includes(id));
      const lowerSide = po.lowerEntrants.filter((id) => lower.includes(id));
      const pool = new Set([...upperSide, ...lowerSide]);
      const ranked = poRank.filter((id) => pool.has(id));
      // Append any participant missing from standings at the end
      for (const id of [...upperSide, ...lowerSide]) if (!ranked.includes(id)) ranked.push(id);
      const keepUpperCount = upperSide.length;
      const stayOrUp = new Set(ranked.slice(0, keepUpperCount));
      const toUpper = lowerSide.filter((id) => stayOrUp.has(id));
      const toLower = upperSide.filter((id) => !stayOrUp.has(id));
      swaps.push({ upperIdx: k, lowerIdx: k + 1, toUpper, toLower });
    } else if (directMovers > 0 && upper.length >= 2 && lower.length >= 2) {
      const m = Math.min(directMovers, Math.floor(upper.length / 2), Math.floor(lower.length / 2));
      if (m > 0) {
        swaps.push({
          upperIdx: k,
          lowerIdx: k + 1,
          toUpper: lower.slice(0, m),
          toLower: upper.slice(-m),
        });
      }
    }
  }

  const promoted = new Set<string>();
  for (const s of swaps) {
    const upper = divs[s.upperIdx];
    const lower = divs[s.lowerIdx];
    if (!upper || !lower) continue;
    const movingDown = new Set(s.toLower);
    const movingUp = new Set(s.toUpper);
    divs[s.upperIdx] = [...upper.filter((id) => !movingDown.has(id)), ...s.toUpper];
    divs[s.lowerIdx] = [...s.toLower, ...lower.filter((id) => !movingUp.has(id))];
    for (const id of s.toUpper) promoted.add(id);
  }

  // Insert newcomers into the division matching their Elo, then cascade overflow downward
  const newcomerIds = new Set(activeNewcomers.map((n) => n.id));
  const sortedNewcomers = activeNewcomers.toSorted(
    (a, b) => (b.elo ?? -Infinity) - (a.elo ?? -Infinity),
  );
  for (const n of sortedNewcomers) {
    let targetDiv = divs.length - 1;
    if (n.elo !== null && Number.isFinite(n.elo)) {
      for (let d = 0; d < divs.length; d++) {
        const bounds = eloBounds(divs[d] ?? [], entryMap);
        if (bounds.eloMin !== null && n.elo >= bounds.eloMin) {
          targetDiv = d;
          break;
        }
      }
    }
    const list = divs[targetDiv];
    if (list) {
      // Insert in Elo order within the division
      const pos =
        n.elo === null
          ? list.length
          : list.findIndex((id) => {
              const e = entryMap.get(id)?.elo;
              return e === null || e === undefined || e < (n.elo ?? -Infinity);
            });
      if (pos < 0) list.push(n.id);
      else list.splice(pos, 0, n.id);
    }
  }

  const targetSize = Math.max(2, Math.floor(config.targetSize));
  for (let d = 0; d < divs.length - 1; d++) {
    const cur = divs[d];
    const next = divs[d + 1];
    if (!cur || !next) continue;
    while (cur.length > targetSize) {
      // Prefer pushing non-promoted incumbents before newly promoted engines or newcomers
      let popIdx = cur.length - 1;
      while (
        popIdx >= 0 &&
        (promoted.has(cur[popIdx] ?? '') || newcomerIds.has(cur[popIdx] ?? ''))
      ) {
        popIdx--;
      }
      if (popIdx < 0) popIdx = cur.length - 1;
      const [pushed] = cur.splice(popIdx, 1);
      if (!pushed) break;
      next.unshift(pushed);
    }
  }
  // While bottom division exceeds the split threshold, peel off divisions around targetSize
  const splitThreshold = targetSize + Math.max(2, Math.ceil(targetSize / 2));
  while ((divs.at(-1)?.length ?? 0) >= splitThreshold) {
    const tail = divs.pop() ?? [];
    const cut = tail.length >= targetSize * 2 ? targetSize : Math.ceil(tail.length / 2);
    divs.push(tail.slice(0, cut), tail.slice(cut));
  }

  // Merge any 1-engine division into an adjacent division so no active engine is silently dropped
  const merged = divs.filter((d) => d.length > 0);
  for (let i = 0; i < merged.length;) {
    const cur = merged[i];
    if (!cur || cur.length >= 2 || merged.length < 2) {
      i++;
      continue;
    }
    const prev = i > 0 ? merged[i - 1] : undefined;
    const next = i + 1 < merged.length ? merged[i + 1] : undefined;
    if (prev && (!next || prev.length <= next.length)) {
      prev.push(...cur);
      merged.splice(i, 1);
    } else if (next) {
      next.unshift(...cur);
      merged.splice(i, 1);
    } else {
      i++;
    }
  }
  const nonEmpty = merged.filter((d) => d.length >= 2);

  // Derive promotion/relegation tags from actual division deltas after overflow, splits, and merges
  const tags: Record<string, EntrantTag> = {};
  for (let d = 0; d < nonEmpty.length; d++) {
    for (const id of nonEmpty[d] ?? []) {
      if (newcomerIds.has(id)) {
        tags[id] = 'new';
        continue;
      }
      const prev = prevDivIndex.get(id);
      if (prev === undefined) continue;
      if (d < prev) tags[id] = 'promoted';
      else if (d > prev) tags[id] = 'relegated';
    }
  }

  return applyOverlap(nonEmpty, config.seam).map((entrants, index) =>
    makeDivisionPlan(index, entrants, tags, entryMap, config.bookRules),
  );
}

// ── tournament config builders ──────────────────────────────────────────────

/** Builds a ready-to-queue `TournamentConfig` for one League division. */
export function divisionTournamentConfig(
  league: LeagueConfig,
  seasonNumber: number,
  plan: DivisionPlan,
  id: string,
  created: string,
  seed: number,
): TournamentConfig {
  return {
    id,
    name: `${league.name} · S${seasonNumber} Div ${plan.index + 1}`,
    created,
    format: { kind: 'roundrobin', cycles: Math.max(1, league.cycles) },
    entrants: [...plan.entrants],
    control: league.control,
    book: plan.book,
    adjudication: league.adjudication,
    concurrency: league.concurrency,
    seed,
    paired: league.paired,
    league: {
      id: league.id,
      season: seasonNumber,
      role: 'division',
      division: plan.index,
    },
  };
}

/** Builds a ready-to-queue `TournamentConfig` for one boundary playoff gauntlet. */
export function playoffTournamentConfig(
  league: LeagueConfig,
  seasonNumber: number,
  plan: PlayoffPlan,
  id: string,
  created: string,
  seed: number,
): TournamentConfig {
  return {
    id,
    name: `${league.name} · S${seasonNumber} Playoff D${plan.upperDivision + 1}–D${plan.lowerDivision + 1}`,
    created,
    format: {
      kind: 'gauntlet',
      seeds: plan.upperEntrants.length,
      cycles: Math.max(1, league.seam.pairs),
    },
    entrants: [...plan.upperEntrants, ...plan.lowerEntrants],
    control: league.control,
    book: plan.book,
    adjudication: league.adjudication,
    concurrency: league.concurrency,
    seed,
    paired: true,
    league: {
      id: league.id,
      season: seasonNumber,
      role: 'playoff',
      division: plan.upperDivision,
    },
  };
}

// ── OPFS record parsers ─────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null && !Array.isArray(x);
const reqRec = (x: unknown, what: string): Rec => {
  if (!isRec(x)) throw new Error(`${what} is not a record`);
  return x;
};
const reqStr = (r: Rec, k: string): string => {
  const v = r[k];
  if (typeof v !== 'string') throw new Error(`${k} is not text`);
  return v;
};
const reqNum = (r: Rec, k: string): number => {
  const v = r[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${k} is not a number`);
  return v;
};
const isTag = (x: unknown): x is EntrantTag => x === 'promoted' || x === 'relegated' || x === 'new';

function parseAdjudication(x: unknown): Adjudication | null {
  if (x === null || x === undefined) return null;
  const r = reqRec(x, 'adjudication');
  const d = r.draw === null ? null : reqRec(r.draw, 'draw');
  const s = r.resign === null ? null : reqRec(r.resign, 'resign');
  return {
    draw: d && {
      moveNumber: reqNum(d, 'moveNumber'),
      moveCount: reqNum(d, 'moveCount'),
      score: reqNum(d, 'score'),
    },
    resign: s && { moveCount: reqNum(s, 'moveCount'), score: reqNum(s, 'score') },
  };
}

/** Reads `leagues/<id>/config.json`, validating every required field. */
export function leagueConfigOf(text: string): LeagueConfig {
  const r = reqRec(JSON.parse(text), 'league config');
  const seamRec = reqRec(r.seam, 'seam');
  const seamKind = reqStr(seamRec, 'kind');
  if (seamKind !== 'playoff' && seamKind !== 'overlap' && seamKind !== 'none') {
    throw new Error(`seam kind ${seamKind} is not known`);
  }
  const transition = reqStr(r, 'transition');
  if (transition !== 'promo-rel' && transition !== 'reslice') {
    throw new Error(`transition ${transition} is not known`);
  }
  const rawRules = r.bookRules;
  if (!Array.isArray(rawRules)) throw new Error('bookRules is not a list');
  const bookRules: BookRule[] = rawRules.map((item) => {
    const b = reqRec(item, 'bookRule');
    const minElo = b.minElo === null ? null : reqNum(b, 'minElo');
    return { minElo, book: reqStr(b, 'book') };
  });
  return {
    id: reqStr(r, 'id'),
    name: reqStr(r, 'name'),
    created: reqStr(r, 'created'),
    targetSize: reqNum(r, 'targetSize'),
    cycles: reqNum(r, 'cycles'),
    seam: {
      kind: seamKind,
      count: reqNum(seamRec, 'count'),
      pairs: reqNum(seamRec, 'pairs'),
    },
    transition,
    movers: reqNum(r, 'movers'),
    latestPerFamily: r.latestPerFamily === true,
    control: reqStr(r, 'control'),
    bookRules,
    adjudication: parseAdjudication(r.adjudication),
    concurrency: reqNum(r, 'concurrency'),
    paired: r.paired !== false,
  };
}

/** Reads `leagues/<id>/seasons.json`, validating every season, division, and playoff entry. */
export function seasonsOf(text: string): SeasonRecord[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('seasons is not a list');
  return parsed.map((raw) => {
    const s = reqRec(raw, 'season');
    const rawDivs = s.divisions;
    if (!Array.isArray(rawDivs)) throw new Error('divisions is not a list');
    const divisions: DivisionRecord[] = rawDivs.map((dRaw) => {
      const d = reqRec(dRaw, 'division');
      const entrants = d.entrants;
      if (!Array.isArray(entrants) || !entrants.every((e): e is string => typeof e === 'string')) {
        throw new Error('division entrants is not a list of strings');
      }
      const tags: Record<string, EntrantTag> = {};
      if (isRec(d.tags)) {
        for (const [k, v] of Object.entries(d.tags)) {
          if (isTag(v)) tags[k] = v;
        }
      }
      return {
        index: reqNum(d, 'index'),
        name: reqStr(d, 'name'),
        tournamentId: reqStr(d, 'tournamentId'),
        entrants,
        tags,
        book: reqStr(d, 'book'),
        eloMin: d.eloMin === null || d.eloMin === undefined ? null : reqNum(d, 'eloMin'),
        eloMax: d.eloMax === null || d.eloMax === undefined ? null : reqNum(d, 'eloMax'),
      };
    });

    const rawPlayoffs = s.playoffs ?? [];
    if (!Array.isArray(rawPlayoffs)) throw new Error('playoffs is not a list');
    const playoffs: PlayoffRecord[] = rawPlayoffs.map((pRaw) => {
      const p = reqRec(pRaw, 'playoff');
      const upperEntrants = p.upperEntrants;
      const lowerEntrants = p.lowerEntrants;
      if (
        !Array.isArray(upperEntrants) ||
        !upperEntrants.every((e): e is string => typeof e === 'string') ||
        !Array.isArray(lowerEntrants) ||
        !lowerEntrants.every((e): e is string => typeof e === 'string')
      ) {
        throw new Error('playoff entrants must be lists of strings');
      }
      return {
        upperDivision: reqNum(p, 'upperDivision'),
        lowerDivision: reqNum(p, 'lowerDivision'),
        tournamentId: reqStr(p, 'tournamentId'),
        upperEntrants,
        lowerEntrants,
        book: reqStr(p, 'book'),
      };
    });

    const rawPlacements = s.placements ?? [];
    if (
      !Array.isArray(rawPlacements) ||
      !rawPlacements.every((x): x is string => typeof x === 'string')
    ) {
      throw new Error('placements is not a list of strings');
    }

    return {
      number: reqNum(s, 'number'),
      created: reqStr(s, 'created'),
      divisions,
      playoffs,
      placements: rawPlacements,
    };
  });
}
