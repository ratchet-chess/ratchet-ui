<script setup lang="ts">
/**
 * Model C submission bundle export modal: shows WCRL readiness checks (warn, do not block) and
 * builds a self-contained zip archive containing manifest.json, config.json, pairs.jsonl,
 * games.jsonl, optional end.json, and games.pgn.
 */
import { computed, onMounted, ref } from 'vue';
import {
  assessBundleReadiness,
  buildBundleZip,
  resolveBundleBook,
  resolveBundleEngines,
} from '../../match/bundle.ts';
import { analyzeDrift } from '../../match/drift.ts';
import { readText } from '../../storage/opfs.ts';
import { useBooks } from '../../stores/books.ts';
import { useCalibration } from '../../stores/calibration.ts';
import { useEngines } from '../../stores/engines.ts';
import { useGames } from '../../stores/games.ts';
import { collectionOf, TOURNAMENTS, type Item } from '../../stores/tournaments.ts';

const props = defineProps<{ item: Item }>();
const emit = defineEmits<{ close: [] }>();

const engines = useEngines();
const books = useBooks();
const games = useGames();
const calibration = useCalibration();

onMounted(() => {
  void engines.load();
  void books.load();
});

const submitter = ref('');
const exporting = ref(false);
const error = ref('');

const drift = computed(() =>
  analyzeDrift(props.item.config.control, props.item.state.games, props.item.config.paired),
);
const bundleEngines = computed(() =>
  resolveBundleEngines(props.item.config.entrants, engines.list),
);
const bundleBook = computed(() => resolveBundleBook(props.item.config.book, books.list));
const calConcurrency = computed(
  () => calibration.data.concurrent[props.item.config.concurrency] ?? null,
);
const readiness = computed(() =>
  assessBundleReadiness({
    config: props.item.config,
    games: props.item.state.games,
    ended: props.item.ended,
    calibration: { concurrency: calConcurrency.value, idle: calibration.data.idle },
    drift: drift.value,
    engines: bundleEngines.value,
    book: bundleBook.value,
  }),
);

async function downloadBundle(): Promise<void> {
  if (exporting.value) return;
  exporting.value = true;
  error.value = '';
  try {
    const id = props.item.config.id;
    const folder = [...TOURNAMENTS, id];
    const [configText, pairsText, gamesText, endText, pgnText] = await Promise.all([
      readText(folder, 'config.json'),
      readText(folder, 'pairs.jsonl'),
      readText(folder, 'games.jsonl'),
      readText(folder, 'end.json'),
      games.read(collectionOf(id)),
    ]);
    const built = await buildBundleZip({
      config: props.item.config,
      configText: configText ?? JSON.stringify(props.item.config, null, 1),
      pairsText: pairsText ?? '',
      gamesText: gamesText ?? '',
      endText,
      pgnText,
      ended: props.item.ended,
      calibration: calibration.data,
      engines: engines.list,
      books: books.list,
      runtime: {
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency || 1,
        crossOriginIsolated: window.crossOriginIsolated === true,
        inputMode:
          calConcurrency.value?.inputMode ??
          calibration.data.idle?.inputMode ??
          (window.crossOriginIsolated ? 'sab' : 'xhr'),
      },
      submitter: submitter.value,
    });
    const url = URL.createObjectURL(built.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = built.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    emit('close');
  } catch (e) {
    error.value = `Bundle export failed: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-bg/75 p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Export submission bundle"
    @click.self="emit('close')"
  >
    <div class="w-full max-w-lg rounded-md border border-line bg-panel shadow-xl">
      <div
        class="flex items-center justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3.5 py-2.5"
      >
        <span class="subhead">Export submission bundle</span>
        <span class="tag" :class="readiness.eligible ? 'tone-good' : 'tone-warn'">
          {{ readiness.eligible ? 'WCRL ready' : 'Warnings — export allowed' }}
        </span>
      </div>

      <div class="flex flex-col gap-3 p-3.5 text-dense">
        <p class="text-dim">
          Packs <span class="mono">manifest.json</span>, <span class="mono">config.json</span>,
          pair/game logs, <span class="mono">games.pgn</span>, calibration, drift analysis, and
          engine/book SHA-256 hashes into one zip archive.
        </p>

        <div class="rounded-md border border-line bg-panel2">
          <div
            v-for="chk in readiness.checks"
            :key="chk.id"
            class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-2 border-b border-row px-2.5 py-1.5 last:border-0"
          >
            <span class="tag" :class="chk.ok ? 'tone-good' : 'tone-warn'">
              {{ chk.ok ? 'Pass' : 'Warn' }}
            </span>
            <div class="min-w-0">
              <div class="font-medium text-text">{{ chk.label }}</div>
              <div class="truncate text-small text-dim" :title="chk.detail">{{ chk.detail }}</div>
            </div>
          </div>
        </div>

        <label class="flex flex-col gap-1 text-small text-dim">
          Submitter handle or note (optional)
          <input
            v-model="submitter"
            type="text"
            placeholder="e.g. github-handle"
            class="field w-full"
          />
        </label>

        <div v-if="error" class="text-dense text-bad">{{ error }}</div>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button type="button" class="btn" @click="emit('close')">Cancel</button>
          <button type="button" class="btn-primary" :disabled="exporting" @click="downloadBundle">
            {{ exporting ? 'Building zip…' : 'Download bundle (.zip)' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
