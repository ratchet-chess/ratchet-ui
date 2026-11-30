import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import {
  CALIBRATION_PRESETS,
  CALIBRATION_SLICE_MS,
  CCRL_REF_NPS,
  loadCalibration,
  median,
  pickCalibration,
  saveCalibration,
  type CalibrationMode,
  type CalibrationSample,
  type DeviceCalibration,
} from '../engine/calibrate.ts';
import type { ServedEngine } from '../engine/manifest.ts';
import { PROBE_SUITES } from '../engine/options.ts';
import { inputMode, UciEngine } from '../engine/uci.ts';
import { ANCHOR_NAME } from '../ratings/list.ts';
import { useEngines } from './engines.ts';

/** Live progress of an in-flight sustained device speed calibration. */
export interface CalibrationProgress {
  concurrency: number;
  mode: CalibrationMode;
  phase: 'starting' | 'warmup' | 'measuring';
  elapsedMs: number;
  phaseTotalMs: number;
  totalMs: number;
}

const MIN_SLICE_MS = 150;

/**
 * Browser-local sustained device speed calibration using Stockfish 10 over the 3-position probe
 * suite. Keeps all requested workers saturated through a fixed warm-up and measurement window,
 * persisting idle and per-concurrency readings in localStorage (excluded from portable backups).
 */
