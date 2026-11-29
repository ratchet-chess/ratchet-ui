/**
 * Bun Worker that runs one WASI chess engine build via vendored `uci-over-wasi/wasi.ts` so
 * `bun run engines probe` can extract static UCI identity, options, and capability flags without
 * an external WASI binary or browser.
 */
import { readFileSync } from 'node:fs';
import {
  Ring,
  declarationOf,
  refusal,
  runModule,
  unthreaded,
} from '../vendor/uci-over-wasi/wasi.ts';

interface StartMessage {
  path: string;
  name: string;
  sab: SharedArrayBuffer;
}

declare const self: Worker;

async function run({ path, name, sab }: StartMessage): Promise<void> {
  try {
    const bytes = new Uint8Array(readFileSync(path));
    const decl = declarationOf(bytes);
    const why = refusal(decl, false);
    if (why) {
      self.postMessage({ error: `${name}: ${why}` });
      return;
    }
    const mod = await WebAssembly.compile(bytes);
    const ring = new Ring(sab);
    const dec = new TextDecoder();
    let partial = '';
    const code = runModule(
      mod,
      ring,
      [name],
      (fd, chunk) => {
        if (fd !== 1) return;
        partial += dec.decode(chunk, { stream: true });
        for (let nl = partial.indexOf('\n'); nl >= 0; nl = partial.indexOf('\n')) {
          self.postMessage({ line: partial.slice(0, nl).replace(/\r$/, '') });
          partial = partial.slice(nl + 1);
        }
      },
      unthreaded(bytes),
    );
    if (partial) self.postMessage({ line: partial.replace(/\r$/, '') });
    self.postMessage({ exit: code });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
}

self.onmessage = (e: MessageEvent<StartMessage>) => {
  void run(e.data);
};
