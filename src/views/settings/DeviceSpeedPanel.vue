<script setup lang="ts">
/**
 * Settings panel for measuring sustained browser device speed with Stockfish 10 at idle (1 worker)
 * and at user-chosen tournament concurrency, relative to CCRL's Intel i7-4770K baseline.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import Panel from '../../components/Panel.vue';
import Segmented from '../../components/Segmented.vue';
import {
  CALIBRATION_PRESETS,
  defaultClockConcurrency,
  ratioText,
  scaledPresets,
  type CalibrationMode,
  type CalibrationSample,
} from '../../engine/calibrate.ts';
import { ANCHOR_NAME } from '../../ratings/list.ts';
import { useCalibration } from '../../stores/calibration.ts';
import { useEngines } from '../../stores/engines.ts';
import { thousands, whenText } from '../../ui/format.ts';

const route = useRoute();
const engines = useEngines();
const calibration = useCalibration();

const threads = navigator.hardwareConcurrency || 1;
const maxConcurrent = Math.max(2, threads);

const MODE_OPTIONS = [
  {
    value: 'short' as const,
    label: CALIBRATION_PRESETS.short.label,
    title: '5 s warm-up + 25 s saturated measurement',
  },
  {
    value: 'long' as const,
    label: CALIBRATION_PRESETS.long.label,
    title: '15 s warm-up + 45 s saturated measurement past typical 28–56 s CPU boost tau',
  },
];

const mode = ref<CalibrationMode>('short');

function initialConcurrency(): number {
  const q = Number(route.query['concurrency']);
  if (Number.isInteger(q) && q >= 2 && q <= maxConcurrent) return q;
  return Math.max(2, Math.min(maxConcurrent, defaultClockConcurrency(threads)));
}

const targetConcurrency = ref(initialConcurrency());
watch(
  () => route.query['concurrency'],
  (v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 2 && n <= maxConcurrent) targetConcurrency.value = n;
  },
);

const quickTargets = computed(() => {
  const picks: { label: string; value: number }[] = [];
  const clockDefault = Math.max(2, Math.min(maxConcurrent, defaultClockConcurrency(threads)));
  if (threads >= 4) picks.push({ label: `Half−1 (${clockDefault})`, value: clockDefault });
  const half = Math.max(2, Math.floor(threads / 2));
  if (threads >= 4 && half !== clockDefault) picks.push({ label: `Half (${half})`, value: half });
  if (maxConcurrent !== clockDefault && maxConcurrent !== half) {
    picks.push({ label: `All (${maxConcurrent})`, value: maxConcurrent });
  }
  return picks;
});

const idle = computed(() => calibration.data.idle);
const concurrentEntries = computed<CalibrationSample[]>(() =>
  Object.values(calibration.data.concurrent).toSorted((a, b) => a.concurrency - b.concurrency),
);
const hasAny = computed(() => idle.value !== null || concurrentEntries.value.length > 0);
const busy = computed(() => calibration.progress !== null);

const previewSource = computed(() => calibration.forConcurrency(targetConcurrency.value));
const previewPresets = computed(() =>
  previewSource.value ? scaledPresets(previewSource.value.sample.ratio) : [],
);

const progressText = computed(() => {
  const p = calibration.progress;
  if (!p) return '';
  const workers = p.concurrency === 1 ? 'idle' : `${p.concurrency} concurrent`;
  if (p.phase === 'starting') return `Starting ${ANCHOR_NAME} (${workers})…`;
  const doneSec = Math.floor(p.elapsedMs / 1000);
  const totalSec = Math.round(p.phaseTotalMs / 1000);
  if (p.phase === 'warmup') return `Warming up (${workers} · ${doneSec}/${totalSec} s)…`;
  return `Measuring (${workers} · ${doneSec}/${totalSec} s)…`;
});

const when = (iso: string) => whenText(iso, Date.now());

function sampleDetail(s: CalibrationSample): string {
  const sec = Math.max(1, Math.round(s.elapsedMs / 1000));
  const dur = s.mode ? `${sec} s ${s.mode}` : `${sec} s`;
  const spread =
    s.minNps && s.maxNps && s.maxNps > s.minNps
      ? ` (${thousands(s.minNps)}–${thousands(s.maxNps)})`
      : '';
  return `${thousands(s.nps)} nps${spread} · ${dur} · ${when(s.measuredAt)}`;
}

function runConcurrent(): void {
  const n = Math.max(2, Math.min(maxConcurrent, Math.round(targetConcurrency.value || 2)));
  targetConcurrency.value = n;
  void calibration.run(n, mode.value);
}

onMounted(() => {
  void engines.load();
});
</script>

<template>
  <Panel title="Device speed" note="Stockfish 10 vs CCRL i7-4770K · in browser only">
    <div
      class="grid grid-cols-[max-content_1fr] items-center gap-x-3.5 gap-y-2 px-3 py-2.5 text-dense"
    >
      <span class="flex items-center justify-between gap-2 text-dim">
        Duration
        <HelpTip>
          Fixed-time saturated run over 3 positions (Hash 16 MB, 1 thread per worker). Short runs 5
          s warm-up + 25 s measured; Long runs 15 s warm-up + 45 s measured to settle past CPU boost
          tau (typically 28–56 s).
        </HelpTip>
      </span>
      <span class="flex flex-wrap items-center gap-2">
        <Segmented v-model="mode" size="sm" :options="MODE_OPTIONS" :disabled="busy" />
      </span>

      <span class="flex items-center justify-between gap-2 text-dim">
        Idle (1)
        <HelpTip>
          Measures one Stockfish 10 worker against CCRL's Intel i7-4770K baseline (~1,280 k nps).
          Kept in browser storage only and excluded from backups.
        </HelpTip>
      </span>
      <span class="flex flex-wrap items-center gap-2">
        <button
          class="btn-sm"
          :disabled="!calibration.anchor || busy"
          @click="calibration.run(1, mode)"
        >
          {{ idle ? 'Re-calibrate' : 'Calibrate' }}
        </button>
        <template v-if="idle">
          <span class="num font-medium text-text">{{ ratioText(idle.ratio) }}</span>
          <span class="num text-dim">· {{ sampleDetail(idle) }}</span>
          <span v-if="calibration.isStale(idle)" class="tag tone-warn">build changed</span>
        </template>
        <span v-else class="text-dim">Not calibrated</span>
      </span>

      <span class="flex items-center justify-between gap-2 text-dim">
        At concurrency
        <HelpTip>
          Runs multiple Stockfish 10 workers simultaneously at full saturation to measure cache,
          memory, and thermal scaling at your tournament concurrency. Tourneys uses an exact
          concurrency reading first, falling back to idle.
        </HelpTip>
      </span>
      <span class="flex flex-wrap items-center gap-2">
        <input
          v-model.number="targetConcurrency"
          type="number"
          min="2"
          :max="maxConcurrent"
          class="field-sm num no-spin w-16 text-right"
          aria-label="Tournament concurrency to calibrate"
          :disabled="busy || threads < 2"
        />
        <button
          class="btn-sm"
          :disabled="!calibration.anchor || busy || threads < 2"
          @click="runConcurrent"
        >
          Calibrate at {{ targetConcurrency }}
        </button>
        <span class="num text-dim">of {{ threads }} threads</span>
        <template v-if="quickTargets.length > 0">
          <button
            v-for="q in quickTargets"
            :key="q.value"
            type="button"
            class="btn-sm"
            :disabled="busy || targetConcurrency === q.value"
            @click="targetConcurrency = q.value"
          >
            {{ q.label }}
          </button>
        </template>
      </span>

      <template v-if="concurrentEntries.length > 0">
        <span class="self-start pt-1 text-dim">Saved</span>
        <div class="flex flex-col gap-1">
          <div
            v-for="s in concurrentEntries"
            :key="s.concurrency"
            class="num flex flex-wrap items-center gap-2"
          >
            <span class="text-text">{{ s.concurrency }} concurrent</span>
            <span class="font-medium text-text">{{ ratioText(s.ratio) }}</span>
            <span class="text-dim">· {{ sampleDetail(s) }}</span>
            <span v-if="calibration.isStale(s)" class="tag tone-warn">build changed</span>
            <button
              class="btn-sm"
              title="Remove saved concurrency calibration"
              :disabled="busy"
              @click="calibration.removeConcurrent(s.concurrency)"
            >
              ✕
            </button>
          </div>
        </div>
      </template>

      <template v-if="previewSource">
        <span class="text-dim">Scaled controls</span>
        <span class="num flex flex-wrap items-center gap-x-3 gap-y-1">
          <span v-for="p in previewPresets" :key="p.id">
            <span class="text-dim">{{ p.name }}</span>
            <span class="ml-1 text-text">{{ p.control }}</span>
          </span>
          <span class="text-small text-faint">
            {{
              previewSource.sample.concurrency > 1
                ? `from ${previewSource.sample.concurrency} concurrent`
                : 'from idle'
            }}
          </span>
        </span>
      </template>
    </div>

    <div
      v-if="(engines.loaded && !calibration.anchor) || busy || calibration.error || hasAny"
      class="flex flex-wrap items-center gap-2 border-t border-row px-3 py-1.5 text-dense"
    >
      <template v-if="busy">
        <span class="num text-dim">{{ progressText }}</span>
        <button class="btn-sm ml-auto" @click="calibration.stop()">Stop</button>
      </template>
      <span v-else-if="calibration.error" class="text-bad">{{ calibration.error }}</span>
      <span v-else-if="engines.loaded && !calibration.anchor" class="text-dim">
        Requires <span class="mono">{{ ANCHOR_NAME }}</span> in Engines to calibrate against CCRL's
        Intel i7-4770K baseline.
      </span>
      <span v-else class="text-small text-dim">
        Available as scaled presets in Tourneys setup.
      </span>
      <button v-if="hasAny && !busy" class="btn-sm ml-auto" @click="calibration.clear()">
        Clear
      </button>
    </div>
  </Panel>
</template>
