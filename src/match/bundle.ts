/**
 * Model C submission bundle: packs a tournament's config, pair/game logs, PGN, calibration,
 * passive drift analysis, engine/book SHA-256 provenance, runtime info, and WCRL readiness flags
 * into a self-contained zip archive, and reads/verifies bundles back for consolidation.
 */
import type { BookEntry } from '../books/list.ts';
import type { CalibrationSample, DeviceCalibration } from '../engine/calibrate.ts';
import type { ServedEngine } from '../engine/manifest.ts';
import { isForfeitReason, scanHeaders, type ScannedGame } from '../ratings/scan.ts';
import { unzipAll, zipStored, type ZipFile } from '../storage/zip.ts';
import {
  analyzeDrift,
  isTimedControl,
  type DriftReport,
  type EntrantDrift,
  type PairAsymmetry,
} from './drift.ts';
import type { TournamentConfig } from './format.ts';
import { configOf, gamesOf, pairsOf } from './records.ts';
import type { GameRecord, PairRecord } from './summary.ts';

// ── types & constants ───────────────────────────────────────────────────────

export const BUNDLE_SCHEMA_VERSION = 1;
export const BUNDLE_KIND = 'ratchet-submission-bundle';
/** Maximum forfeit/fault share accepted by WCRL quality gates (2%, matching ratchet-bench). */
export const BUNDLE_FAULT_LIMIT = 0.02;

export type PoolKind = 'wasi' | 'native';

export interface BundleEngine {
  id: string;
  sha256: string;
  bytes: number | null;
  source: string;
  /** true when served from a pinned GitHub release manifest rather than local/in-browser */
  pinned: boolean;
}

export interface BundleBook {
  id: string;
  sha256: string | null;
  commit: string | null;
  repo: string | null;
  positions: number | null;
  /** true when pulled from the committed books.json manifest */
  pinned: boolean;
}

export interface BundleRuntime {
  userAgent: string;
  hardwareConcurrency: number;
  crossOriginIsolated: boolean;
  inputMode: string;
}

export type BundleCheckId =
  | 'finished'
  | 'calibrated'
  | 'drift'
  | 'faults'
  | 'engines-pinned'
  | 'book-pinned'
  | 'paired';

export interface BundleCheck {
  id: BundleCheckId;
  ok: boolean;
  label: string;
  detail: string;
}

export interface BundleReadiness {
  eligible: boolean;
  checks: BundleCheck[];
  games: number;
  forfeits: number;
  forfeitRate: number;
}

export interface BundleFileHashes {
  config: string;
  pairs: string;
  games: string;
  end: string | null;
  pgn: string;
}

export interface BundleManifest {
  schemaVersion: 1;
  kind: typeof BUNDLE_KIND;
  exportedAt: string;
  pool: PoolKind;
  tournamentId: string;
  tournamentName: string;
  submitter?: string;
  claimToken?: string;
  calibration: {
    concurrency: CalibrationSample | null;
    idle: CalibrationSample | null;
  };
  drift: DriftReport;
  engines: BundleEngine[];
  book: BundleBook | null;
  runtime: BundleRuntime;
  readiness: BundleReadiness;
  files: BundleFileHashes;
}

export interface BuildBundleInput {
  config: TournamentConfig;
  configText: string;
  pairsText: string;
  gamesText: string;
  endText: string | null;
  pgnText: string;
  ended: 'done' | 'stopped' | null;
  calibration: DeviceCalibration;
  engines: readonly ServedEngine[];
  books: readonly BookEntry[];
  runtime: BundleRuntime;
  submitter?: string;
  claimToken?: string;
  pool?: PoolKind;
  exportedAt?: string;
}

export interface BuiltBundle {
  blob: Blob;
  manifest: BundleManifest;
  filename: string;
}

export interface ParsedBundle {
  manifest: BundleManifest;
  config: TournamentConfig;
  /** Verified end status parsed from `end.json`, or null when `end.json` is absent. */
  ended: 'done' | 'stopped' | null;
  pairs: PairRecord[];
  games: GameRecord[];
  scanned: ScannedGame[];
  /** Drift report recomputed independently from games.jsonl during bundle ingest. */
  verifiedDrift: DriftReport;
  pgnText: string;
}

