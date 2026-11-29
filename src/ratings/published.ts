/**
 * Published static `ratings.json` summary schema and pure Model C bundle consolidator.
 *
 * Keeps WASI/WCRL pools and native cluster pools in separate `lists[]` entries so static sites can
 * display official lists without downloading full PGN archives. Head-to-head `records` are optional.
 */
import {
  assessBundleReadiness,
  BUNDLE_FAULT_LIMIT,
  type BundleCheckId,
  type ParsedBundle,
  type PoolKind,
} from '../match/bundle.ts';
import { gamesPerPair } from '../match/format.ts';
import {
  ANCHOR_NAME,
  ANCHOR_RATING,
  rate,
  type Anchor,
  type HeadToHead,
  type RatingList,
  type Row,
  type Source,
} from './list.ts';
import { isForfeitReason } from './scan.ts';

export const PUBLISHED_SCHEMA_VERSION = 1;

/** One engine row in a published list (all `RatingTable` columns plus optional provenance). */
export interface PublishedRow extends Row {
  division?: number;
  family?: string;
  sha256?: string;
}

/** Optional division summary attached to a published league rating list. */
export interface PublishedDivision {
  index: number;
  name: string;
  book: string;
  eloMin: number | null;
  eloMax: number | null;
  engines: number;
}

/** One published rating list inside `ratings.json` (strictly one pool kind: `wasi` or `native`). */
export interface PublishedList {
  id: string;
  name: string;
  pool: PoolKind;
  protocol: string;
  updated: string;
  anchors: Anchor[];
  books: string[];
  bundles: number;
  contributors?: number;
  games: number;
  pools: number;
  anchored: boolean;
  divisions?: PublishedDivision[];
  rows: PublishedRow[];
  /** optional played head-to-head pairs; viewer hides the Head to head tab when omitted */
  records?: HeadToHead[];
}

/** Top-level `ratings.json` payload served beside `engines.json` or opened offline. */
export interface PublishedRatings {
  schemaVersion: 1;
  generatedAt: string;
  lists: PublishedList[];
}

/** Adapts a `PublishedList` to `RatingList` so `RatingTable` and `HeadToHeadTable` reuse one view. */
export function publishedListToRatingList(list: PublishedList): RatingList {
  return {
    rows: list.rows,
    records: list.records ?? [],
    games: list.games,
    pools: list.pools,
    anchored: list.anchored,
  };
}

