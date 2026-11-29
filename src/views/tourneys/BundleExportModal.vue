<script setup lang="ts">
/**
 * Model C submission bundle export modal: shows WCRL readiness checks (warn, do not block) and
 * builds a self-contained zip archive containing manifest.json, config.json, pairs.jsonl,
 * games.jsonl, optional end.json, and games.pgn.
 */
import { computed, onMounted, ref } from 'vue';
import ModalDialog from '../../components/ModalDialog.vue';
import { useBooks } from '../../stores/books.ts';
import { useCalibration } from '../../stores/calibration.ts';
import { useEngines } from '../../stores/engines.ts';
import { useGames } from '../../stores/games.ts';
import type { Item } from '../../stores/tournaments.ts';
import { assessItemReadiness, buildItemBundle, downloadBlob } from './bundleExport.ts';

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

const readiness = computed(() =>
  assessItemReadiness(props.item, {
    calibration: calibration.data,
    engines: engines.list,
    books: books.list,
  }),
);

async function downloadBundle(): Promise<void> {
  if (exporting.value) return;
  exporting.value = true;
  error.value = '';
  try {
    const built = await buildItemBundle(props.item, {
      calibration: calibration.data,
      engines: engines.list,
      books: books.list,
      readPgn: (collection) => games.read(collection),
      submitter: submitter.value,
    });
    downloadBlob(built.blob, built.filename);
    emit('close');
  } catch (e) {
    error.value = `Bundle export failed: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <ModalDialog label="Export submission bundle" :busy="exporting" @close="emit('close')">
    <template #header>
      <span class="subhead">Export submission bundle</span>
      <span class="tag" :class="readiness.eligible ? 'tone-good' : 'tone-warn'">
        {{ readiness.eligible ? 'WCRL ready' : 'Warnings — export allowed' }}
      </span>
    </template>

    <div class="flex flex-col gap-3">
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
            {{ chk.ok ? 'Pass' : 'Warning' }}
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
          :disabled="exporting"
        />
      </label>

      <div v-if="error" class="text-dense text-bad">{{ error }}</div>
    </div>

    <template #footer>
      <button type="button" class="btn" :disabled="exporting" @click="emit('close')">Cancel</button>
      <button type="button" class="btn-primary" :disabled="exporting" @click="downloadBundle">
        {{ exporting ? 'Building zip…' : 'Download bundle (.zip)' }}
      </button>
    </template>
  </ModalDialog>
</template>
