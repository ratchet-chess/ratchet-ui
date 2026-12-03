/**
 * Static UCI probing for served WASI engine builds: runs each `.wasm` inside a Bun Worker via
 * vendored `uci-over-wasi/wasi.ts`, records deterministic identity, options, and capability flags
 * in `engine-probes.json` keyed by sha256.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseInfo } from '../src/engine/info.ts';
import {
  ProbeTimeoutError,
  declaresChess960,
  isStaticEngineProbe,
  parseOptionsList,
  runCapabilityProbes,
  staticProbeFromResults,
  type CapabilityProbeDriver,
  type StaticEngineProbe,
} from '../src/engine/probe.ts';
import { Ring } from '../vendor/uci-over-wasi/wasi.ts';
import { download, fail, isRecord, sha256 } from './lib.ts';

/** Minimal release descriptor needed to download and probe one pinned build. */
export interface ProbeReleaseTarget {
  id: string;
  url: string;
  sha256: string;
}

const PROBE_STARTUP_MS = 30_000;

/** Reads `engine-probes.json` into a sha256-keyed map; returns empty when absent. */
export function readProbes(probesPath: string): Map<string, StaticEngineProbe> {
  if (!existsSync(probesPath)) return new Map();
  const raw: unknown = JSON.parse(readFileSync(probesPath, 'utf8'));
  if (!isRecord(raw) || raw.format !== 1 || !isRecord(raw.probes)) {
    fail(`${probesPath}: invalid engine-probes.json format`);
  }
  const map = new Map<string, StaticEngineProbe>();
  for (const [hash, entry] of Object.entries(raw.probes)) {
    if (!isStaticEngineProbe(entry)) fail(`${probesPath}: invalid probe entry for ${hash}`);
    map.set(hash, entry);
  }
  return map;
}

/** Writes `engine-probes.json` ordered by `orderedHashes`, dropping hashes not in the list. */
function writeProbes(
  probesPath: string,
  probes: ReadonlyMap<string, StaticEngineProbe>,
  orderedHashes: readonly string[],
): void {
  const out: Record<string, StaticEngineProbe> = {};
  const seen = new Set<string>();
  for (const hash of orderedHashes) {
    if (seen.has(hash)) continue;
    const entry = probes.get(hash);
    if (entry) {
      out[hash] = entry;
      seen.add(hash);
    }
  }
  writeFileSync(probesPath, `${JSON.stringify({ format: 1, probes: out }, null, 2)}\n`);
}

class ProbeSession {
  private readonly worker: Worker;
  private readonly ring: Ring;
  private readonly enc = new TextEncoder();
  private listeners: ((msg: { line?: string; exit?: number; error?: string }) => void)[] = [];
  private closedError: Error | null = null;

  constructor(wasmPath: string, wasmName: string) {
    this.ring = new Ring();
    this.worker = new Worker(new URL('./probe-worker.ts', import.meta.url).href);
    this.worker.onmessage = (
      ev: MessageEvent<{ line?: string; exit?: number; error?: string }>,
    ) => {
      const msg = ev.data;
      if (msg.error !== undefined) this.closedError = new Error(msg.error);
      else if (msg.exit !== undefined) {
        this.closedError = new Error(`engine exited (${msg.exit})`);
      }
      for (const fn of this.listeners.slice()) fn(msg);
    };
    this.worker.onerror = (ev) => {
      const msg = ev.message || 'worker error';
      this.closedError = new Error(msg);
      for (const fn of this.listeners.slice()) fn({ error: msg });
    };
    this.worker.postMessage({ path: wasmPath, name: wasmName, sab: this.ring.buffer });
  }

  send(line: string): void {
    this.ring.push(this.enc.encode(`${line}\n`));
  }

  waitLines(
    stop: (line: string) => boolean,
    timeoutMs: number,
    onLine?: (line: string) => void,
  ): Promise<{ lines: string[]; timedOut: boolean }> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((finish, reject) => {
      const lines: string[] = [];
      let done = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners = this.listeners.filter((fn) => fn !== listener);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        finish({ lines, timedOut: true });
      }, timeoutMs);
      const listener = (msg: { line?: string; exit?: number; error?: string }) => {
        if (done) return;
        if (msg.error !== undefined || msg.exit !== undefined) {
          done = true;
          cleanup();
          reject(new Error(msg.error ?? `engine exited (${msg.exit})`));
          return;
        }
        if (msg.line !== undefined) {
          lines.push(msg.line);
          onLine?.(msg.line);
          if (stop(msg.line)) {
            done = true;
            cleanup();
            finish({ lines, timedOut: false });
          }
        }
      };
      this.listeners.push(listener);
    });
  }

  terminate(): void {
    this.ring.close();
    this.worker.terminate();
  }
}

/** an engine's `id` text without the email addresses some engines print, since engine-probes.json is public */
function withoutAddresses(text: string): string {
  return text
    .replaceAll(/\s*<[^<>\s@]+@[^<>\s]+>/g, '')
    .replaceAll(/\s*\b[^\s<>(),;@]+@[^\s<>(),;@]+\.[a-z]{2,}\b/gi, '')
    .trim();
}