export const useCalibration = defineStore('calibration', () => {
  const engines = useEngines();
  const data = reactive<DeviceCalibration>(loadCalibration());
  const progress = ref<CalibrationProgress | null>(null);
  const error = ref('');

  const liveWorkers = new Set<UciEngine>();
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  let runId = 0;
  /** whether stop() or a newer run() has replaced the run numbered `mine` */
  const isStaleRun = (mine: number) => mine !== runId;

  /** The Stockfish 10 anchor engine used for CCRL-baseline calibration, when served. */
  const anchor = computed<ServedEngine | undefined>(() =>
    engines.list.find((e) => e.id === ANCHOR_NAME),
  );

  /** True when `sample` was measured on a different anchor build than the one currently served. */
  function isStale(sample: CalibrationSample): boolean {
    const a = anchor.value;
    return a !== undefined && sample.sha256 !== a.sha256;
  }

  /** Selects the best calibration for `concurrency` (exact concurrent match, else idle). */
  function forConcurrency(concurrency: number) {
    return pickCalibration(data, concurrency);
  }

  /** Stops any running calibration immediately and discards partial results. */
  function stop(): void {
    runId++;
    clearInterval(progressTimer);
    progressTimer = undefined;
    for (const w of liveWorkers) w.terminate();
    liveWorkers.clear();
    progress.value = null;
  }

  /**
   * Calibrates sustained device speed using `concurrency` parallel Stockfish 10 workers (1 = idle).
   * Runs a fixed warm-up followed by a fixed measurement window (`short` = 30 s, `long` = 60 s),
   * keeping all workers continuously saturated across staggered positions.
   */
  async function run(concurrency: number, mode: CalibrationMode = 'short'): Promise<void> {
    stop();
    const mine = ++runId;
    error.value = '';
    const engine = anchor.value;
    if (!engine) {
      error.value = `Calibration requires ${ANCHOR_NAME} to be served in Engines.`;
      return;
    }

    const preset = CALIBRATION_PRESETS[mode];
    const hw = Math.max(1, navigator.hardwareConcurrency);
    const copies = Math.max(1, Math.min(concurrency, hw));
    const positions = PROBE_SUITES.three;
    const totalMs = preset.warmupMs + preset.measureMs;
    const prog = reactive<CalibrationProgress>({
      concurrency: copies,
      mode,
      phase: 'starting',
      elapsedMs: 0,
      phaseTotalMs: preset.warmupMs,
      totalMs,
    });
    progress.value = prog;

    const workers: UciEngine[] = [];
    try {
      const url = await engines.ensureWorkerUrl(engine);
      if (isStaleRun(mine)) return;
      for (let i = 0; i < copies; i++) {
        const w = new UciEngine(url);
        workers.push(w);
        liveWorkers.add(w);
      }

      // Initialize every worker with CCRL bench defaults (Hash 16 MB, Threads 1)
      await Promise.all(
        workers.map(async (w) => {
          await w.identify();
          w.send('setoption name Hash value 16');
          w.send('setoption name Threads value 1');
          await w.ready();
        }),
      );
      if (isStaleRun(mine)) return;

      const runStart = performance.now();
      const measureStart = runStart + preset.warmupMs;
      const measureEnd = measureStart + preset.measureMs;
      prog.phase = 'warmup';
      prog.elapsedMs = 0;
      prog.phaseTotalMs = preset.warmupMs;

      progressTimer = setInterval(() => {
        if (isStaleRun(mine)) return;
        const now = performance.now();
        if (now < measureStart) {
          prog.phase = 'warmup';
          prog.elapsedMs = Math.min(preset.warmupMs, Math.max(0, now - runStart));
          prog.phaseTotalMs = preset.warmupMs;
        } else {
          prog.phase = 'measuring';
          prog.elapsedMs = Math.min(preset.measureMs, Math.max(0, now - measureStart));
          prog.phaseTotalMs = preset.measureMs;
        }
      }, 200);

      // Every worker loops continuously over staggered positions so all workers stay loaded
      // through both warm-up and measurement without an idle straggler tail.
      const reads = await Promise.all(
        workers.map(async (w, workerIdx) => {
          let posIdx = workerIdx % positions.length;
          let totalNodes = 0;
          let measuredMs = 0;
          while (!isStaleRun(mine)) {
            const now = performance.now();
            if (now >= measureEnd) break;
            const pos = positions[posIdx % positions.length];
            posIdx++;
            if (!pos) break;
            w.send('ucinewgame');
            await w.ready();
            if (isStaleRun(mine)) break;

            const t0 = performance.now();
            if (t0 >= measureEnd) break;
            const warming = t0 < measureStart;
            const remaining = (warming ? measureStart : measureEnd) - t0;
            if (!warming && remaining < MIN_SLICE_MS) break;
            const sliceMs = Math.max(
              MIN_SLICE_MS,
              Math.min(CALIBRATION_SLICE_MS, Math.round(remaining)),
            );

            let lastNodes = 0;
            await w.go(pos.position, `movetime ${sliceMs}`, (info) => {
              if (info.nodes !== undefined) lastNodes = info.nodes;
            });
            const t1 = performance.now();
            if (!warming && lastNodes > 0) {
              totalNodes += lastNodes;
              measuredMs += Math.max(1, t1 - t0);
            }
          }
          return {
            nps: measuredMs > 0 ? (totalNodes * 1000) / measuredMs : 0,
            nodes: totalNodes,
            ms: measuredMs,
          };
        }),
      );
      if (isStaleRun(mine)) return;

      const valid = reads.filter((r) => r.nps > 0 && r.nodes > 0 && r.ms > 0);
      if (valid.length === 0) throw new Error('Anchor reported no node counts during calibration.');

      const npsValues = valid.map((r) => r.nps);
      const medNps = Math.round(median(npsValues));
      const sample: CalibrationSample = {
        concurrency: copies,
        nps: medNps,
        ratio: medNps / CCRL_REF_NPS,
        nodes: Math.round(median(valid.map((r) => r.nodes))),
        elapsedMs: Math.round(median(valid.map((r) => r.ms))),
        sha256: engine.sha256,
        measuredAt: new Date().toISOString(),
        inputMode: inputMode(),
        threads: hw,
        mode,
        ...(copies > 1
          ? {
              minNps: Math.round(Math.min(...npsValues)),
              maxNps: Math.round(Math.max(...npsValues)),
            }
          : {}),
      };

      if (copies === 1) data.idle = sample;
      else data.concurrent[copies] = sample;
      saveCalibration(data);
    } catch (e) {
      if (!isStaleRun(mine)) {
        error.value = e instanceof Error ? e.message : String(e);
      }
    } finally {
      clearInterval(progressTimer);
      progressTimer = undefined;
      for (const w of workers) {
        w.terminate();
        liveWorkers.delete(w);
      }
      if (!isStaleRun(mine)) progress.value = null;
    }
  }

  /** Removes one saved concurrent calibration entry. */
  function removeConcurrent(concurrency: number): void {
    delete data.concurrent[concurrency];
    saveCalibration(data);
  }

  /** Clears all saved device calibrations. */
  function clear(): void {
    data.idle = null;
    for (const k of Object.keys(data.concurrent)) delete data.concurrent[Number(k)];
    error.value = '';
    saveCalibration(data);
  }

  return {
    data,
    progress,
    error,
    anchor,
    isStale,
    forConcurrency,
    run,
    stop,
    removeConcurrent,
    clear,
  };
});
