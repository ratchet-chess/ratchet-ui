import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServedEngine } from '../engine/manifest.ts';
import type { StaticEngineProbe } from '../engine/probe.ts';
import {
  ENGINE_CACHE,
  cacheFileName,
  defaultEngine,
  defaultEngineId,
  fetchWasmBytes,
  isUserEngine,
  isValidEngineId,
  useEngines,
} from './engines.ts';

const opfsState = vi.hoisted(() => ({
  filesMap: new Map<string, Uint8Array>(),
  files: vi.fn<(path: string[]) => Promise<string[]>>(),
  readFile: vi.fn<(path: string[], file: string) => Promise<File | null>>(),
  readText: vi.fn<(path: string[], file: string) => Promise<string | null>>(),
  writeStream:
    vi.fn<(path: string[], file: string, stream: ReadableStream<Uint8Array>) => Promise<void>>(),
  writeText: vi.fn<(path: string[], file: string, text: string) => Promise<void>>(),
  removeFile: vi.fn<(path: string[], file: string) => Promise<void>>(),
  removeFolder: vi.fn<(path: string[], name: string) => Promise<void>>(),
}));

vi.mock('../storage/opfs.ts', () => ({
  files: opfsState.files,
  readFile: opfsState.readFile,
  readText: opfsState.readText,
  writeStream: opfsState.writeStream,
  writeText: opfsState.writeText,
  removeFile: opfsState.removeFile,
  removeFolder: opfsState.removeFolder,
}));

describe('engine id helpers', () => {
  it('derives a clean default engine id from a filename', () => {
    expect(defaultEngineId('ratchet-0.3.14.wasm')).toBe('ratchet-0.3.14');
    expect(defaultEngineId('My Engine v2.WASM')).toBe('My-Engine-v2');
    expect(defaultEngineId('path/to/stockfish 16.wasm')).toBe('stockfish-16');
    expect(defaultEngineId('..wasm')).toBe('engine');
  });

  it('validates safe engine identifiers', () => {
    expect(isValidEngineId('my-engine-1.0')).toBe(true);
    expect(isValidEngineId('my-engine (2)')).toBe(true);
    expect(isValidEngineId('')).toBe(false);
    expect(isValidEngineId(' padded ')).toBe(false);
    expect(isValidEngineId('.')).toBe(false);
    expect(isValidEngineId('..')).toBe(false);
    expect(isValidEngineId('a/b')).toBe(false);
    expect(isValidEngineId('a#b')).toBe(false);
    expect(isValidEngineId('foo.wasm')).toBe(false);
  });

  it('validates persisted UserEngine entries', () => {
    expect(
      isUserEngine({
        id: 'test-engine',
        name: 'Test Engine 1.0',
        wasm: 'test-engine.wasm',
        bytes: 1234,
        sha256: 'deadbeef',
        added: 1700000000000,
      }),
    ).toBe(true);
    expect(
      isUserEngine({
        id: 'bad/id',
        name: 'Bad',
        wasm: 'bad.wasm',
        bytes: 100,
        sha256: 'abc',
        added: 0,
      }),
    ).toBe(false);
    expect(
      isUserEngine({
        id: 'zero',
        name: 'Zero',
        wasm: 'zero.wasm',
        bytes: 0,
        sha256: 'abc',
        added: 0,
      }),
    ).toBe(false);
  });

  it('prefers the newest Ratchet build over alphabetically later engines', () => {
    const mk = (id: string, source = 'test'): ServedEngine => ({
      id,
      name: id,
      version: null,
      wasm: `${id}.wasm`,
      bytes: 100,
      sha256: 'abc',
      source,
      license: 'GPL-3.0-or-later',
    });
    expect(
      defaultEngine([mk('clovis-iii'), mk('ratchetHCE-0.4.0'), mk('stockfish-10'), mk('zurichess')])
        ?.id,
    ).toBe('ratchetHCE-0.4.0');
    expect(
      defaultEngine([mk('ratchetHCE-0.10.0'), mk('ratchetHCE-0.4.0'), mk('stockfish-10')])?.id,
    ).toBe('ratchetHCE-0.10.0');
    expect(
      defaultEngine([mk('ratchetHCE-0.4.0'), mk('stockfish-10'), mk('ratchet-test', 'in browser')])
        ?.id,
    ).toBe('ratchetHCE-0.4.0');
    expect(defaultEngine([mk('clovis-iii'), mk('stockfish-10')])?.id).toBe('stockfish-10');
    expect(defaultEngine([])).toBeUndefined();
  });
});