// ── parser & validator ──────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null && !Array.isArray(x);
const reqRec = (x: unknown, what: string): Rec => {
  if (!isRec(x)) throw new Error(`${what} is not an object`);
  return x;
};
const reqStr = (r: Rec, k: string): string => {
  const v = r[k];
  if (typeof v !== 'string') throw new Error(`${k} is not a string`);
  return v;
};
const reqNum = (r: Rec, k: string): number => {
  const v = r[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${k} is not a number`);
  return v;
};
const reqNonNeg = (r: Rec, k: string): number => {
  const v = reqNum(r, k);
  if (v < 0) throw new Error(`${k} must be non-negative`);
  return v;
};
const optNumOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function parseRow(raw: unknown): PublishedRow {
  const r = reqRec(raw, 'row');
  const bound = r.bound === 'floor' || r.bound === 'ceiling' ? r.bound : null;
  const forfeits = r.forfeits === undefined || r.forfeits === null ? 0 : reqNonNeg(r, 'forfeits');
  return {
    name: reqStr(r, 'name'),
    elo: reqNum(r, 'elo'),
    error: reqNonNeg(r, 'error'),
    model: r.model === true,
    bound,
    games: reqNonNeg(r, 'games'),
    wins: reqNonNeg(r, 'wins'),
    draws: reqNonNeg(r, 'draws'),
    losses: reqNonNeg(r, 'losses'),
    forfeits,
    score: reqNum(r, 'score'),
    opponents: reqNum(r, 'opponents'),
    los: optNumOrNull(r.los),
    pool: reqNonNeg(r, 'pool'),
    anchor: r.anchor === true,
    ...(typeof r.division === 'number' && Number.isFinite(r.division)
      ? { division: r.division }
      : {}),
    ...(typeof r.family === 'string' && r.family ? { family: r.family } : {}),
    ...(typeof r.sha256 === 'string' && r.sha256 ? { sha256: r.sha256 } : {}),
  };
}

function parseRecord(raw: unknown): HeadToHead {
  const r = reqRec(raw, 'record');
  const mark = r.mark === '>' || r.mark === '<' ? r.mark : '';
  return {
    a: reqStr(r, 'a'),
    b: reqStr(r, 'b'),
    games: reqNonNeg(r, 'games'),
    wins: reqNonNeg(r, 'wins'),
    draws: reqNonNeg(r, 'draws'),
    losses: reqNonNeg(r, 'losses'),
    gap: reqNum(r, 'gap'),
    mark,
    error:
      typeof r.error === 'number' && Number.isFinite(r.error) && r.error >= 0
        ? r.error
        : Number.NaN,
    los: optNumOrNull(r.los),
  };
}

function parseDivision(raw: unknown): PublishedDivision {
  const r = reqRec(raw, 'division');
  return {
    index: reqNum(r, 'index'),
    name: reqStr(r, 'name'),
    book: reqStr(r, 'book'),
    eloMin: optNumOrNull(r.eloMin),
    eloMax: optNumOrNull(r.eloMax),
    engines: reqNum(r, 'engines'),
  };
}

function parsePublishedList(raw: unknown): PublishedList {
  const r = reqRec(raw, 'list');
  const pool = reqStr(r, 'pool');
  if (pool !== 'wasi' && pool !== 'native') throw new Error(`unknown pool ${pool}`);
  if (!Array.isArray(r.rows)) throw new Error('list.rows is not an array');
  const anchors: Anchor[] = Array.isArray(r.anchors)
    ? r.anchors.map((a) => {
        const ar = reqRec(a, 'anchor');
        return { name: reqStr(ar, 'name'), rating: reqNum(ar, 'rating') };
      })
    : [];
  const books: string[] = Array.isArray(r.books)
    ? r.books.filter((b): b is string => typeof b === 'string')
    : [];
  const divisions = Array.isArray(r.divisions) ? r.divisions.map(parseDivision) : undefined;
  const records = Array.isArray(r.records) ? r.records.map(parseRecord) : undefined;
  return {
    id: reqStr(r, 'id'),
    name: reqStr(r, 'name'),
    pool,
    protocol: reqStr(r, 'protocol'),
    updated: reqStr(r, 'updated'),
    anchors,
    books,
    bundles: reqNum(r, 'bundles'),
    ...(typeof r.contributors === 'number' && Number.isFinite(r.contributors)
      ? { contributors: r.contributors }
      : {}),
    games: reqNum(r, 'games'),
    pools: reqNum(r, 'pools'),
    anchored: r.anchored === true,
    ...(divisions && divisions.length > 0 ? { divisions } : {}),
    rows: r.rows.map(parseRow),
    ...(records && records.length > 0 ? { records } : {}),
  };
}

/** Validates and parses a `ratings.json` payload. Throws on incompatible schema or corrupt data. */
export function parsePublishedRatings(raw: unknown): PublishedRatings {
  const r = reqRec(raw, 'ratings.json');
  if (r.schemaVersion !== PUBLISHED_SCHEMA_VERSION) {
    throw new Error(`unsupported ratings.json schemaVersion: ${String(r.schemaVersion)}`);
  }
  if (!Array.isArray(r.lists)) throw new Error('ratings.json lists is not an array');
  return {
    schemaVersion: PUBLISHED_SCHEMA_VERSION,
    generatedAt: reqStr(r, 'generatedAt'),
    lists: r.lists.map(parsePublishedList),
  };
}

/** Updates or appends `next` by `id` inside an existing `PublishedRatings` document. */
export function mergePublishedList(
  existing: PublishedRatings | null,
  next: PublishedList,
  generatedAt = new Date().toISOString(),
): PublishedRatings {
  const others = existing ? existing.lists.filter((l) => l.id !== next.id) : [];
  return {
    schemaVersion: PUBLISHED_SCHEMA_VERSION,
    generatedAt,
    lists: [...others, next],
  };
}

// ── Model C consolidator ────────────────────────────────────────────────────

export interface ConsolidateOptions {
  id: string;
  name: string;
  pool: PoolKind;
  protocol: string;
  /** Single anchor or rigid-shift anchor set; defaults to `stockfish-10` at 3509. */
  anchors?: readonly Anchor[];
  /** Optional allowlist mapping engine id -> expected sha256 hex digest. */
  allowedEngines?: ReadonlyMap<string, string>;
  /** Optional allowlist mapping book id -> expected sha256 hex digest. */
  allowedBooks?: ReadonlyMap<string, string>;
  /** Max forfeit/fault share per bundle (default `BUNDLE_FAULT_LIMIT` = 0.02). */
  maxForfeitRate?: number;
  allowDraft?: boolean;
  allowUncalibrated?: boolean;
  allowDrift?: boolean;
  allowUnpinned?: boolean;
  allowUnpaired?: boolean;
  /** Whether to emit played head-to-head `records[]` (default true). */
  includeRecords?: boolean;
  /** Exclude forfeited games from the fitted ratings (default false, matching Ratings default). */
  excludeForfeits?: boolean;
  updated?: string;
}

export interface RejectedBundle {
  label: string;
  tournamentId: string;
  reasons: string[];
}

export interface ConsolidateResult {
  list: PublishedList;
  accepted: string[];
  rejected: RejectedBundle[];
}

/**
 * Validates a batch of parsed submission bundles against WCRL / cluster quality gates and fits
 * a single `PublishedList` via `rate()`. Never merges `wasi` and `native` pools.
 */
export function consolidateBundles(
  bundles: readonly { label: string; bundle: ParsedBundle }[],
  options: ConsolidateOptions,
): ConsolidateResult {
  const maxForfeit = options.maxForfeitRate ?? BUNDLE_FAULT_LIMIT;
  const accepted: string[] = [];
  const rejected: RejectedBundle[] = [];
  const sources: Source[] = [];
  const seenIds = new Set<string>();
  const shaByEngine = new Map<string, string>();
  const shaByBook = new Map<string, string>();
  const divisionByEngine = new Map<string, number>();
  const booksByDivision = new Map<number, Set<string>>();
  const booksUsed = new Set<string>();
  const contributors = new Set<string>();

  for (const { label, bundle } of bundles) {
    const { manifest, config, ended, games, scanned, verifiedDrift } = bundle;
    const reasons: string[] = [];

    const verifiedReadiness = assessBundleReadiness({
      config,
      games,
      ended,
      calibration: manifest.calibration,
      drift: verifiedDrift,
      engines: manifest.engines,
      book: manifest.book,
      faultLimit: maxForfeit,
    });
    const checkOf = (id: BundleCheckId) => verifiedReadiness.checks.find((c) => c.id === id);

    if (manifest.pool !== options.pool) {
      reasons.push(`pool ${manifest.pool} does not match target ${options.pool}`);
    }
    if (seenIds.has(config.id)) {
      reasons.push(`duplicate tournament id ${config.id}`);
    }
    if (games.length === 0) {
      reasons.push('bundle contains 0 games');
    }
    if (scanned.length !== games.length) {
      reasons.push(`PGN game count (${scanned.length}) differs from games.jsonl (${games.length})`);
    }
    if (!options.allowDraft && checkOf('finished')?.ok !== true) {
      reasons.push('tournament is not finished');
    }
    if (!options.allowUncalibrated && checkOf('calibrated')?.ok !== true) {
      reasons.push('device is not calibrated');
    }
    if (!options.allowDrift && checkOf('drift')?.ok !== true) {
      reasons.push(
        `speed drift detected (${verifiedDrift.drops.length} drops, ${verifiedDrift.asymmetricPairs.length} asymmetric pairs)`,
      );
    }
    const jsonlForfeits = games.filter(
      (g) => g.result !== '1/2-1/2' && isForfeitReason(g.reason),
    ).length;
    const pgnForfeits = scanned.filter((g) => g.forfeit).length;
    const forfeits = Math.max(jsonlForfeits, pgnForfeits);
    const forfeitRate = games.length > 0 ? forfeits / games.length : 0;
    if (forfeitRate > maxForfeit) {
      reasons.push(
        `forfeit rate ${(100 * forfeitRate).toFixed(1)}% exceeds ${Math.round(maxForfeit * 100)}% limit`,
      );
    }
    if (!options.allowUnpaired && checkOf('paired')?.ok !== true) {
      reasons.push('openings are not color-swapped pairs');
    }

    const manifestEngineIds = new Set(manifest.engines.map((e) => e.id));
    const missingEntrants = new Set<string>();
    for (const id of config.entrants) {
      if (!manifestEngineIds.has(id)) missingEntrants.add(id);
    }
    if (missingEntrants.size > 0) {
      reasons.push(
        `entrants missing from manifest.engines: ${[...missingEntrants].toSorted().join(', ')}`,
      );
    }
    const missingPlayers = new Set<string>();
    for (const g of scanned) {
      if (!manifestEngineIds.has(g.white)) missingPlayers.add(g.white);
      if (!manifestEngineIds.has(g.black)) missingPlayers.add(g.black);
    }
    if (missingPlayers.size > 0) {
      reasons.push(
        `PGN players missing from manifest.engines: ${[...missingPlayers].toSorted().join(', ')}`,
      );
    }
    if (config.book ? manifest.book?.id !== config.book : manifest.book !== null) {
      reasons.push(
        `manifest book ${manifest.book?.id ?? 'none'} does not match config book ${config.book || 'none'}`,
      );
    }

    if (!options.allowUnpinned) {
      const unpinnedEng = manifest.engines.filter((e) => !e.pinned).map((e) => e.id);
      if (unpinnedEng.length > 0) reasons.push(`unpinned engines: ${unpinnedEng.join(', ')}`);
      if (checkOf('book-pinned')?.ok !== true) reasons.push('opening book is not pinned');
    }
    if (options.allowedEngines) {
      for (const e of manifest.engines) {
        const want = options.allowedEngines.get(e.id);
        if (want === undefined) reasons.push(`engine ${e.id} not in allowlist`);
        else if (want !== e.sha256) reasons.push(`engine ${e.id} sha256 mismatch`);
      }
    }
    if (options.allowedBooks && config.book) {
      const want = options.allowedBooks.get(config.book);
      if (want === undefined) reasons.push(`book ${config.book} not in allowlist`);
      else if (want !== manifest.book?.sha256) reasons.push(`book ${config.book} sha256 mismatch`);
    }

    const seenBundleEngSha = new Map<string, string>();
    for (const e of manifest.engines) {
      const inBundle = seenBundleEngSha.get(e.id);
      if (inBundle !== undefined && inBundle !== e.sha256) {
        reasons.push(`engine ${e.id} has conflicting sha256 values within bundle`);
      } else {
        seenBundleEngSha.set(e.id, e.sha256);
      }
      const prev = shaByEngine.get(e.id);
      if (prev !== undefined && prev !== e.sha256) {
        reasons.push(`engine ${e.id} sha256 conflicts with an earlier accepted bundle`);
      }
    }
    if (config.book && manifest.book && manifest.book.id === config.book) {
      const bookSha = manifest.book.sha256 ?? '';
      const prevBookSha = shaByBook.get(config.book);
      if (prevBookSha !== undefined && prevBookSha !== bookSha) {
        reasons.push(`book ${config.book} sha256 conflicts with an earlier accepted bundle`);
      }
    }

    if (reasons.length > 0) {
      rejected.push({ label, tournamentId: config.id, reasons });
      continue;
    }

    seenIds.add(config.id);
    accepted.push(label);
    if (manifest.submitter) contributors.add(manifest.submitter);
    booksUsed.add(config.book || 'Start position');
    for (const e of manifest.engines) {
      if (!shaByEngine.has(e.id)) shaByEngine.set(e.id, e.sha256);
    }
    if (config.book && manifest.book && !shaByBook.has(config.book)) {
      shaByBook.set(config.book, manifest.book.sha256 ?? '');
    }
    if (config.league?.role === 'division' && config.league.division !== undefined) {
      const div = config.league.division;
      for (const id of config.entrants) {
        const prev = divisionByEngine.get(id);
        if (prev === undefined || div < prev) divisionByEngine.set(id, div);
      }
      const divBooks = booksByDivision.get(div) ?? new Set<string>();
      divBooks.add(config.book || 'Start position');
      booksByDivision.set(div, divBooks);
    }
    sources.push({
      id: config.id,
      games: scanned,
      per: gamesPerPair(config.format, config.paired),
      control: config.control,
      book: config.book,
    });
  }

  const anchors: Anchor[] =
    options.anchors !== undefined
      ? [...options.anchors]
      : [{ name: ANCHOR_NAME, rating: ANCHOR_RATING }];
  const fitted = rate(
    sources,
    {
      collections: new Set(sources.map((s) => s.id)),
      control: null,
      forfeits: !options.excludeForfeits,
    },
    anchors,
  );
  const rows: PublishedRow[] = fitted.rows.map((r) => {
    const sha = shaByEngine.get(r.name);
    const div = divisionByEngine.get(r.name);
    return {
      ...r,
      ...(div !== undefined ? { division: div } : {}),
      ...(sha ? { sha256: sha } : {}),
    };
  });

  // Build division summaries if any accepted bundles carried League division metadata
  const byDiv = new Map<number, PublishedRow[]>();
  for (const r of rows) {
    if (r.division !== undefined) {
      const arr = byDiv.get(r.division) ?? [];
      arr.push(r);
      byDiv.set(r.division, arr);
    }
  }
  const divisions: PublishedDivision[] = [...byDiv.entries()]
    .toSorted((a, b) => a[0] - b[0])
    .map(([index, dRows]) => {
      const elos = dRows.map((r) => r.elo);
      const divBooks = [...(booksByDivision.get(index) ?? [])].toSorted();
      return {
        index,
        name: `Division ${index + 1}`,
        book: divBooks.join(', '),
        eloMin: elos.length > 0 ? Math.round(Math.min(...elos)) : null,
        eloMax: elos.length > 0 ? Math.round(Math.max(...elos)) : null,
        engines: dRows.length,
      };
    });

  const includeRecords = options.includeRecords !== false;
  const list: PublishedList = {
    id: options.id,
    name: options.name,
    pool: options.pool,
    protocol: options.protocol,
    updated: options.updated ?? new Date().toISOString(),
    anchors,
    books: [...booksUsed].toSorted(),
    bundles: accepted.length,
    ...(contributors.size > 0 ? { contributors: contributors.size } : {}),
    games: fitted.games,
    pools: fitted.pools,
    anchored: fitted.anchored,
    ...(divisions.length > 0 ? { divisions } : {}),
    rows,
    ...(includeRecords && fitted.records.length > 0 ? { records: fitted.records } : {}),
  };

  return { list, accepted, rejected };
}