async function startSession(
  wasmPath: string,
  wasmName: string,
): Promise<{
  session: ProbeSession;
  idName: string;
  idAuthor: string;
  options: ReturnType<typeof parseOptionsList>;
}> {
  const session = new ProbeSession(wasmPath, wasmName);
  try {
    const uciP = session.waitLines((l) => l.trim() === 'uciok', PROBE_STARTUP_MS);
    session.send('uci');
    const uciRes = await uciP;
    if (uciRes.timedOut) throw new Error('uci timed out');
    let idName = '';
    let idAuthor = '';
    const rawOpts: string[] = [];
    for (const line of uciRes.lines) {
      const t = line.trim();
      if (t.startsWith('id name ')) idName = withoutAddresses(t.slice(8));
      else if (t.startsWith('id author ')) idAuthor = withoutAddresses(t.slice(10));
      else if (t.startsWith('option ')) rawOpts.push(t);
    }
    const readyP = session.waitLines((l) => l.trim() === 'readyok', PROBE_STARTUP_MS);
    session.send('isready');
    const readyRes = await readyP;
    if (readyRes.timedOut) throw new Error('isready timed out');
    return { session, idName, idAuthor, options: parseOptionsList(rawOpts) };
  } catch (err) {
    session.terminate();
    throw err;
  }
}

async function probeWasmFile(wasmPath: string, wasmName: string): Promise<StaticEngineProbe> {
  const started = await startSession(wasmPath, wasmName);
  let session = started.session;
  try {
    const driver: CapabilityProbeDriver = {
      async prepare(timeoutMs, commands = []) {
        const rp = session.waitLines((l) => l.trim() === 'readyok', timeoutMs);
        for (const cmd of commands) session.send(cmd);
        session.send('ucinewgame');
        session.send('isready');
        const r = await rp;
        if (r.timedOut) throw new ProbeTimeoutError();
      },
      async search(position, limits, timeoutMs, onInfo) {
        const gp = session.waitLines(
          (l) => l.trim().startsWith('bestmove '),
          timeoutMs,
          (l) => {
            const info = parseInfo(l);
            if (info) onInfo(info);
          },
        );
        session.send(`position ${position}`);
        session.send(`go ${limits}`);
        const g = await gp;
        if (g.timedOut) throw new ProbeTimeoutError();
        const bestLine = g.lines.findLast((l) => l.trim().startsWith('bestmove ')) ?? '';
        return bestLine.trim().split(/\s+/)[1] ?? null;
      },
      async respawn() {
        session.terminate();
        session = (await startSession(wasmPath, wasmName)).session;
      },
    };

    const { clockProbe, nodesProbe, chess960Probe } = await runCapabilityProbes(
      driver,
      undefined,
      declaresChess960(started.options),
    );
    return staticProbeFromResults({
      idName: started.idName,
      idAuthor: started.idAuthor,
      options: started.options,
      nodesProbe,
      clockProbe,
      ...(chess960Probe ? { chess960Probe } : {}),
    });
  } finally {
    session.terminate();
  }
}

/** Probes served builds missing from `engine-probes.json` (or all when `--force` is passed). */
export async function probeCommand(
  args: string[],
  opts: {
    releases: readonly ProbeReleaseTarget[];
    outDir: string;
    probesPath: string;
    readCached: (path: string, want: string) => Uint8Array | null;
  },
): Promise<void> {
  const { releases, outDir, probesPath, readCached } = opts;
  const force = args.includes('--force');
  const wantedIds = new Set(args.filter((a) => !a.startsWith('--')));
  if (wantedIds.size > 0) {
    const known = new Set(releases.map((e) => e.id));
    const unknown = [...wantedIds].filter((id) => !known.has(id));
    if (unknown.length > 0) {
      fail(`unknown engine id(s) in engines.json: ${unknown.join(', ')}`);
    }
  }

  const probes = readProbes(probesPath);
  const orderedHashes = releases
    .toSorted((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
    .map((e) => e.sha256);
  mkdirSync(outDir, { recursive: true });

  const targets = releases.filter((e) => {
    if (wantedIds.size > 0 && !wantedIds.has(e.id)) return false;
    return force || !probes.has(e.sha256);
  });

  if (targets.length === 0) {
    console.log(`engine-probes.json: all ${releases.length} releases already probed`);
  } else {
    console.log(`Probing ${targets.length} of ${releases.length} served engines…`);
    for (const [i, e] of targets.entries()) {
      const wasmName = `${e.id}.wasm`;
      const wasmPath = join(outDir, wasmName);
      if (!readCached(wasmPath, e.sha256)) {
        const bytes = await download(e.url);
        const got = sha256(bytes);
        if (got !== e.sha256) {
          fail(`${e.id}: ${e.url} hashes to ${got}, and engines.json pins ${e.sha256}`);
        }
        writeFileSync(wasmPath, bytes);
      }
      const res = await probeWasmFile(wasmPath, wasmName);
      probes.set(e.sha256, res);
      // Persist after each engine so an error or interrupt never loses completed probes
      writeProbes(probesPath, probes, orderedHashes);
      const flags = [
        `nodes:${res.goNodes}`,
        `clock:${res.clock}`,
        res.reportsNps ? 'nps' : 'no-nps',
        ...(res.chess960 ? [`chess960:${res.chess960}`] : []),
        `${res.options.length} opts`,
      ].join(' ');
      console.log(`  [${i + 1}/${targets.length}] ${e.id} -> ${flags}`);
    }
  }

  writeProbes(probesPath, probes, orderedHashes);
  const written = new Set(orderedHashes.filter((h) => probes.has(h))).size;
  console.log(`engine-probes.json: wrote ${written} pins`);
}