describe('served engine cache helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a content-addressed OPFS cache filename from engine id and sha256 prefix', () => {
    expect(
      cacheFileName(
        'viridithas-20.0.0',
        'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
      ),
    ).toBe('viridithas-20.0.0.abcdef012345.wasm');
  });

  it('streams wasm bytes cleanly from fetchWasmBytes', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0, 0x61, 0x73, 0x6d]));
        controller.enqueue(new Uint8Array([1, 0, 0, 0]));
        controller.close();
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { status: 200 }));
    const bytes = await fetchWasmBytes('/engines/test.wasm', 'test.wasm', 500);
    expect([...bytes]).toEqual([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  });

  it('aborts fetchWasmBytes when a download stream stalls', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    await expect(fetchWasmBytes('/engines/slow.wasm', 'slow.wasm', 20)).rejects.toThrow(
      /download stalled/,
    );
  });

  it('rejects non-ok HTTP responses in fetchWasmBytes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('missing', { status: 404, statusText: 'Not Found' }),
    );
    await expect(fetchWasmBytes('/engines/missing.wasm', 'missing.wasm', 500)).rejects.toThrow(
      'missing.wasm: 404 Not Found',
    );
  });

  it('aborts fetchWasmBytes immediately when external AbortSignal fires without stall message', async () => {
    const ac = new AbortController();
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    const pending = fetchWasmBytes('/engines/cancel.wasm', 'cancel.wasm', 5000, ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow('Aborted');
  });
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const WASM_BYTES = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
const WASM_SHA = Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', WASM_BYTES)),
  (b) => b.toString(16).padStart(2, '0'),
).join('');

const STATIC_PROBE: StaticEngineProbe = {
  idName: 'Test Engine 1.0',
  idAuthor: 'Author',
  options: [
    { name: 'Hash', type: 'spin', defaultValue: '16', range: '1..1024', min: 1, max: 1024 },
  ],
  goNodes: 'pass',
  clock: 'pass',
  reportsNps: true,
};

function makeServed(id: string, overrides: Partial<ServedEngine> = {}): ServedEngine {
  return {
    id,
    name: id,
    version: '1.0',
    wasm: `${id}.wasm`,
    bytes: WASM_BYTES.byteLength,
    sha256: WASM_SHA,
    source: 'ratchet-chess/wasi-adapted tag',
    license: 'MIT',
    ...overrides,
  };
}

