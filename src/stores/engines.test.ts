import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServedEngine } from '../engine/manifest.ts';
import {
  cacheFileName,
  defaultEngine,
  defaultEngineId,
  fetchWasmBytes,
  isUserEngine,
  isValidEngineId,
} from './engines.ts';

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
});