// ── hashing & provenance ────────────────────────────────────────────────────

const encoder = new TextEncoder();

/** Lowercase hex SHA-256 digest of a UTF-8 string (works in browser and Bun). */
export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const isPinnedSource = (source: string) =>
  source !== '' && source !== 'local' && source !== 'in browser';

/** Resolves unique entrant provenance records from the served engine list. */
export function resolveBundleEngines(
  entrants: readonly string[],
  served: readonly ServedEngine[],
): BundleEngine[] {
  const byId = new Map(served.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const out: BundleEngine[] = [];
  for (const id of entrants) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = byId.get(id);
    out.push({
      id,
      sha256: e?.sha256 ?? '',
      bytes: e?.bytes ?? null,
      source: e?.source ?? 'unknown',
      pinned: e ? isPinnedSource(e.source) && e.sha256.length > 0 : false,
    });
  }
  return out;
}

/** Resolves opening book provenance from the committed books.json list; null for start position. */
export function resolveBundleBook(
  bookId: string,
  catalog: readonly BookEntry[],
): BundleBook | null {
  if (!bookId) return null;
  const entry = catalog.find((b) => b.id === bookId);
  if (!entry) {
    return {
      id: bookId,
      sha256: null,
      commit: null,
      repo: null,
      positions: null,
      pinned: false,
    };
  }
  return {
    id: entry.id,
    sha256: entry.sha256,
    commit: entry.commit,
    repo: entry.repo,
    positions: entry.positions,
    pinned: entry.sha256.length > 0,
  };
}

// ── readiness assessment ────────────────────────────────────────────────────

/**
 * Evaluates WCRL submission readiness for a tournament. Browser export warns on unmet checks
 * without blocking export; the consolidator enforces hard acceptance gates.
 */
export function assessBundleReadiness(input: {
  config: TournamentConfig;
  games: readonly GameRecord[];
  ended: 'done' | 'stopped' | null;
  calibration: { concurrency: CalibrationSample | null; idle: CalibrationSample | null };
  drift: DriftReport;
  engines: readonly BundleEngine[];
  book: BundleBook | null;
  faultLimit?: number;
}): BundleReadiness {
  const faultLimit = input.faultLimit ?? BUNDLE_FAULT_LIMIT;
  const total = input.games.length;
  const forfeits = input.games.filter(
    (g) => g.result !== '1/2-1/2' && isForfeitReason(g.reason),
  ).length;
  const forfeitRate = total > 0 ? forfeits / total : 0;
  const timed = isTimedControl(input.config.control);
  const hasCal = input.calibration.concurrency !== null || input.calibration.idle !== null;
  const driftOk = input.drift.drops.length === 0 && input.drift.asymmetricPairs.length === 0;
  const unpinnedEngines = input.engines.filter((e) => !e.pinned).map((e) => e.id);
  const bookPinned = input.book?.pinned === true;

  const checks: BundleCheck[] = [
    {
      id: 'finished',
      ok: input.ended === 'done' && total > 0,
      label: 'Tournament finished',
      detail:
        input.ended === 'done' && total > 0
          ? `${total} games completed`
          : total === 0
            ? 'No games played'
            : 'Tournament is not finished',
    },
    {
      id: 'calibrated',
      ok: !timed || hasCal,
      label: 'Device calibrated',
      detail: !timed
        ? 'Fixed nodes or depth (no clock scaling)'
        : input.calibration.concurrency
          ? `Calibrated at ${input.calibration.concurrency.concurrency} concurrent (${input.calibration.concurrency.ratio.toFixed(2)}× CCRL)`
          : input.calibration.idle
            ? `Idle calibration only (${input.calibration.idle.ratio.toFixed(2)}× CCRL)`
            : 'No device calibration recorded in Settings',
    },
    {
      id: 'drift',
      ok: driftOk,
      label: 'No speed drift',
      detail: driftOk
        ? input.drift.measuredGames > 0
          ? `${input.drift.measuredGames} games checked`
          : 'No speed drift detected'
        : `${input.drift.drops.length} sustained drops, ${input.drift.asymmetricPairs.length} asymmetric pairs`,
    },
    {
      id: 'faults',
      ok: forfeitRate <= faultLimit,
      label: `Forfeits ≤ ${Math.round(faultLimit * 100)}%`,
      detail: `${forfeits} of ${total} (${(100 * forfeitRate).toFixed(1)}%)`,
    },
    {
      id: 'engines-pinned',
      ok: unpinnedEngines.length === 0,
      label: 'Pinned release engines',
      detail:
        unpinnedEngines.length === 0
          ? `${input.engines.length} manifest engines`
          : `Unpinned: ${unpinnedEngines.join(', ')}`,
    },
    {
      id: 'book-pinned',
      ok: bookPinned,
      label: 'Pinned opening book',
      detail: input.book?.pinned
        ? input.book.id
        : input.book
          ? `${input.book.id} (local book)`
          : 'Start position (no opening book)',
    },
    {
      id: 'paired',
      ok: input.config.paired,
      label: 'Color-swapped pairs',
      detail: input.config.paired ? 'Paired openings' : 'Single game per opening',
    },
  ];

  return {
    eligible: checks.every((c) => c.ok),
    checks,
    games: total,
    forfeits,
    forfeitRate,
  };
}