describe('useEngines store concurrency and hydration races', () => {
  const lsData = new Map<string, string>();
  const fakeLocalStorage: Storage = {
    get length() {
      return lsData.size;
    },
    clear: () => lsData.clear(),
    getItem: (k: string) => lsData.get(k) ?? null,
    key: (i: number) => [...lsData.keys()][i] ?? null,
    removeItem: (k: string) => {
      lsData.delete(k);
    },
    setItem: (k: string, v: string) => {
      lsData.set(k, v);
    },
  };
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let blobSeq = 0;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setActivePinia(createPinia());
    lsData.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeLocalStorage,
      configurable: true,
      writable: true,
    });
    blobSeq = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${++blobSeq}`);
    revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    opfsState.filesMap.clear();
    const keyOf = (path: string[], file: string) => `${path.join('/')}/${file}`;
    opfsState.files.mockImplementation(async (path) => {
      const prefix = `${path.join('/')}/`;
      return [...opfsState.filesMap.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
    });
    opfsState.readFile.mockImplementation(async (path, file) => {
      const data = opfsState.filesMap.get(keyOf(path, file));
      if (!data) return null;
      return new File([new Uint8Array(data)], file, { type: 'application/wasm' });
    });
    opfsState.readText.mockImplementation(async (path, file) => {
      const data = opfsState.filesMap.get(keyOf(path, file));
      return data ? new TextDecoder().decode(data) : null;
    });
    opfsState.writeStream.mockImplementation(async (path, file, stream) => {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.byteLength;
      }
      opfsState.filesMap.set(keyOf(path, file), out);
    });
    opfsState.writeText.mockImplementation(async (path, file, text) => {
      opfsState.filesMap.set(keyOf(path, file), new TextEncoder().encode(text));
    });
    opfsState.removeFile.mockImplementation(async (path, file) => {
      opfsState.filesMap.delete(keyOf(path, file));
    });
    opfsState.removeFolder.mockImplementation(async (path, name) => {
      const prefix = `${[...path, name].join('/')}/`;
      for (const k of opfsState.filesMap.keys()) {
        if (k.startsWith(prefix)) opfsState.filesMap.delete(k);
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    opfsState.files.mockReset();
    opfsState.readFile.mockReset();
    opfsState.readText.mockReset();
    opfsState.writeStream.mockReset();
    opfsState.writeText.mockReset();
    opfsState.removeFile.mockReset();
    opfsState.removeFolder.mockReset();
    if (origLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', origLocalStorageDesc);
    }
  });

  function mockManifestFetch(engines: ServedEngine[]) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines }), { status: 200 });
      }
      return new Response(new Uint8Array(WASM_BYTES), { status: 200 });
    });
  }

  it('hydrateInspections preserves loading and failed live inspections while upgrading partial done entries', async () => {
    const eng = makeServed('alpha-1', { probe: STATIC_PROBE });
    mockManifestFetch([eng]);
    const store = useEngines();
    await store.load();
    expect(store.inspections.get('alpha-1')?.source).toBe('manifest');

    store.inspections.set('alpha-1', {
      state: 'loading',
      idName: '',
      idAuthor: '',
      startMs: null,
      options: [],
      error: '',
    });
    await store.load();
    expect(store.inspections.get('alpha-1')?.state).toBe('loading');

    store.inspections.set('alpha-1', {
      state: 'failed',
      idName: '',
      idAuthor: '',
      startMs: null,
      options: [],
      error: 'worker crashed',
    });
    await store.load();
    expect(store.inspections.get('alpha-1')).toMatchObject({
      state: 'failed',
      error: 'worker crashed',
    });

    // Legacy done inspection without capability probes still upgrades from static probe
    store.inspections.set('alpha-1', {
      state: 'done',
      source: 'browser',
      idName: 'Alpha',
      idAuthor: 'A',
      startMs: 10,
      options: [],
      error: '',
    });
    await store.load();
    expect(store.inspections.get('alpha-1')?.source).toBe('manifest');
    expect(store.inspections.get('alpha-1')?.nodesProbe?.status).toBe('pass');
  });

  it('deduplicates ensureWasmUrl callers with AbortSignal and only aborts fetch when all callers abort', async () => {
    const eng = makeServed('alpha-1');
    const gate = deferred<Response>();
    let wasmFetches = 0;
    let fetchSignalAborted = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines: [eng] }), {
          status: 200,
        });
      }
      wasmFetches += 1;
      init?.signal?.addEventListener('abort', () => {
        fetchSignalAborted = true;
      });
      return gate.promise;
    });

    const store = useEngines();
    await store.load();

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = store.ensureWasmUrl(eng, { signal: ac1.signal, requireSave: true });
    const p2 = store.ensureWasmUrl(eng, { signal: ac2.signal, requireSave: true });

    await vi.waitFor(() => expect(wasmFetches).toBe(1));
    expect(store.downloadingIds.has('alpha-1')).toBe(true);

    // Aborting caller 1 rejects caller 1, keeps fetch alive for caller 2
    ac1.abort();
    await expect(p1).rejects.toThrow('Aborted');
    expect(fetchSignalAborted).toBe(false);
    expect(store.downloadingIds.has('alpha-1')).toBe(true);

    gate.resolve(new Response(new Uint8Array(WASM_BYTES), { status: 200 }));
    const url = await p2;
    expect(url).toMatch(/^blob:test-/);
    expect(wasmFetches).toBe(1);
    expect(opfsState.writeStream).toHaveBeenCalledTimes(1);
    expect(store.downloadingIds.has('alpha-1')).toBe(false);
    expect(store.isDownloaded('alpha-1')).toBe(true);
  });

  it('aborts the shared fetch and rejects with AbortError when every caller aborts', async () => {
    const eng = makeServed('alpha-1');
    let fetchSignalAborted = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return Promise.resolve(
          new Response(JSON.stringify({ host: 'wasi-host.js', engines: [eng] }), { status: 200 }),
        );
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          fetchSignalAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const store = useEngines();
    await store.load();

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = store.ensureWasmUrl(eng, { signal: ac1.signal });
    const p2 = store.ensureWasmUrl(eng, { signal: ac2.signal });

    await vi.waitFor(() => expect(store.downloadingIds.has('alpha-1')).toBe(true));
    ac1.abort();
    await expect(p1).rejects.toThrow('Aborted');
    expect(fetchSignalAborted).toBe(false);

    ac2.abort();
    await expect(p2).rejects.toThrow('Aborted');
    expect(fetchSignalAborted).toBe(true);
    await vi.waitFor(() => expect(store.downloadingIds.has('alpha-1')).toBe(false));
  });

  it('throws for requireSave caller joining a shared job whose OPFS write fails', async () => {
    const eng = makeServed('alpha-1');
    const gate = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines: [eng] }), {
          status: 200,
        });
      }
      return gate.promise;
    });
    opfsState.writeStream.mockRejectedValue(new DOMException('quota', 'QuotaExceededError'));

    const store = useEngines();
    await store.load();

    const relaxed = store.ensureWasmUrl(eng);
    const strict = store.ensureWasmUrl(eng, { requireSave: true });
    gate.resolve(new Response(new Uint8Array(WASM_BYTES), { status: 200 }));

    await expect(relaxed).resolves.toContain('alpha-1.wasm');
    await expect(strict).rejects.toThrow(/quota is full/);
    expect(store.isDownloaded('alpha-1')).toBe(false);
  });

  it('removeDownload invalidates an in-flight download so it does not repopulate OPFS', async () => {
    const eng = makeServed('alpha-1');
    const gate = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines: [eng] }), {
          status: 200,
        });
      }
      return gate.promise;
    });

    const store = useEngines();
    await store.load();

    const dl = store.downloadEngine(eng);
    await vi.waitFor(() => expect(store.downloadingIds.has('alpha-1')).toBe(true));

    await store.removeDownload('alpha-1');
    gate.resolve(new Response(new Uint8Array(WASM_BYTES), { status: 200 }));

    await expect(dl).rejects.toThrow(/was not saved/);
    expect(store.isDownloaded('alpha-1')).toBe(false);
    expect(opfsState.filesMap.size).toBe(0);
  });

  it('loadDownloads skips routine remounts and never deletes or revokes active/fresh downloads', async () => {
    const engA = makeServed('alpha-1');
    const engB = makeServed('beta-2');
    const fetchGate = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines: [engA, engB] }), {
          status: 200,
        });
      }
      if (url.endsWith('alpha-1.wasm')) return fetchGate.promise;
      return new Response(new Uint8Array(WASM_BYTES), { status: 200 });
    });

    const store = useEngines();
    await store.load();
    expect(opfsState.files).toHaveBeenCalledTimes(1);

    // Routine remount load() does not re-scan OPFS engine-cache
    await store.load();
    expect(opfsState.files).toHaveBeenCalledTimes(1);

    // Put a partial 0-byte OPFS file for alpha-1 while alpha-1 is actively downloading
    const fileA = cacheFileName(engA.id, engA.sha256);
    const fileB = cacheFileName(engB.id, engB.sha256);
    opfsState.filesMap.set(`${ENGINE_CACHE}/${fileA}`, new Uint8Array(0));
    const dlA = store.ensureWasmUrl(engA, { requireSave: true });
    await vi.waitFor(() => expect(store.downloadingIds.has('alpha-1')).toBe(true));

    // Also place beta-2 in OPFS and stall its readFile during loadDownloads so we can finish a fresh write mid-scan
    opfsState.filesMap.set(`${ENGINE_CACHE}/${fileB}`, new Uint8Array(WASM_BYTES));
    const readGate = deferred<void>();
    const origReadFile = opfsState.readFile.getMockImplementation();
    opfsState.readFile.mockImplementation(async (path, file) => {
      if (file === fileB) await readGate.promise;
      return origReadFile ? origReadFile(path, file) : null;
    });

    const refresh = store.load({ refreshDownloads: true });
    await vi.waitFor(() => expect(opfsState.files).toHaveBeenCalledTimes(2));

    // Complete alpha-1 download while loadDownloads is mid-scan
    fetchGate.resolve(new Response(new Uint8Array(WASM_BYTES), { status: 200 }));
    const alphaUrl = await dlA;
    expect(store.isDownloaded('alpha-1')).toBe(true);

    readGate.resolve();
    await refresh;

    // Neither the in-flight partial file nor the fresh download was deleted or revoked
    expect(opfsState.removeFile).not.toHaveBeenCalledWith([ENGINE_CACHE], fileA);
    expect(revokeObjectUrlSpy).not.toHaveBeenCalledWith(alphaUrl);
    expect(store.isDownloaded('alpha-1')).toBe(true);
    expect(store.wasmUrl(engA)).toBe(alphaUrl);
    expect(store.isDownloaded('beta-2')).toBe(true);
  });

  it('downloadMany stops cleanly without counting aborted items as completed', async () => {
    const engA = makeServed('alpha-1');
    const engB = makeServed('beta-2');
    const gateB = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return Promise.resolve(
          new Response(JSON.stringify({ host: 'wasi-host.js', engines: [engA, engB] }), {
            status: 200,
          }),
        );
      }
      if (url.endsWith('alpha-1.wasm')) {
        return Promise.resolve(new Response(new Uint8Array(WASM_BYTES), { status: 200 }));
      }
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
        void gateB.promise.then(resolve, reject);
      });
    });

    const store = useEngines();
    await store.load();

    const batch = store.downloadMany([engA, engB], { concurrency: 1 });
    await vi.waitFor(() => expect(store.batchDownload.done).toBe(1));
    await vi.waitFor(() => expect(store.downloadingIds.has('beta-2')).toBe(true));

    store.stopBatchDownload();
    await batch;

    expect(store.batchDownload.running).toBe(false);
    expect(store.batchDownload.done).toBe(1);
    expect(store.batchDownload.failed).toBe(0);
    expect(store.batchDownload.bytesDone).toBe(WASM_BYTES.byteLength);
    expect(store.isDownloaded('alpha-1')).toBe(true);
    expect(store.isDownloaded('beta-2')).toBe(false);
  });

  it('detects outdated OPFS builds on load and refresh, then cleans up old files on update', async () => {
    const oldSha = '111111111111'.padEnd(64, '0');
    const newSha = WASM_SHA;
    const oldFile = cacheFileName('alpha-1', oldSha);
    const newFile = cacheFileName('alpha-1', newSha);
    const orphanFile = cacheFileName('removed-9', oldSha);

    const engOld = makeServed('alpha-1', { sha256: oldSha });
    const engNew = makeServed('alpha-1', { sha256: newSha, probe: STATIC_PROBE });
    const engAdded = makeServed('beta-2', { sha256: newSha });
    let manifest: ServedEngine[] = [engOld];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('engines.json')) {
        return new Response(JSON.stringify({ host: 'wasi-host.js', engines: manifest }), {
          status: 200,
        });
      }
      return new Response(new Uint8Array(WASM_BYTES), { status: 200 });
    });

    // Pretend alpha-1 (oldSha) and removed-9 were downloaded earlier
    opfsState.filesMap.set(`${ENGINE_CACHE}/${oldFile}`, new Uint8Array(WASM_BYTES));
    opfsState.filesMap.set(`${ENGINE_CACHE}/${orphanFile}`, new Uint8Array(WASM_BYTES));

    const store = useEngines();
    await store.load();
    expect(store.isDownloaded('alpha-1')).toBe(true);
    expect(store.hasUpdate('alpha-1')).toBe(false);
    // Orphaned file for an engine absent from manifest is removed immediately
    expect(opfsState.filesMap.has(`${ENGINE_CACHE}/${orphanFile}`)).toBe(false);

    // Repo updates alpha-1 sha256 and adds beta-2
    manifest = [engNew, engAdded];
    const diff = await store.refresh();
    expect(diff).toEqual({ added: 1, updated: 1, removed: 0 });
    expect(store.isDownloaded('alpha-1')).toBe(false);
    expect(store.hasUpdate('alpha-1')).toBe(true);
    expect(store.outdatedCount).toBe(1);
    expect(store.inspections.get('alpha-1')?.source).toBe('manifest');
    // Old file stays as marker until updated or removed
    expect(opfsState.filesMap.has(`${ENGINE_CACHE}/${oldFile}`)).toBe(true);

    // Updating downloads the new build and removes the old OPFS file
    await store.downloadEngine(engNew);
    expect(store.isDownloaded('alpha-1')).toBe(true);
    expect(store.hasUpdate('alpha-1')).toBe(false);
    expect(store.outdatedCount).toBe(0);
    expect(opfsState.filesMap.has(`${ENGINE_CACHE}/${newFile}`)).toBe(true);
    expect(opfsState.filesMap.has(`${ENGINE_CACHE}/${oldFile}`)).toBe(false);
  });
});
