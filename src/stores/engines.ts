import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import {
  clearEngineCache,
  cloneWasiReport,
  hasFullInspection,
  inspectionFromStatic,
  loadEngineCache,
  persistEngineInspection,
  persistEngineWasi,
  pruneEngineCache,
  removeEngineCache,
  type EngineInspection,
  type WasiCheckReport,
} from '../engine/cache.ts';
import { kindsOf } from '../engine/filter.ts';
import { IN_BROWSER_SOURCE, parseServed, type ServedEngine } from '../engine/manifest.ts';
import {
  ProbeTimeoutError,
  declaresChess960,
  parseOptionsList,
  runCapabilityProbes,
  withProbeTimeout,
  type CapabilityProbeDriver,
} from '../engine/probe.ts';
import { UciEngine } from '../engine/uci.ts';
import {
  files,
  readFile,
  readText,
  removeFile,
  removeFolder,
  writeStream,
  writeText,
} from '../storage/opfs.ts';

// ── constants and types ──────────────────────────────────────────────────────

/** where the app serves the engines' files, below its base path */
const enginesBase = `${import.meta.env.BASE_URL}engines/`;

/** the OPFS folder of visitor-added WASI engines and their index */
export const USER_ENGINES = 'user-engines';
export const USER_ENGINES_LIST = 'list.json';
/** the OPFS folder of downloaded served `.wasm` builds (excluded from backups; re-fetched on demand) */
export const ENGINE_CACHE = 'engine-cache';

/** A visitor's checked WASI build kept in OPFS so it can play in Play and Tourneys. */
export interface UserEngine {
  /** engine id (unique across served and uploaded engines), used in Play and Tourneys */
  id: string;
  /** display name (UCI `id name` when reported, else `id`) */
  name: string;
  /** file name under `user-engines/`: `<id>.wasm`, or `<id>.<sha256 prefix>.wasm` for a replacement */
  wasm: string;
  bytes: number;
  sha256: string;
  /** ms since the epoch */
  added: number;
}

/** Live progress for a batch `inspectMany` run across uninspected or selected engines. */
export interface BatchInspectState {
  running: boolean;
  done: number;
  total: number;
  passed: number;
  failed: number;
  active: string[];
}

/** Live progress for a batch `downloadMany` run saving served `.wasm` builds into OPFS. */
export interface BatchDownloadState {
  running: boolean;
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  failed: number;
  active: string[];
}

/** Browser storage estimate for the origin, in bytes. */
export interface EngineStorage {
  usage: number;
  quota: number;
}

/** Default bounded concurrency for batch inspection (avoids RAM spikes across large NNUE builds). */
export const BATCH_INSPECT_CONCURRENCY = 2;
/** Default bounded concurrency for batch downloads into OPFS. */
export const BATCH_DOWNLOAD_CONCURRENCY = 2;

const STARTUP_TIMEOUT_MS = 30_000;
/** Inactivity timeout while streaming a served `.wasm` binary into browser storage. */
const CACHE_STALL_TIMEOUT_MS = 30_000;

class DownloadStallError extends Error {
  constructor(label: string, ms: number, options?: ErrorOptions) {
    super(`${label}: download stalled after ${Math.round(ms / 1000)} s`, options);
  }
}

type BlobUrlMap = Map<string, { sha256: string; url: string }>;

interface DownloadJobResult {
  url: string;
  saved: boolean;
  saveError?: Error;
}

interface DownloadJob {
  id: string;
  promise: Promise<DownloadJobResult>;
  ac: AbortController;
  activeCallers: number;
}

// ── helpers and validation ───────────────────────────────────────────────────

/** Content-addressed OPFS file name for a downloaded served engine release. */
export function cacheFileName(id: string, sha256: string): string {
  return `${id}.${sha256.slice(0, 12)}.wasm`;
}

/** Parses `<id>.<sha12>.wasm` back into its engine id and sha256 prefix, or null if malformed. */
function parseCacheFileName(name: string): { id: string; shaPrefix: string } | null {
  const m = /^(.+)\.([0-9a-f]{12})\.wasm$/.exec(name);
  if (!m?.[1] || !m[2]) return null;
  return { id: m[1], shaPrefix: m[2] };
}

/** Downloads a `.wasm` binary, aborting if no bytes arrive for `stallTimeoutMs` or `signal` aborts. */
export async function fetchWasmBytes(
  url: string,
  label: string,
  stallTimeoutMs = CACHE_STALL_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onExternalAbort = () => ac.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      ac.abort();
    }, stallTimeoutMs);
  };
  resetTimer();
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) throw new Error(`${label}: ${res.status} ${res.statusText}`);
    if (!res.body) {
      return new Uint8Array(await res.arrayBuffer());
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        resetTimer();
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out;
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (ac.signal.aborted) throw new DownloadStallError(label, stallTimeoutMs, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

const hasControlChar = (s: string) => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 0x20) return true;
  return false;
};

