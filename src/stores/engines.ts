import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import {
  CAPABILITY_PROBE_TIMEOUT_MS,
  CLOCK_PROBE_MS,
  NODES_PROBE_TARGET,
  cloneWasiReport,
  evaluateClockProbe,
  evaluateNodesProbe,
  hasFullInspection,
  loadEngineCache,
  persistEngineInspection,
  persistEngineWasi,
  removeEngineCache,
  type ClockProbe,
  type EngineInspection,
  type NodesProbe,
  type WasiCheckReport,
} from '../engine/cache.ts';
import { parseServed, type ServedEngine } from '../engine/manifest.ts';
import { parseOptionsList } from '../engine/options.ts';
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

/** where the app serves the engines' files, below its base path */
const enginesBase = `${import.meta.env.BASE_URL}engines/`;

/** the OPFS folder of visitor-added WASI engines and their index */
export const USER_ENGINES = 'user-engines';
export const USER_ENGINES_LIST = 'list.json';
/** the OPFS folder of cached served `.wasm` builds (excluded from backups; re-fetched on demand) */
export const ENGINE_CACHE = 'engine-cache';
/** `ServedEngine.source` for a visitor's build stored in browser OPFS (distinct from `local`) */
export const IN_BROWSER_SOURCE = 'in browser';