// ── manifest parsing ────────────────────────────────────────────────────────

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

function parseCheckId(raw: string): BundleCheckId {
  switch (raw) {
    case 'finished':
    case 'calibrated':
    case 'drift':
    case 'faults':
    case 'engines-pinned':
    case 'book-pinned':
    case 'paired':
      return raw;
    default:
      throw new Error(`unknown readiness check id: ${raw}`);
  }
}

const optNum = (r: Rec, k: string): number | null => {
  const v = r[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

function parseCalibrationSample(x: unknown): CalibrationSample | null {
  if (!isRec(x)) return null;
  const concurrency = optNum(x, 'concurrency');
  const nps = optNum(x, 'nps');
  const ratio = optNum(x, 'ratio');
  const nodes = optNum(x, 'nodes');
  const elapsedMs = optNum(x, 'elapsedMs');
  const threads = optNum(x, 'threads');
  if (
    concurrency === null ||
    nps === null ||
    ratio === null ||
    nodes === null ||
    elapsedMs === null ||
    threads === null ||
    typeof x.sha256 !== 'string' ||
    typeof x.measuredAt !== 'string' ||
    typeof x.inputMode !== 'string'
  ) {
    return null;
  }
  return {
    concurrency,
    nps,
    ratio,
    nodes,
    elapsedMs,
    sha256: x.sha256,
    measuredAt: x.measuredAt,
    inputMode: x.inputMode,
    threads,
  };
}

function parseEntrantDrift(x: unknown): EntrantDrift | null {
  if (!isRec(x)) return null;
  const entrant = optNum(x, 'entrant');
  const games = optNum(x, 'games');
  const baselineNps = optNum(x, 'baselineNps');
  const lowNps = optNum(x, 'lowNps');
  const recentNps = optNum(x, 'recentNps');
  const drop = optNum(x, 'drop');
  if (
    entrant === null ||
    games === null ||
    baselineNps === null ||
    lowNps === null ||
    recentNps === null ||
    drop === null
  ) {
    return null;
  }
  return { entrant, games, baselineNps, lowNps, recentNps, drop };
}

function parsePairAsymmetry(x: unknown): PairAsymmetry | null {
  if (!isRec(x)) return null;
  const pair = optNum(x, 'pair');
  const ratio = optNum(x, 'ratio');
  if (pair === null || ratio === null) return null;
  return { pair, ratio };
}

function parseManifest(text: string): BundleManifest {
  const raw = reqRec(JSON.parse(text), 'manifest');
  if (raw.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    throw new Error(`unsupported bundle schemaVersion: ${String(raw.schemaVersion)}`);
  }
  if (raw.kind !== BUNDLE_KIND) {
    throw new Error(`unexpected bundle kind: ${String(raw.kind)}`);
  }
  const pool = reqStr(raw, 'pool');
  if (pool !== 'wasi' && pool !== 'native') throw new Error(`unknown pool: ${pool}`);
  const filesRec = reqRec(raw.files, 'files');
  const files: BundleFileHashes = {
    config: reqStr(filesRec, 'config'),
    pairs: reqStr(filesRec, 'pairs'),
    games: reqStr(filesRec, 'games'),
    end: filesRec.end === null || filesRec.end === undefined ? null : reqStr(filesRec, 'end'),
    pgn: reqStr(filesRec, 'pgn'),
  };
  if (!Array.isArray(raw.engines)) throw new Error('manifest engines is not a list');
  const engines: BundleEngine[] = raw.engines.map((item) => {
    const e = reqRec(item, 'engine');
    return {
      id: reqStr(e, 'id'),
      sha256: reqStr(e, 'sha256'),
      bytes: typeof e.bytes === 'number' && Number.isFinite(e.bytes) ? e.bytes : null,
      source: reqStr(e, 'source'),
      pinned: e.pinned === true,
    };
  });
  let book: BundleBook | null = null;
  if (raw.book !== null && raw.book !== undefined) {
    const b = reqRec(raw.book, 'book');
    book = {
      id: reqStr(b, 'id'),
      sha256: typeof b.sha256 === 'string' ? b.sha256 : null,
      commit: typeof b.commit === 'string' ? b.commit : null,
      repo: typeof b.repo === 'string' ? b.repo : null,
      positions:
        typeof b.positions === 'number' && Number.isFinite(b.positions) ? b.positions : null,
      pinned: b.pinned === true,
    };
  }
  const runtimeRec = reqRec(raw.runtime, 'runtime');
  const runtime: BundleRuntime = {
    userAgent: reqStr(runtimeRec, 'userAgent'),
    hardwareConcurrency:
      typeof runtimeRec.hardwareConcurrency === 'number' ? runtimeRec.hardwareConcurrency : 1,
    crossOriginIsolated: runtimeRec.crossOriginIsolated === true,
    inputMode: reqStr(runtimeRec, 'inputMode'),
  };
  const readinessRec = reqRec(raw.readiness, 'readiness');
  const checksRaw = readinessRec.checks;
  if (!Array.isArray(checksRaw)) throw new Error('readiness.checks is not a list');
  const checks: BundleCheck[] = checksRaw.map((c) => {
    const cr = reqRec(c, 'check');
    return {
      id: parseCheckId(reqStr(cr, 'id')),
      ok: cr.ok === true,
      label: reqStr(cr, 'label'),
      detail: reqStr(cr, 'detail'),
    };
  });
  const readiness: BundleReadiness = {
    eligible: readinessRec.eligible === true,
    checks,
    games: typeof readinessRec.games === 'number' ? readinessRec.games : 0,
    forfeits: typeof readinessRec.forfeits === 'number' ? readinessRec.forfeits : 0,
    forfeitRate: typeof readinessRec.forfeitRate === 'number' ? readinessRec.forfeitRate : 0,
  };
  const calRec = isRec(raw.calibration) ? raw.calibration : {};
  const driftRec = isRec(raw.drift) ? raw.drift : {};
  const drops: EntrantDrift[] = [];
  if (Array.isArray(driftRec.drops)) {
    for (const item of driftRec.drops) {
      const parsed = parseEntrantDrift(item);
      if (parsed) drops.push(parsed);
    }
  }
  const asymmetricPairs: PairAsymmetry[] = [];
  if (Array.isArray(driftRec.asymmetricPairs)) {
    for (const item of driftRec.asymmetricPairs) {
      const parsed = parsePairAsymmetry(item);
      if (parsed) asymmetricPairs.push(parsed);
    }
  }
  const drift: DriftReport = {
    drops,
    asymmetricPairs,
    measuredGames: typeof driftRec.measuredGames === 'number' ? driftRec.measuredGames : 0,
  };
  return {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    kind: BUNDLE_KIND,
    exportedAt: reqStr(raw, 'exportedAt'),
    pool,
    tournamentId: reqStr(raw, 'tournamentId'),
    tournamentName: reqStr(raw, 'tournamentName'),
    ...(typeof raw.submitter === 'string' && raw.submitter ? { submitter: raw.submitter } : {}),
    ...(typeof raw.claimToken === 'string' && raw.claimToken ? { claimToken: raw.claimToken } : {}),
    calibration: {
      concurrency: parseCalibrationSample(calRec.concurrency),
      idle: parseCalibrationSample(calRec.idle),
    },
    drift,
    engines,
    book,
    runtime,
    readiness,
    files,
  };
}

// ── building & reading bundles ──────────────────────────────────────────────

/** Builds a self-contained submission bundle zip archive for one tournament. */
export async function buildBundleZip(input: BuildBundleInput): Promise<BuiltBundle> {
  const games = gamesOf(input.gamesText);
  const drift = analyzeDrift(input.config.control, games, input.config.paired);
  const calCon = input.calibration.concurrent[input.config.concurrency] ?? null;
  const calIdle = input.calibration.idle;
  const bundleEngines = resolveBundleEngines(input.config.entrants, input.engines);
  const bundleBook = resolveBundleBook(input.config.book, input.books);
  const readiness = assessBundleReadiness({
    config: input.config,
    games,
    ended: input.ended,
    calibration: { concurrency: calCon, idle: calIdle },
    drift,
    engines: bundleEngines,
    book: bundleBook,
  });

  const [configHash, pairsHash, gamesHash, endHash, pgnHash] = await Promise.all([
    sha256Text(input.configText),
    sha256Text(input.pairsText),
    sha256Text(input.gamesText),
    input.endText !== null ? sha256Text(input.endText) : Promise.resolve(null),
    sha256Text(input.pgnText),
  ]);

  const exportedAt = input.exportedAt ?? new Date().toISOString();
  const submitter = input.submitter?.trim();
  const claimToken = input.claimToken?.trim();
  const manifest: BundleManifest = {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    kind: BUNDLE_KIND,
    exportedAt,
    pool: input.pool ?? 'wasi',
    tournamentId: input.config.id,
    tournamentName: input.config.name,
    ...(submitter ? { submitter } : {}),
    ...(claimToken ? { claimToken } : {}),
    calibration: { concurrency: calCon, idle: calIdle },
    drift,
    engines: bundleEngines,
    book: bundleBook,
    runtime: input.runtime,
    readiness,
    files: {
      config: configHash,
      pairs: pairsHash,
      games: gamesHash,
      end: endHash,
      pgn: pgnHash,
    },
  };

  const parsedAt = Date.parse(exportedAt);
  const nowMs = Number.isFinite(parsedAt) ? parsedAt : Date.now();
  const manifestText = JSON.stringify(manifest, null, 2);
  const zipFiles: ZipFile[] = [
    { name: 'manifest.json', data: new Blob([manifestText]), modified: nowMs },
    { name: 'config.json', data: new Blob([input.configText]), modified: nowMs },
    { name: 'pairs.jsonl', data: new Blob([input.pairsText]), modified: nowMs },
    { name: 'games.jsonl', data: new Blob([input.gamesText]), modified: nowMs },
    { name: 'games.pgn', data: new Blob([input.pgnText]), modified: nowMs },
  ];
  if (input.endText !== null) {
    zipFiles.push({ name: 'end.json', data: new Blob([input.endText]), modified: nowMs });
  }
  const blob = await zipStored(zipFiles);
  const safeId = input.config.id.replaceAll(/[^A-Za-z0-9._-]+/g, '-');
  return { blob, manifest, filename: `${safeId}-bundle.zip` };
}

function parseEndStatus(text: string | null): 'done' | 'stopped' | null {
  if (text === null) return null;
  const raw = reqRec(JSON.parse(text), 'end.json');
  const status = raw.status;
  if (status === 'done' || status === 'stopped') return status;
  throw new Error(`unexpected end.json status: ${String(status)}`);
}

async function readBundleEntries(entries: ReadonlyMap<string, Blob>): Promise<ParsedBundle> {
  const readReq = async (name: string): Promise<string> => {
    const b = entries.get(name);
    if (!b) throw new Error(`bundle is missing ${name}`);
    return b.text();
  };
  const manifest = parseManifest(await readReq('manifest.json'));
  const configText = await readReq('config.json');
  const pairsText = await readReq('pairs.jsonl');
  const gamesText = await readReq('games.jsonl');
  const pgnText = await readReq('games.pgn');
  const endBlob = entries.get('end.json');
  const endText = endBlob ? await endBlob.text() : null;

  const [configHash, pairsHash, gamesHash, pgnHash, endHash] = await Promise.all([
    sha256Text(configText),
    sha256Text(pairsText),
    sha256Text(gamesText),
    sha256Text(pgnText),
    endText !== null ? sha256Text(endText) : Promise.resolve(null),
  ]);
  if (configHash !== manifest.files.config) throw new Error('config.json sha256 mismatch');
  if (pairsHash !== manifest.files.pairs) throw new Error('pairs.jsonl sha256 mismatch');
  if (gamesHash !== manifest.files.games) throw new Error('games.jsonl sha256 mismatch');
  if (pgnHash !== manifest.files.pgn) throw new Error('games.pgn sha256 mismatch');
  if (endHash !== manifest.files.end) throw new Error('end.json sha256 mismatch');

  const config = configOf(configText);
  if (config.id !== manifest.tournamentId) {
    throw new Error(`config id ${config.id} does not match manifest ${manifest.tournamentId}`);
  }
  const ended = parseEndStatus(endText);
  const pairs = pairsOf(pairsText);
  const games = gamesOf(gamesText);
  const scanned = scanHeaders(pgnText).games;
  const verifiedDrift = analyzeDrift(config.control, games, config.paired);
  return { manifest, config, ended, pairs, games, scanned, verifiedDrift, pgnText };
}

/** Reads and cryptographically verifies a submission bundle zip archive. */
export async function readBundleZip(zip: Blob): Promise<ParsedBundle> {
  return readBundleEntries(await unzipAll(zip));
}

// ── season packs ────────────────────────────────────────────────────────────

/**
 * Packs multiple tournament submission bundles into a single stored season archive
 * (`<leagueId>-s<N>-bundles.zip`) that `readBundlesFromZip` and `consolidate.ts` unpack automatically.
 */
export async function buildSeasonBundlePack(
  bundles: readonly BuiltBundle[],
  leagueId: string,
  seasonNumber: number,
): Promise<{ blob: Blob; filename: string }> {
  const nowMs = Date.now();
  const files: ZipFile[] = bundles.map((b) => ({
    name: b.filename,
    data: b.blob,
    modified: nowMs,
  }));
  const blob = await zipStored(files);
  const safeId = leagueId.replaceAll(/[^A-Za-z0-9._-]+/g, '-');
  return { blob, filename: `${safeId}-s${seasonNumber}-bundles.zip` };
}

/**
 * Reads either a single submission bundle zip (containing `manifest.json`) or a season bundle pack
 * (containing nested `*.zip` submission bundles), returning every verified bundle with its label.
 */
export async function readBundlesFromZip(
  zip: Blob,
  label: string,
): Promise<{ label: string; bundle: ParsedBundle }[]> {
  const entries = await unzipAll(zip);
  if (entries.has('manifest.json')) {
    return [{ label, bundle: await readBundleEntries(entries) }];
  }
  const inner = [...entries.entries()]
    .filter(([name]) => name.endsWith('.zip'))
    .toSorted(([a], [b]) => a.localeCompare(b));
  if (inner.length === 0) {
    throw new Error('bundle is missing manifest.json');
  }
  const out: { label: string; bundle: ParsedBundle }[] = [];
  for (const [name, blob] of inner) {
    try {
      out.push({ label: `${label}:${name}`, bundle: await readBundleZip(blob) });
    } catch (e) {
      throw new Error(`${name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
  return out;
}