/** the engine Play and Tourneys start with: the newest served Ratchet build, else the last engine */
export function defaultEngine(list: readonly ServedEngine[]): ServedEngine | undefined {
  const own = list
    .filter((e) => kindsOf(e).includes('own'))
    .toSorted((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  return own.at(-1) ?? list.at(-1);
}

/** Whether `id` is a safe, non-empty engine identifier and OPFS file stem. */
export function isValidEngineId(id: string): boolean {
  if (!id || id !== id.trim() || id === '.' || id === '..') return false;
  if (/[/\\#?]/.test(id) || hasControlChar(id)) return false;
  return !/\.wasm$/i.test(id);
}

/** Derives a clean default engine id from an uploaded `.wasm` filename. */
export function defaultEngineId(fileName: string): string {
  const base = fileName
    .split(/[/\\]/)
    .at(-1)
    ?.replace(/\.wasm$/i, '')
    .trim();
  const printable = Array.from(base ?? '', (ch) => (ch.charCodeAt(0) < 0x20 ? '-' : ch)).join('');
  const cleaned = printable
    .replaceAll(/[\s/\\#?]+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^[.-]+|[.-]+$/g, '');
  return cleaned && isValidEngineId(cleaned) ? cleaned : 'engine';
}

export function isUserEngine(x: unknown): x is UserEngine {
  return (
    isRecord(x) &&
    typeof x.id === 'string' &&
    isValidEngineId(x.id) &&
    typeof x.name === 'string' &&
    typeof x.wasm === 'string' &&
    x.wasm.endsWith('.wasm') &&
    !/[/\\]/.test(x.wasm) &&
    typeof x.bytes === 'number' &&
    Number.isFinite(x.bytes) &&
    x.bytes > 0 &&
    typeof x.sha256 === 'string' &&
    x.sha256.length > 0 &&
    typeof x.added === 'number'
  );
}

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const message = (e: unknown) =>
  e instanceof DOMException && e.name === 'QuotaExceededError'
    ? "the browser's storage quota is full"
    : e instanceof Error
      ? e.message
      : String(e);

function toServedEngine(u: UserEngine): ServedEngine {
  return {
    id: u.id,
    name: u.name,
    version: null,
    wasm: u.wasm,
    bytes: u.bytes,
    sha256: u.sha256,
    source: IN_BROWSER_SOURCE,
    license: null,
  };
}

/** Runs `run` over `items` with bounded concurrency, stopping early when `isActive()` turns false. */
async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  isActive: () => boolean,
  run: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const width = Math.max(1, Math.min(concurrency, items.length));
  const worker = async (): Promise<void> => {
    while (isActive()) {
      const next = items[cursor++];
      if (next === undefined) return;
      await run(next);
    }
  };
  await Promise.all(Array.from({ length: width }, () => worker()));
}

function setBlobUrl(map: BlobUrlMap, id: string, sha256: string, file: Blob): string {
  const prev = map.get(id);
  if (prev?.sha256 === sha256) return prev.url;
  if (prev) URL.revokeObjectURL(prev.url);
  const url = URL.createObjectURL(file);
  map.set(id, { sha256, url });
  return url;
}

function revokeBlobUrl(map: BlobUrlMap, id: string): void {
  const prev = map.get(id);
  if (!prev) return;
  URL.revokeObjectURL(prev.url);
  map.delete(id);
}

// ── store state ──────────────────────────────────────────────────────────────

/**
 * The engines available in this app: served builds from `public/engines.json` (`engines.json` and
 * `engines.local.json`), visitor-added WASI builds stored in OPFS `user-engines/`, and shared UCI
 * inspections.
 */
export const useEngines = defineStore('engines', () => {
  const served = ref<ServedEngine[]>([]);
  const user = ref<UserEngine[]>([]);
  /** the host's Worker script, below enginesBase */
  const host = ref('');
  const error = ref('');
  const loaded = ref(false);
  const storage = ref<EngineStorage | null>(null);

  const servedIds = computed(() => new Set(served.value.map((e) => e.id)));
  const list = computed<ServedEngine[]>(() => [
    ...served.value,
    ...user.value.filter((u) => !servedIds.value.has(u.id)).map(toServedEngine),
  ]);

  /** shared UCI inspections across Engines, Play, and Tourneys, keyed by engine id */
  const inspections = reactive(new Map<string, EngineInspection>());
  const liveInspect = new Map<string, UciEngine>();
  const batchInspect = reactive<BatchInspectState>({
    running: false,
    done: 0,
    total: 0,
    passed: 0,
    failed: 0,
    active: [],
  });
  let batchToken = 0;
  /** OPFS-backed `blob:` URLs for visitor engines, keyed by engine id */
  const blobUrls: BlobUrlMap = new Map();
  /** OPFS-backed `blob:` URLs for downloaded served engines, keyed by engine id */
  const downloadedBlobUrls: BlobUrlMap = new Map();
  /** Size in bytes of each served engine downloaded to OPFS, keyed by engine id */
  const downloadedSizes = reactive(new Map<string, number>());
  /** Engine ids with an older downloaded build in OPFS whose manifest sha256 changed */
  const outdatedIds = reactive(new Set<string>());
  /** Stale OPFS filenames per outdated engine id, cleaned up on update or removal */
  const outdatedFiles = new Map<string, string[]>();
  /** True while `refresh()` is re-fetching `public/engines.json` */
  const checkingUpdates = ref(false);
  /** Timestamp (ms) of the last successful manifest refresh, or null */
  const lastCheckedAt = ref<number | null>(null);
  /** Engine ids currently being downloaded individually or in a batch */
  const downloadingIds = reactive(new Set<string>());
  /** Ref-count per engine id so overlapping downloads never clear `downloadingIds` early */
  const downloadingCounts = new Map<string, number>();
  /** Deduplicated in-flight downloads for served engines, keyed by `<id>:<sha256>` */
  const inFlightDownloads = new Map<string, DownloadJob>();
  /** Per-file OPFS mutation queue so two `writeStream` or `removeFile` calls never overlap */
  const cacheFileLocks = new Map<string, Promise<void>>();
  /** Bumped by `clearDownloads` so an in-flight download from before a clear does not repopulate OPFS */
  let downloadEpoch = 0;
  /** Bumped per engine by `removeDownload` so an in-flight download cannot repopulate a removed engine */
  const engineDownloadEpoch = new Map<string, number>();
  /** Monotonic counter incremented when a download commits to OPFS so `loadDownloads` keeps fresh writes */
  let downloadWriteGen = 0;
  const engineWriteGen = new Map<string, number>();
  let downloadsLoaded = false;

  const batchDownload = reactive<BatchDownloadState>({
    running: false,
    done: 0,
    total: 0,
    bytesDone: 0,
    bytesTotal: 0,
    failed: 0,
    active: [],
  });
  let batchDownloadToken = 0;
  let batchDownloadAc: AbortController | null = null;

  const downloadedCount = computed(() => downloadedSizes.size);
  const downloadedBytes = computed(() => {
    let total = 0;
    for (const n of downloadedSizes.values()) total += n;
    return total;
  });
  const outdatedCount = computed(() => outdatedIds.size);
  const isDownloaded = (id: string): boolean => downloadedSizes.has(id);
  const hasUpdate = (id: string): boolean => outdatedIds.has(id);

  let servedLoaded = false;
  let loading: Promise<void> | null = null;
  let userQueue: Promise<void> = Promise.resolve();

  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = userQueue.then(fn, fn);
    userQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function withCacheFileLock<T>(fileName: string, fn: () => Promise<T>): Promise<T> {
    const prev = cacheFileLocks.get(fileName) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const done = run.then(
      () => {
        if (cacheFileLocks.get(fileName) === done) cacheFileLocks.delete(fileName);
      },
      () => {
        if (cacheFileLocks.get(fileName) === done) cacheFileLocks.delete(fileName);
      },
    );
    cacheFileLocks.set(fileName, done);
    return run;
  }

  function beginDownloading(id: string): void {
    const next = (downloadingCounts.get(id) ?? 0) + 1;
    downloadingCounts.set(id, next);
    if (next === 1) downloadingIds.add(id);
  }

  function endDownloading(id: string): void {
    const next = (downloadingCounts.get(id) ?? 1) - 1;
    if (next <= 0) {
      downloadingCounts.delete(id);
      downloadingIds.delete(id);
    } else {
      downloadingCounts.set(id, next);
    }
  }

  const epochFor = (id: string): number => engineDownloadEpoch.get(id) ?? 0;

  function markDownloadWritten(id: string): void {
    engineWriteGen.set(id, ++downloadWriteGen);
  }

  // ── engine URLs and downloaded `.wasm` OPFS library ──────────────────────

  /** the direct URL of `engine`'s .wasm module (OPFS-backed blob URL when downloaded, else served path) */
  const wasmUrl = (engine: ServedEngine): string => {
    if (engine.source === IN_BROWSER_SOURCE) return blobUrls.get(engine.id)?.url ?? '';
    const dl = downloadedBlobUrls.get(engine.id);
    if (dl?.sha256 === engine.sha256) return dl.url;
    return `${enginesBase}${engine.wasm}`;
  };

  /** the Worker URL that runs `engine` in the host */
  const workerUrl = (engine: ServedEngine): string => {
    if (engine.source === IN_BROWSER_SOURCE) {
      return `${enginesBase}${host.value}#${blobUrls.get(engine.id)?.url ?? ''}`;
    }
    const dl = downloadedBlobUrls.get(engine.id);
    if (dl?.sha256 === engine.sha256) return `${enginesBase}${host.value}#${dl.url}`;
    return `${enginesBase}${host.value}#${engine.wasm}`;
  };

  async function estimate(): Promise<void> {
    const e = await (navigator as Partial<Navigator>).storage?.estimate().catch(() => undefined);
    storage.value =
      e?.usage !== undefined && e.quota !== undefined ? { usage: e.usage, quota: e.quota } : null;
  }

  async function clearOutdatedFor(id: string): Promise<void> {
    outdatedIds.delete(id);
    const oldFiles = outdatedFiles.get(id);
    outdatedFiles.delete(id);
    if (!oldFiles) return;
    for (const name of oldFiles) {
      await withCacheFileLock(name, () => removeFile([ENGINE_CACHE], name).catch(() => undefined));
    }
  }

  /**
   * Reads downloaded served `.wasm` files from OPFS, binds their `blob:` URLs, records outdated
   * builds whose manifest `sha256` changed, and drops orphaned files.
   */
  async function loadDownloads(): Promise<void> {
    const epoch = downloadEpoch;
    const startGen = downloadWriteGen;
    const startEngineEpochs = new Map(engineDownloadEpoch);
    const isActiveOrFresh = (id: string) =>
      downloadingIds.has(id) || (engineWriteGen.get(id) ?? 0) > startGen;
    const isEngineEpochUnchanged = (id: string) =>
      epoch === downloadEpoch && epochFor(id) === (startEngineEpochs.get(id) ?? 0);
    try {
      const byFile = new Map(served.value.map((e) => [cacheFileName(e.id, e.sha256), e] as const));
      const servedById = new Map(served.value.map((e) => [e.id, e] as const));
      const entries = await files([ENGINE_CACHE]);
      if (epoch !== downloadEpoch) return;
      const seen = new Set<string>();
      const unmatched: string[] = [];
      for (const name of entries) {
        const engine = byFile.get(name);
        if (!engine) {
          unmatched.push(name);
          continue;
        }
        if (isActiveOrFresh(engine.id)) {
          seen.add(engine.id);
          continue;
        }
        const file = await readFile([ENGINE_CACHE], name);
        if (epoch !== downloadEpoch) return;
        if (isActiveOrFresh(engine.id)) {
          seen.add(engine.id);
          continue;
        }
        if (!isEngineEpochUnchanged(engine.id)) continue;
        if (!file || (engine.bytes !== null && engine.bytes > 0 && file.size !== engine.bytes)) {
          await withCacheFileLock(name, async () => {
            if (!isActiveOrFresh(engine.id) && isEngineEpochUnchanged(engine.id)) {
              await removeFile([ENGINE_CACHE], name).catch(() => undefined);
            }
          });
          continue;
        }
        seen.add(engine.id);
        setBlobUrl(downloadedBlobUrls, engine.id, engine.sha256, file);
        downloadedSizes.set(engine.id, file.size);
      }

      const nextOutdated = new Map<string, string[]>();
      for (const name of unmatched) {
        const parsed = parseCacheFileName(name);
        const current = parsed ? servedById.get(parsed.id) : undefined;
        if (
          parsed &&
          current &&
          !seen.has(parsed.id) &&
          !isActiveOrFresh(parsed.id) &&
          !nextOutdated.has(parsed.id)
        ) {
          // Keep one stale file marker per updated engine so update availability persists across reloads
          nextOutdated.set(parsed.id, [name]);
        } else {
          await removeFile([ENGINE_CACHE], name).catch(() => undefined);
        }
      }

      for (const id of downloadedBlobUrls.keys()) {
        if (!seen.has(id) && !isActiveOrFresh(id)) revokeBlobUrl(downloadedBlobUrls, id);
      }
      for (const id of downloadedSizes.keys()) {
        if (!seen.has(id) && !isActiveOrFresh(id)) downloadedSizes.delete(id);
      }
      for (const id of outdatedIds) {
        if (!nextOutdated.has(id) && !isActiveOrFresh(id)) {
          outdatedIds.delete(id);
          outdatedFiles.delete(id);
        }
      }
      for (const [id, names] of nextOutdated) {
        if (!isActiveOrFresh(id)) {
          outdatedIds.add(id);
          outdatedFiles.set(id, names);
        }
      }
      downloadsLoaded = true;
    } catch {
      // OPFS unavailable in restricted contexts; keep served HTTP URLs usable
    }
  }

  /** Attaches one caller to a shared download job, aborting the job only if all callers abort. */
  async function awaitDownloadJob(
    key: string,
    job: DownloadJob,
    signal?: AbortSignal,
  ): Promise<DownloadJobResult> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    job.activeCallers++;
    let released = false;
    const release = (abortIfEmpty: boolean) => {
      if (released) return;
      released = true;
      job.activeCallers--;
      if (abortIfEmpty && job.activeCallers <= 0) {
        job.ac.abort();
        if (inFlightDownloads.get(key) === job) inFlightDownloads.delete(key);
      }
    };

    if (!signal) {
      try {
        return await job.promise;
      } finally {
        release(false);
      }
    }

    return new Promise<DownloadJobResult>((resolve, reject) => {
      const onAbort = () => {
        release(true);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      job.promise.then(
        (res) => {
          signal.removeEventListener('abort', onAbort);
          release(false);
          if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
          else resolve(res);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          release(false);
          if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
          else reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }

  /**
   * Ensures `engine`'s `.wasm` is downloaded in OPFS and returns its disk-backed `blob:` URL.
   * Deduplicates concurrent downloads per engine hash across all callers (including those with an
   * `AbortSignal`) and falls back to the served URL when OPFS is unavailable or full (unless
   * `opts.requireSave` is set).
   */
  async function ensureWasmUrl(
    engine: ServedEngine,
    opts: { signal?: AbortSignal; requireSave?: boolean } = {},
  ): Promise<string> {
    if (engine.source === IN_BROWSER_SOURCE) return blobUrls.get(engine.id)?.url ?? '';
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const dl = downloadedBlobUrls.get(engine.id);
    if (dl?.sha256 === engine.sha256) return dl.url;

    const key = `${engine.id}:${engine.sha256}`;
    const fallback = `${enginesBase}${engine.wasm}`;
    const fileName = cacheFileName(engine.id, engine.sha256);

    let job = inFlightDownloads.get(key);
    if (!job) {
      const ac = new AbortController();
      const epoch = downloadEpoch;
      const engineEpoch = epochFor(engine.id);
      const isCancelled = () =>
        epoch !== downloadEpoch || engineEpoch !== epochFor(engine.id) || ac.signal.aborted;

      const run = async (): Promise<DownloadJobResult> => {
        beginDownloading(engine.id);
        try {
          // Another tab may already have written this exact release into OPFS
          try {
            const existing = await readFile([ENGINE_CACHE], fileName);
            if (
              existing &&
              (engine.bytes === null || engine.bytes <= 0 || existing.size === engine.bytes)
            ) {
              if (isCancelled()) return { url: fallback, saved: false };
              const url = setBlobUrl(downloadedBlobUrls, engine.id, engine.sha256, existing);
              downloadedSizes.set(engine.id, existing.size);
              markDownloadWritten(engine.id);
              await clearOutdatedFor(engine.id);
              return { url, saved: true };
            }
          } catch {
            // OPFS unavailable; continue to fetch below
          }

          let wasmBytes: Uint8Array<ArrayBuffer>;
          try {
            wasmBytes = await fetchWasmBytes(
              fallback,
              engine.wasm,
              CACHE_STALL_TIMEOUT_MS,
              ac.signal,
            );
          } catch (err) {
            if (!(err instanceof DownloadStallError)) throw err;
            wasmBytes = await fetchWasmBytes(
              fallback,
              engine.wasm,
              CACHE_STALL_TIMEOUT_MS,
              ac.signal,
            );
          }

          if (engine.sha256) {
            const got = hex(await crypto.subtle.digest('SHA-256', wasmBytes));
            if (got !== engine.sha256) {
              throw new Error(`${engine.wasm} hashes to ${got}, expected ${engine.sha256}`);
            }
          }

          if (isCancelled()) return { url: fallback, saved: false };

          return await withCacheFileLock(fileName, async (): Promise<DownloadJobResult> => {
            if (isCancelled()) return { url: fallback, saved: false };
            try {
              const blob = new Blob([wasmBytes], { type: 'application/wasm' });
              await writeStream([ENGINE_CACHE], fileName, blob.stream());
              if (isCancelled()) {
                await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
                return { url: fallback, saved: false };
              }
              const file = await readFile([ENGINE_CACHE], fileName);
              if (isCancelled()) {
                await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
                return { url: fallback, saved: false };
              }
              if (!file || file.size !== wasmBytes.byteLength) {
                await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
                return {
                  url: fallback,
                  saved: false,
                  saveError: new Error('the downloaded .wasm could not be read back'),
                };
              }
              const url = setBlobUrl(downloadedBlobUrls, engine.id, engine.sha256, file);
              downloadedSizes.set(engine.id, file.size);
              markDownloadWritten(engine.id);
              await clearOutdatedFor(engine.id);
              void estimate();
              return { url, saved: true };
            } catch (err) {
              await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
              return {
                url: fallback,
                saved: false,
                saveError: new Error(message(err), { cause: err }),
              };
            }
          });
        } finally {
          endDownloading(engine.id);
          if (inFlightDownloads.get(key)?.ac === ac) inFlightDownloads.delete(key);
        }
      };

      const promise = run();
      // Prevent unhandled rejection when every attached caller aborts before the job settles
      promise.catch(() => undefined);
      job = { id: engine.id, promise, ac, activeCallers: 0 };
      inFlightDownloads.set(key, job);
    }

    const result = await awaitDownloadJob(key, job, opts.signal);
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (opts.requireSave && (!result.saved || !downloadedSizes.has(engine.id))) {
      throw result.saveError ?? new Error(`${engine.wasm} was not saved to browser storage`);
    }
    return result.url;
  }

  /** Ensures `engine`'s `.wasm` is downloaded in OPFS and returns its Worker URL. */
  async function ensureWorkerUrl(engine: ServedEngine): Promise<string> {
    if (engine.source === IN_BROWSER_SOURCE) {
      return `${enginesBase}${host.value}#${blobUrls.get(engine.id)?.url ?? ''}`;
    }
    const wasm = await ensureWasmUrl(engine);
    const target = wasm === `${enginesBase}${engine.wasm}` ? engine.wasm : wasm;
    return `${enginesBase}${host.value}#${target}`;
  }

  /** Explicitly downloads one served engine build into browser storage (OPFS). */
  async function downloadEngine(engine: ServedEngine): Promise<void> {
    if (engine.source === IN_BROWSER_SOURCE) return;
    await ensureWasmUrl(engine, { requireSave: true });
  }

  /** Removes one downloaded served engine from browser storage (OPFS) without affecting its manifest entry. */
  async function removeDownload(id: string): Promise<void> {
    const engine = served.value.find((e) => e.id === id);
    engineDownloadEpoch.set(id, epochFor(id) + 1);
    for (const [k, v] of inFlightDownloads.entries()) {
      if (v.id === id) inFlightDownloads.delete(k);
    }
    revokeBlobUrl(downloadedBlobUrls, id);
    downloadedSizes.delete(id);
    if (engine) {
      const fileName = cacheFileName(engine.id, engine.sha256);
      await withCacheFileLock(fileName, () =>
        removeFile([ENGINE_CACHE], fileName).catch(() => undefined),
      );
    }
    await clearOutdatedFor(id);
    await estimate();
  }

  /** Cancels any active batch download and aborts its in-flight fetches. */
  function stopBatchDownload(): void {
    batchDownloadToken++;
    batchDownloadAc?.abort();
    batchDownloadAc = null;
    batchDownload.running = false;
    batchDownload.active = [];
  }

  /**
   * Downloads served engines in `targets` that are not yet in OPFS with bounded concurrency,
   * tracking file count and byte progress so stopping leaves completed downloads intact.
   */
  async function downloadMany(
    targets: readonly ServedEngine[],
    opts: { concurrency?: number } = {},
  ): Promise<void> {
    const todo = targets.filter(
      (e) => e.source !== IN_BROWSER_SOURCE && !downloadedSizes.has(e.id),
    );
    if (todo.length === 0) return;

    stopBatchDownload();
    const myToken = ++batchDownloadToken;
    const ac = new AbortController();
    batchDownloadAc = ac;
    batchDownload.running = true;
    batchDownload.done = 0;
    batchDownload.total = todo.length;
    batchDownload.bytesDone = 0;
    batchDownload.bytesTotal = todo.reduce((n, e) => n + (e.bytes ?? 0), 0);
    batchDownload.failed = 0;
    batchDownload.active = [];

    try {
      await runPool(
        todo,
        opts.concurrency ?? BATCH_DOWNLOAD_CONCURRENCY,
        () => myToken === batchDownloadToken,
        async (next) => {
          batchDownload.active = [...batchDownload.active, next.id];
          try {
            await ensureWasmUrl(next, { signal: ac.signal, requireSave: true });
            if (myToken !== batchDownloadToken) return;
            batchDownload.done++;
            batchDownload.bytesDone += downloadedSizes.get(next.id) ?? next.bytes ?? 0;
          } catch {
            if (myToken !== batchDownloadToken) return;
            batchDownload.done++;
            batchDownload.failed++;
          } finally {
            batchDownload.active = batchDownload.active.filter((id) => id !== next.id);
          }
        },
      );
    } finally {
      if (myToken === batchDownloadToken) {
        batchDownloadAc = null;
        batchDownload.running = false;
        batchDownload.active = [];
      }
    }
  }

  /** Removes all downloaded served `.wasm` builds from OPFS and revokes their `blob:` URLs. */
  async function clearDownloads(): Promise<void> {
    stopBatchDownload();
    downloadEpoch++;
    inFlightDownloads.clear();
    for (const id of downloadedBlobUrls.keys()) revokeBlobUrl(downloadedBlobUrls, id);
    downloadedSizes.clear();
    outdatedIds.clear();
    outdatedFiles.clear();
    await removeFolder([], ENGINE_CACHE).catch(() => undefined);
    await estimate();
  }

  // ── manifest and visitor engines ─────────────────────────────────────────

  function hydrateInspections(entries: readonly ServedEngine[]): void {
    const saved = loadEngineCache();
    for (const e of entries) {
      const entry = saved[e.id];
      if (entry && entry.sha256 === e.sha256 && entry.inspection && !inspections.has(e.id)) {
        const cloned = structuredClone(entry.inspection);
        if (!cloned.source) cloned.source = 'browser';
        inspections.set(e.id, reactive(cloned));
      }
      const cur = inspections.get(e.id);
      if (e.probe && (!cur || (cur.state === 'done' && !hasFullInspection(cur)))) {
        inspections.set(e.id, reactive(inspectionFromStatic(e.probe)));
      }
    }
  }

  /** Reads visitor-added WASI engines from OPFS and binds their `blob:` URLs. */
  async function loadUser(): Promise<void> {
    try {
      const raw = await readText([USER_ENGINES], USER_ENGINES_LIST);
      const parsed: unknown = JSON.parse(raw ?? '[]');
      const kept: UserEngine[] = [];
      const seen = new Set<string>();
      for (const u of Array.isArray(parsed) ? parsed.filter(isUserEngine) : []) {
        if (seen.has(u.id)) continue;
        const file = await readFile([USER_ENGINES], u.wasm);
        if (!file || file.size !== u.bytes) continue;
        seen.add(u.id);
        setBlobUrl(blobUrls, u.id, u.sha256, file);
        kept.push(u);
      }
      for (const id of blobUrls.keys()) {
        if (!seen.has(id)) revokeBlobUrl(blobUrls, id);
      }
      user.value = kept.toSorted((a, b) => a.id.localeCompare(b.id));
    } catch {
      // OPFS unavailable in restricted contexts; keep served engines usable
    }
  }

  function pruneStaleCache(): void {
    if (!servedLoaded) return;
    pruneEngineCache(new Map(list.value.map((e) => [e.id, e.sha256])));
  }

  async function load(opts: { refreshDownloads?: boolean } = {}): Promise<void> {
    if (loading) {
      await loading;
      if (!opts.refreshDownloads) return;
    }
    loading = (async () => {
      if (!servedLoaded) {
        try {
          const res = await fetch(`${import.meta.env.BASE_URL}engines.json`, { cache: 'no-cache' });
          if (!res.ok) throw new Error(`engines.json: ${res.status} ${res.statusText}`);
          const parsed = parseServed(await res.text());
          host.value = parsed.host;
          served.value = parsed.engines;
          servedLoaded = true;
          error.value = '';
        } catch (e) {
          error.value = e instanceof Error ? e.message : String(e);
        }
      }
      await loadUser();
      if (servedLoaded && (!downloadsLoaded || opts.refreshDownloads)) await loadDownloads();
      loaded.value = servedLoaded || user.value.length > 0;
      hydrateInspections(list.value);
      pruneStaleCache();
      await estimate();
    })();
    try {
      await loading;
    } finally {
      loading = null;
    }
  }

  /**
   * Re-fetches `public/engines.json` bypassing HTTP cache, updates the served manifest, flags any
   * previously downloaded builds whose `sha256` changed, and prunes stale cache entries.
   */
  async function refresh(): Promise<{ added: number; updated: number; removed: number }> {
    if (checkingUpdates.value) return { added: 0, updated: 0, removed: 0 };
    checkingUpdates.value = true;
    try {
      const prevById = new Map(served.value.map((e) => [e.id, e] as const));
      const res = await fetch(`${import.meta.env.BASE_URL}engines.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`engines.json: ${res.status} ${res.statusText}`);
      const parsed = parseServed(await res.text());
      const nextById = new Map(parsed.engines.map((e) => [e.id, e] as const));

      let added = 0;
      let updated = 0;
      let removed = 0;
      const changedIds: string[] = [];

      for (const [id, next] of nextById) {
        const prev = prevById.get(id);
        if (!prev) {
          added++;
        } else if (prev.sha256 !== next.sha256) {
          updated++;
          changedIds.push(id);
        }
      }
      for (const id of prevById.keys()) {
        if (!nextById.has(id)) {
          removed++;
          changedIds.push(id);
        }
      }

      host.value = parsed.host;
      served.value = parsed.engines;
      servedLoaded = true;
      error.value = '';

      for (const id of changedIds) {
        liveInspect.get(id)?.terminate();
        liveInspect.delete(id);
        inspections.delete(id);
        revokeBlobUrl(downloadedBlobUrls, id);
        downloadedSizes.delete(id);
      }

      await loadDownloads();
      loaded.value = true;
      hydrateInspections(list.value);
      pruneStaleCache();
      lastCheckedAt.value = Date.now();
      await estimate();
      return { added, updated, removed };
    } finally {
      checkingUpdates.value = false;
    }
  }

  /**
   * Saves a checked visitor WASI build into OPFS `user-engines/` so it joins Play, Tourneys,
   * and Engines. Throws on invalid ID, served-ID collision, or duplicate ID without `replace`.
   */
  function addUser(input: {
    id: string;
    name: string;
    bytes: Uint8Array;
    wasi?: WasiCheckReport;
    replace?: boolean;
  }): Promise<ServedEngine> {
    return serial(async () => {
      const id = input.id.trim();
      if (!isValidEngineId(id)) throw new Error('Invalid engine ID');
      if (servedIds.value.has(id)) {
        throw new Error(`${id} is already a served engine; choose another ID`);
      }
      const existing = user.value.find((u) => u.id === id);
      if (existing && !input.replace) {
        throw new Error(`${id} is already uploaded; choose Replace or another ID`);
      }

      const copy = new Uint8Array(input.bytes);
      const sha256 = hex(await crypto.subtle.digest('SHA-256', copy));
      // a replacement goes to another file name, so a failed write leaves the old build whole
      const defaultWasm = `${id}.wasm`;
      const wasm =
        existing?.wasm === defaultWasm ? `${id}.${sha256.slice(0, 8)}.wasm` : defaultWasm;
      const entry: UserEngine = {
        id,
        name: input.name.trim() || id,
        wasm,
        bytes: copy.byteLength,
        sha256,
        added: Date.now(),
      };

      try {
        const blob = new Blob([copy], { type: 'application/wasm' });
        await writeStream([USER_ENGINES], wasm, blob.stream());
        const file = await readFile([USER_ENGINES], wasm);
        if (!file || file.size !== copy.byteLength) {
          throw new Error('the saved .wasm file could not be read back');
        }
        const next = [...user.value.filter((u) => u.id !== id), entry].toSorted((a, b) =>
          a.id.localeCompare(b.id),
        );
        await writeText([USER_ENGINES], USER_ENGINES_LIST, JSON.stringify(next));
        if (existing && existing.wasm !== wasm) {
          await removeFile([USER_ENGINES], existing.wasm).catch(() => undefined);
        }
        setBlobUrl(blobUrls, id, sha256, file);
        if (existing && existing.sha256 !== sha256) {
          liveInspect.get(id)?.terminate();
          liveInspect.delete(id);
          inspections.delete(id);
          removeEngineCache(id);
        }
        if (input.wasi?.state === 'pass') {
          persistEngineWasi(id, sha256, {
            ...cloneWasiReport(input.wasi),
            fileName: wasm,
            size: copy.byteLength,
          });
        }
        user.value = next;
        await estimate();
        return toServedEngine(entry);
      } catch (e) {
        await removeFile([USER_ENGINES], wasm).catch(() => undefined);
        throw new Error(`${id} was not added: ${message(e)}`, { cause: e });
      }
    });
  }

  /** Removes a visitor-added engine from OPFS, revoking its blob URL and dropping its cache. */
  function removeUser(id: string): Promise<void> {
    return serial(async () => {
      const existing = user.value.find((u) => u.id === id);
      if (!existing) return;
      const next = user.value.filter((u) => u.id !== id);
      await writeText([USER_ENGINES], USER_ENGINES_LIST, JSON.stringify(next));
      await removeFile([USER_ENGINES], existing.wasm).catch(() => undefined);
      liveInspect.get(id)?.terminate();
      liveInspect.delete(id);
      inspections.delete(id);
      removeEngineCache(id);
      revokeBlobUrl(blobUrls, id);
      user.value = next;
      await estimate();
    });
  }

  /** Drops then adds entries of the visitor engines list, as a backup merge asks. */
  function mergeList(drop: readonly string[], put: readonly UserEngine[]): Promise<void> {
    return serial(async () => {
      const raw = await readText([USER_ENGINES], USER_ENGINES_LIST);
      const saved: unknown = JSON.parse(raw ?? '[]');
      const kept = (Array.isArray(saved) ? saved.filter(isUserEngine) : []).filter(
        (e) => !drop.includes(e.id) && !put.some((p) => p.id === e.id),
      );
      for (const id of [...drop, ...put.map((p) => p.id)]) {
        liveInspect.get(id)?.terminate();
        liveInspect.delete(id);
        inspections.delete(id);
        removeEngineCache(id);
        revokeBlobUrl(blobUrls, id);
      }
      await writeText(
        [USER_ENGINES],
        USER_ENGINES_LIST,
        JSON.stringify([...kept, ...put].toSorted((a, b) => a.id.localeCompare(b.id))),
      );
      await loadUser();
      hydrateInspections(list.value);
      await estimate();
    });
  }

  // ── UCI inspection and capability probes ─────────────────────────────────

  /** Records a completed UCI inspection (e.g. from a speed probe) and persists it, keeping any probes already cached. */
  function recordInspection(e: ServedEngine, insp: EngineInspection): void {
    const prev = inspections.get(e.id);
    const merged: EngineInspection = {
      ...insp,
      ...(insp.nodesProbe === undefined && prev?.nodesProbe ? { nodesProbe: prev.nodesProbe } : {}),
      ...(insp.clockProbe === undefined && prev?.clockProbe ? { clockProbe: prev.clockProbe } : {}),
      ...(insp.chess960Probe === undefined && prev?.chess960Probe
        ? { chess960Probe: prev.chess960Probe }
        : {}),
    };
    const state = reactive(merged);
    inspections.set(e.id, state);
    persistEngineInspection(e.id, e.sha256, state);
  }

  /**
   * Starts `e` once to read its UCI identity, option list, brief timed-search (`go movetime`)
   * + `info nps` telemetry, and `go nodes` support, caching the result by sha256.
   * Reuses an existing full or in-flight inspection unless `force` is true.
   */
  async function inspect(e: ServedEngine, force = false): Promise<EngineInspection> {
    const existing = inspections.get(e.id);
    if (!force && existing && (existing.state === 'loading' || hasFullInspection(existing))) {
      return existing;
    }
    liveInspect.get(e.id)?.terminate();
    const state: EngineInspection = reactive({
      state: 'loading',
      idName: '',
      idAuthor: '',
      startMs: null,
      options: [],
      error: '',
    });
    inspections.set(e.id, state);
    const isCurrent = () => inspections.get(e.id) === state;
    let engine: UciEngine | null = null;

    try {
      // Inspect uses the downloaded OPFS copy when present and otherwise streams without saving
      const url = workerUrl(e);
      if (!isCurrent()) return state;
      const t0 = performance.now();
      engine = new UciEngine(url);
      liveInspect.set(e.id, engine);
      const id = await withProbeTimeout(engine.identify(), STARTUP_TIMEOUT_MS);
      await withProbeTimeout(engine.ready(), STARTUP_TIMEOUT_MS);
      if (!isCurrent()) return state;
      state.idName = id.name;
      state.idAuthor = id.author;
      state.startMs = performance.now() - t0;
      state.options = parseOptionsList(id.options);

      const driver: CapabilityProbeDriver = {
        async prepare(timeoutMs, commands = []) {
          if (!isCurrent() || !engine) throw new DOMException('Aborted', 'AbortError');
          for (const cmd of commands) engine.send(cmd);
          engine.send('ucinewgame');
          await withProbeTimeout(engine.ready(), timeoutMs);
        },
        async search(position, limits, timeoutMs, onInfo) {
          if (!isCurrent() || !engine) throw new DOMException('Aborted', 'AbortError');
          const best = await withProbeTimeout(engine.go(position, limits, onInfo), timeoutMs);
          return best.move;
        },
        async respawn() {
          engine?.terminate();
          if (!isCurrent()) throw new DOMException('Aborted', 'AbortError');
          const respawnUrl = workerUrl(e);
          engine = new UciEngine(respawnUrl);
          liveInspect.set(e.id, engine);
          await withProbeTimeout(engine.identify(), STARTUP_TIMEOUT_MS);
          await withProbeTimeout(engine.ready(), STARTUP_TIMEOUT_MS);
          if (!isCurrent()) throw new DOMException('Aborted', 'AbortError');
        },
      };

      const { clockProbe, nodesProbe, chess960Probe } = await runCapabilityProbes(
        driver,
        undefined,
        declaresChess960(state.options),
      );
      if (!isCurrent()) return state;

      state.source = 'browser';
      state.clockProbe = clockProbe;
      state.nodesProbe = nodesProbe;
      if (chess960Probe) state.chess960Probe = chess960Probe;
      state.state = 'done';
      persistEngineInspection(e.id, e.sha256, state);
    } catch (err) {
      if (isCurrent()) {
        state.error =
          err instanceof ProbeTimeoutError
            ? `Timed out after ${Math.round(STARTUP_TIMEOUT_MS / 1000)} s`
            : err instanceof Error
              ? err.message
              : String(err);
        state.state = 'failed';
      }
    } finally {
      engine?.terminate();
      if (engine && liveInspect.get(e.id) === engine) liveInspect.delete(e.id);
    }
    return state;
  }

  /** Clears persisted UCI inspections, speed probes, and WASI checks, keeping manifest baselines. */
  function clearCache(): void {
    stopBatchInspect();
    for (const w of liveInspect.values()) w.terminate();
    liveInspect.clear();
    inspections.clear();
    clearEngineCache();
    hydrateInspections(list.value);
  }

  /** Cancels any active batch inspection and terminates its in-flight Workers. */
  function stopBatchInspect(): void {
    batchToken++;
    for (const id of batchInspect.active) {
      liveInspect.get(id)?.terminate();
      liveInspect.delete(id);
      const cur = inspections.get(id);
      if (cur?.state === 'loading') inspections.delete(id);
    }
    batchInspect.running = false;
    batchInspect.active = [];
  }

  /**
   * Inspects `targets` with bounded concurrency (`BATCH_INSPECT_CONCURRENCY`), persisting each
   * engine to `ratchet-ui.engine-cache` as it finishes so stopping is resumable.
   */
  async function inspectMany(
    targets: readonly ServedEngine[],
    opts: { force?: boolean; concurrency?: number } = {},
  ): Promise<void> {
    const todo = opts.force
      ? [...targets]
      : targets.filter((e) => !hasFullInspection(inspections.get(e.id)));
    if (todo.length === 0) return;

    stopBatchInspect();
    const myToken = ++batchToken;
    batchInspect.running = true;
    batchInspect.done = 0;
    batchInspect.total = todo.length;
    batchInspect.passed = 0;
    batchInspect.failed = 0;
    batchInspect.active = [];

    try {
      await runPool(
        todo,
        opts.concurrency ?? BATCH_INSPECT_CONCURRENCY,
        () => myToken === batchToken,
        async (next) => {
          batchInspect.active = [...batchInspect.active, next.id];
          try {
            const res = await inspect(next, opts.force ?? false);
            if (myToken !== batchToken) return;
            batchInspect.done++;
            if (
              res.state === 'done' &&
              res.nodesProbe?.status === 'pass' &&
              res.clockProbe?.status === 'pass'
            ) {
              batchInspect.passed++;
            } else {
              batchInspect.failed++;
            }
          } finally {
            batchInspect.active = batchInspect.active.filter((id) => id !== next.id);
          }
        },
      );
    } finally {
      if (myToken === batchToken) {
        batchInspect.running = false;
        batchInspect.active = [];
      }
    }
  }

  return {
    served,
    user,
    list,
    host,
    error,
    loaded,
    storage,
    downloadedSizes,
    downloadedCount,
    downloadedBytes,
    outdatedIds,
    outdatedCount,
    checkingUpdates,
    lastCheckedAt,
    downloadingIds,
    batchDownload,
    inspections,
    batchInspect,
    isDownloaded,
    hasUpdate,
    load,
    refresh,
    addUser,
    removeUser,
    mergeList,
    downloadEngine,
    removeDownload,
    downloadMany,
    stopBatchDownload,
    clearDownloads,
    clearCache,
    inspect,
    inspectMany,
    stopBatchInspect,
    recordInspection,
    workerUrl,
    wasmUrl,
    ensureWorkerUrl,
    ensureWasmUrl,
  };
});