/** A visitor's checked WASI build kept in OPFS so it can play in Play and Tourneys. */
export interface UserEngine {
  /** engine id (unique across served and in-browser engines), used in Play and Tourneys */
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

/** Default bounded concurrency for `Inspect all` (avoids RAM spikes across large NNUE builds). */
export const BATCH_INSPECT_CONCURRENCY = 2;

const STARTUP_TIMEOUT_MS = 30_000;
/** Inactivity timeout while streaming a served `.wasm` binary into OPFS cache. */
const CACHE_STALL_TIMEOUT_MS = 30_000;

class ProbeTimeoutError extends Error {
  constructor() {
    super('timed out');
  }
}

class DownloadStallError extends Error {
  constructor(label: string, ms: number, options?: ErrorOptions) {
    super(`${label}: download stalled after ${Math.round(ms / 1000)} s`, options);
  }
}

/** Content-addressed OPFS cache file name for a served engine release. */
export function cacheFileName(id: string, sha256: string): string {
  return `${id}.${sha256.slice(0, 12)}.wasm`;
}

/** Downloads a `.wasm` binary, aborting if no bytes arrive for `stallTimeoutMs`. */
export async function fetchWasmBytes(
  url: string,
  label: string,
  stallTimeoutMs = CACHE_STALL_TIMEOUT_MS,
): Promise<Uint8Array<ArrayBuffer>> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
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
    if (ac.signal.aborted) throw new DownloadStallError(label, stallTimeoutMs, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeoutError()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/** Browser storage estimate for the origin, in bytes. */
export interface EngineStorage {
  usage: number;
  quota: number;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

const hasControlChar = (s: string) => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 0x20) return true;
  return false;
};

/** the engine Play and Tourneys start with: the newest served Ratchet build, else the last engine */
export function defaultEngine(list: readonly ServedEngine[]): ServedEngine | undefined {
  const own = list
    .filter(
      (e) =>
        e.source !== IN_BROWSER_SOURCE &&
        (e.meta?.kind === 'own' || /^ratchet(?:HCE)?-/i.test(e.id)),
    )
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

  /** shared UCI handshake and capability cache across Engines, Play, and Tourneys, keyed by engine id */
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
  const blobUrls = new Map<string, { sha256: string; url: string }>();
  /** OPFS-backed `blob:` URLs for cached served engines, keyed by engine id */
  const cachedBlobUrls = new Map<string, { sha256: string; url: string }>();
  /** Size in bytes of each served engine cached in OPFS, keyed by engine id */
  const cachedSizes = reactive(new Map<string, number>());
  /** Deduplicated in-flight downloads for served engines, keyed by `<id>:<sha256>` */
  const inFlightCache = new Map<string, Promise<string>>();
  /** Bumped by `clearCache` so an in-flight download from before a clear does not repopulate cache */
  let cacheEpoch = 0;

  const cachedCount = computed(() => cachedSizes.size);
  const cachedBytes = computed(() => {
    let total = 0;
    for (const n of cachedSizes.values()) total += n;
    return total;
  });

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

  // ── engine URLs and served `.wasm` OPFS cache ────────────────────────────

  /** the direct URL of `engine`'s .wasm module (OPFS-backed blob URL when cached, else served path) */
  const wasmUrl = (engine: ServedEngine): string => {
    if (engine.source === IN_BROWSER_SOURCE) return blobUrls.get(engine.id)?.url ?? '';
    const cached = cachedBlobUrls.get(engine.id);
    if (cached?.sha256 === engine.sha256) return cached.url;
    return `${enginesBase}${engine.wasm}`;
  };

  /** the Worker URL that runs `engine` in the host */
  const workerUrl = (engine: ServedEngine): string => {
    if (engine.source === IN_BROWSER_SOURCE) {
      return `${enginesBase}${host.value}#${blobUrls.get(engine.id)?.url ?? ''}`;
    }
    const cached = cachedBlobUrls.get(engine.id);
    if (cached?.sha256 === engine.sha256) return `${enginesBase}${host.value}#${cached.url}`;
    return `${enginesBase}${host.value}#${engine.wasm}`;
  };

  async function estimate(): Promise<void> {
    const e = await (navigator as Partial<Navigator>).storage?.estimate().catch(() => undefined);
    storage.value =
      e?.usage !== undefined && e.quota !== undefined ? { usage: e.usage, quota: e.quota } : null;
  }

  function setBlobUrl(id: string, sha256: string, file: Blob): void {
    const prev = blobUrls.get(id);
    if (prev?.sha256 === sha256) return;
    if (prev) URL.revokeObjectURL(prev.url);
    blobUrls.set(id, { sha256, url: URL.createObjectURL(file) });
  }

  function revokeBlobUrl(id: string): void {
    const prev = blobUrls.get(id);
    if (!prev) return;
    URL.revokeObjectURL(prev.url);
    blobUrls.delete(id);
  }

  function setCachedBlobUrl(id: string, sha256: string, file: Blob): string {
    const prev = cachedBlobUrls.get(id);
    if (prev?.sha256 === sha256) return prev.url;
    if (prev) URL.revokeObjectURL(prev.url);
    const url = URL.createObjectURL(file);
    cachedBlobUrls.set(id, { sha256, url });
    return url;
  }

  function revokeCachedBlobUrl(id: string): void {
    const prev = cachedBlobUrls.get(id);
    if (!prev) return;
    URL.revokeObjectURL(prev.url);
    cachedBlobUrls.delete(id);
  }

  /** Reads cached served `.wasm` files from OPFS, binds their `blob:` URLs, and drops stale files. */
  async function loadCache(): Promise<void> {
    const epoch = cacheEpoch;
    try {
      const byFile = new Map(served.value.map((e) => [cacheFileName(e.id, e.sha256), e] as const));
      const entries = await files([ENGINE_CACHE]);
      if (epoch !== cacheEpoch) return;
      const seen = new Set<string>();
      for (const name of entries) {
        const engine = byFile.get(name);
        if (!engine) {
          await removeFile([ENGINE_CACHE], name).catch(() => undefined);
          continue;
        }
        const file = await readFile([ENGINE_CACHE], name);
        if (epoch !== cacheEpoch) return;
        if (!file || (engine.bytes !== null && engine.bytes > 0 && file.size !== engine.bytes)) {
          await removeFile([ENGINE_CACHE], name).catch(() => undefined);
          continue;
        }
        seen.add(engine.id);
        setCachedBlobUrl(engine.id, engine.sha256, file);
        cachedSizes.set(engine.id, file.size);
      }
      for (const id of cachedBlobUrls.keys()) {
        if (!seen.has(id)) revokeCachedBlobUrl(id);
      }
      for (const id of cachedSizes.keys()) {
        if (!seen.has(id)) cachedSizes.delete(id);
      }
    } catch {
      // OPFS unavailable in restricted contexts; keep served HTTP URLs usable
    }
  }

  /**
   * Ensures `engine`'s `.wasm` is cached in OPFS and returns its disk-backed `blob:` URL.
   * Deduplicates concurrent downloads per engine hash and falls back to the served URL when OPFS
   * is unavailable or full.
   */
  async function ensureWasmUrl(engine: ServedEngine): Promise<string> {
    if (engine.source === IN_BROWSER_SOURCE) return blobUrls.get(engine.id)?.url ?? '';
    const cached = cachedBlobUrls.get(engine.id);
    if (cached?.sha256 === engine.sha256) return cached.url;
    const key = `${engine.id}:${engine.sha256}`;
    const pending = inFlightCache.get(key);
    if (pending) return pending;

    const fallback = `${enginesBase}${engine.wasm}`;
    const fileName = cacheFileName(engine.id, engine.sha256);
    const epoch = cacheEpoch;

    const job = (async (): Promise<string> => {
      // Another tab may already have written this exact release into OPFS
      try {
        const existing = await readFile([ENGINE_CACHE], fileName);
        if (
          existing &&
          (engine.bytes === null || engine.bytes <= 0 || existing.size === engine.bytes)
        ) {
          if (epoch !== cacheEpoch) return fallback;
          const url = setCachedBlobUrl(engine.id, engine.sha256, existing);
          cachedSizes.set(engine.id, existing.size);
          return url;
        }
      } catch {
        // OPFS unavailable; continue to fetch below
      }

      let wasmBytes: Uint8Array<ArrayBuffer>;
      try {
        wasmBytes = await fetchWasmBytes(fallback, engine.wasm);
      } catch (err) {
        if (!(err instanceof DownloadStallError)) throw err;
        wasmBytes = await fetchWasmBytes(fallback, engine.wasm);
      }

      if (engine.sha256) {
        const got = hex(await crypto.subtle.digest('SHA-256', wasmBytes));
        if (got !== engine.sha256) {
          throw new Error(`${engine.wasm} hashes to ${got}, expected ${engine.sha256}`);
        }
      }

      if (epoch !== cacheEpoch) return fallback;

      try {
        const blob = new Blob([wasmBytes], { type: 'application/wasm' });
        await writeStream([ENGINE_CACHE], fileName, blob.stream());
        if (epoch !== cacheEpoch) {
          await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
          return fallback;
        }
        const file = await readFile([ENGINE_CACHE], fileName);
        if (!file || file.size !== wasmBytes.byteLength) {
          await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
          return fallback;
        }
        const url = setCachedBlobUrl(engine.id, engine.sha256, file);
        cachedSizes.set(engine.id, file.size);
        void estimate();
        return url;
      } catch {
        await removeFile([ENGINE_CACHE], fileName).catch(() => undefined);
        return fallback;
      }
    })();

    inFlightCache.set(key, job);
    try {
      return await job;
    } finally {
      if (inFlightCache.get(key) === job) inFlightCache.delete(key);
    }
  }

  /** Ensures `engine`'s `.wasm` is cached in OPFS and returns its Worker URL. */
  async function ensureWorkerUrl(engine: ServedEngine): Promise<string> {
    if (engine.source === IN_BROWSER_SOURCE) {
      return `${enginesBase}${host.value}#${blobUrls.get(engine.id)?.url ?? ''}`;
    }
    const wasm = await ensureWasmUrl(engine);
    const target = wasm === `${enginesBase}${engine.wasm}` ? engine.wasm : wasm;
    return `${enginesBase}${host.value}#${target}`;
  }

  /** Removes all cached served `.wasm` builds from OPFS and revokes their `blob:` URLs. */
  async function clearCache(): Promise<void> {
    cacheEpoch++;
    inFlightCache.clear();
    for (const id of cachedBlobUrls.keys()) revokeCachedBlobUrl(id);
    cachedSizes.clear();
    await removeFolder([], ENGINE_CACHE).catch(() => undefined);
    await estimate();
  }

  // ── manifest and visitor engines ─────────────────────────────────────────

  function hydrateInspections(entries: readonly ServedEngine[]): void {
    const saved = loadEngineCache();
    for (const e of entries) {
      const entry = saved[e.id];
      if (!entry || entry.sha256 !== e.sha256) continue;
      if (entry.inspection && !inspections.has(e.id)) {
        inspections.set(e.id, reactive(structuredClone(entry.inspection)));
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
        setBlobUrl(u.id, u.sha256, file);
        kept.push(u);
      }
      for (const id of blobUrls.keys()) {
        if (!seen.has(id)) revokeBlobUrl(id);
      }
      user.value = kept.toSorted((a, b) => a.id.localeCompare(b.id));
    } catch {
      // OPFS unavailable in restricted contexts; keep served engines usable
    }
  }

  async function load(): Promise<void> {
    if (loading) {
      await loading;
      return;
    }
    loading = (async () => {
      if (!servedLoaded) {
        try {
          const res = await fetch(`${import.meta.env.BASE_URL}engines.json`);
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
      if (servedLoaded) await loadCache();
      loaded.value = servedLoaded || user.value.length > 0;
      hydrateInspections(list.value);
      await estimate();
    })();
    try {
      await loading;
    } finally {
      loading = null;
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
        throw new Error(`${id} is already in browser; choose Replace or another ID`);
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
        setBlobUrl(id, sha256, file);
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
      revokeBlobUrl(id);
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
        revokeBlobUrl(id);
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
      const url = await ensureWorkerUrl(e);
      if (!isCurrent()) return state;
      const t0 = performance.now();
      engine = new UciEngine(url);
      liveInspect.set(e.id, engine);
      const id = await withTimeout(engine.identify(), STARTUP_TIMEOUT_MS);
      await withTimeout(engine.ready(), STARTUP_TIMEOUT_MS);
      if (!isCurrent()) return state;
      state.idName = id.name;
      state.idAuthor = id.author;
      state.startMs = performance.now() - t0;
      state.options = parseOptionsList(id.options);

      // Probe 1: brief timed search to verify legal bestmove and `info nps` telemetry
      let clockProbe: ClockProbe;
      let clockTimedOut = false;
      {
        let lastNps: number | null = null;
        const ct0 = performance.now();
        try {
          engine.send('ucinewgame');
          await withTimeout(engine.ready(), CAPABILITY_PROBE_TIMEOUT_MS);
          const best = await withTimeout(
            engine.go('startpos', `movetime ${CLOCK_PROBE_MS}`, (info) => {
              if (info.nps !== undefined && info.nps > 0) lastNps = info.nps;
            }),
            CAPABILITY_PROBE_TIMEOUT_MS,
          );
          clockProbe = evaluateClockProbe({
            move: best.move,
            nps: lastNps,
            elapsedMs: performance.now() - ct0,
          });
        } catch (err) {
          clockTimedOut = err instanceof ProbeTimeoutError;
          clockProbe = evaluateClockProbe({
            move: null,
            nps: lastNps,
            elapsedMs: performance.now() - ct0,
            timedOut: clockTimedOut,
            error: clockTimedOut ? undefined : err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (!isCurrent()) return state;

      // If the timed probe hung the Worker, respawn a clean Worker before testing `go nodes`
      if (clockTimedOut) {
        engine.terminate();
        const respawnUrl = await ensureWorkerUrl(e);
        if (!isCurrent()) return state;
        engine = new UciEngine(respawnUrl);
        liveInspect.set(e.id, engine);
        await withTimeout(engine.identify(), STARTUP_TIMEOUT_MS);
        await withTimeout(engine.ready(), STARTUP_TIMEOUT_MS);
        if (!isCurrent()) return state;
      }

      // Probe 2: fixed-node search (`go nodes 10000`) to detect engines that ignore node limits
      let nodesProbe: NodesProbe;
      {
        let lastNodes: number | null = null;
        const nt0 = performance.now();
        try {
          engine.send('ucinewgame');
          await withTimeout(engine.ready(), CAPABILITY_PROBE_TIMEOUT_MS);
          const best = await withTimeout(
            engine.go('startpos', `nodes ${NODES_PROBE_TARGET}`, (info) => {
              if (info.nodes !== undefined) lastNodes = info.nodes;
            }),
            CAPABILITY_PROBE_TIMEOUT_MS,
          );
          nodesProbe = evaluateNodesProbe({
            move: best.move,
            nodes: lastNodes,
            elapsedMs: performance.now() - nt0,
          });
        } catch (err) {
          const timedOut = err instanceof ProbeTimeoutError;
          nodesProbe = evaluateNodesProbe({
            move: null,
            nodes: lastNodes,
            elapsedMs: performance.now() - nt0,
            timedOut,
            error: timedOut ? undefined : err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (!isCurrent()) return state;

      state.clockProbe = clockProbe;
      state.nodesProbe = nodesProbe;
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

    let cursor = 0;
    const width = Math.max(1, Math.min(opts.concurrency ?? BATCH_INSPECT_CONCURRENCY, todo.length));

    const worker = async (): Promise<void> => {
      while (myToken === batchToken) {
        const next = todo[cursor++];
        if (!next) return;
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
      }
    };

    try {
      await Promise.all(Array.from({ length: width }, () => worker()));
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
    cachedCount,
    cachedBytes,
    inspections,
    batchInspect,
    load,
    addUser,
    removeUser,
    mergeList,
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
