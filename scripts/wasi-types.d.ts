/** Exposes Bun's `WebAssembly.Imports` on the global `WebAssembly` namespace for vendored `wasi.ts`. */
export {};

declare global {
  namespace WebAssembly {
    export type Imports = import('bun').WebAssembly.Imports;
  }
}
