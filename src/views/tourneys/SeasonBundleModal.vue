<script setup lang="ts">
/**
 * Season-level Model C bundle export modal for `LeaguePage`: inspects every division and playoff
 * tournament in a season, displays per-run readiness flags, lets the user include/skip runs, and
 * downloads one `<leagueId>-s<N>-bundles.zip` archive unpacked automatically by `consolidate.ts`.
 */
import { computed, onMounted, ref, watch } from 'vue';
import {
  assessBundleReadiness,
  buildBundleZip,
  buildSeasonBundlePack,
  resolveBundleBook,
  resolveBundleEngines,
  type BuiltBundle,
} from '../../match/bundle.ts';
import { analyzeDrift } from '../../match/drift.ts';
import type { SeasonRecord } from '../../match/league.ts';
import { readText } from '../../storage/opfs.ts';
import { useBooks } from '../../stores/books.ts';
import { useCalibration } from '../../stores/calibration.ts';
import { useEngines } from '../../stores/engines.ts';
import { useGames } from '../../stores/games.ts';
import { collectionOf, TOURNAMENTS, type Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';

const props = defineProps<{
  leagueId: string;
  leagueName: string;
  season: SeasonRecord;
  items: readonly Item[];
}>();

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
const selectedIds = ref(new Set<string>());

const rows = computed(() =>
  props.items.map((item) => {
    const drift = analyzeDrift(item.config.control, item.state.games, item.config.paired);
    const calCon = calibration.data.concurrent[item.config.concurrency] ?? null;
    const readiness = assessBundleReadiness({
      config: item.config,
      games: item.state.games,
      ended: item.ended,
      calibration: { concurrency: calCon, idle: calibration.data.idle },
      drift,
      engines: resolveBundleEngines(item.config.entrants, engines.list),
      book: resolveBundleBook(item.config.book, books.list),
    });
    const failedLabels = readiness.checks.filter((c) => !c.ok).map((c) => c.label);
    return { item, readiness, failedLabels };
  }),
);

watch(
  () => props.items,
  (items) => {
    const finished = items.filter((i) => i.ended === 'done' && i.state.games.length > 0);
    const defaults = finished.length > 0 ? finished : items.filter((i) => i.state.games.length > 0);
    selectedIds.value = new Set(defaults.map((i) => i.config.id));
  },
  { immediate: true },
);

const chosenRows = computed(() =>
  rows.value.filter((r) => selectedIds.value.has(r.item.config.id)),
);
const allEligible = computed(
  () => chosenRows.value.length > 0 && chosenRows.value.every((r) => r.readiness.eligible),
);

function toggle(id: string, on: boolean): void {
  const next = new Set(selectedIds.value);
  if (on) next.add(id);
  else next.delete(id);
  selectedIds.value = next;
}

async function downloadPack(): Promise<void> {
  if (exporting.value || chosenRows.value.length === 0) return;
  exporting.value = true;
  error.value = '';
  try {
    const built: BuiltBundle[] = [];
    for (const { item } of chosenRows.value) {
      const id = item.config.id;
      const folder = [...TOURNAMENTS, id];
      const [configText, pairsText, gamesText, endText, pgnText] = await Promise.all([
        readText(folder, 'config.json'),
        readText(folder, 'pairs.jsonl'),
        readText(folder, 'games.jsonl'),
        readText(folder, 'end.json'),
        games.read(collectionOf(id)),
      ]);
      const calCon = calibration.data.concurrent[item.config.concurrency] ?? null;
      built.push(
        await buildBundleZip({
          config: item.config,
          configText: configText ?? JSON.stringify(item.config, null, 1),
          pairsText: pairsText ?? '',
          gamesText: gamesText ?? '',
          endText,
          pgnText,
          ended: item.ended,
          calibration: calibration.data,
          engines: engines.list,
          books: books.list,
          runtime: {
            userAgent: navigator.userAgent,
            hardwareConcurrency: navigator.hardwareConcurrency || 1,
            crossOriginIsolated: window.crossOriginIsolated === true,
            inputMode:
              calCon?.inputMode ??
              calibration.data.idle?.inputMode ??
              (window.crossOriginIsolated ? 'sab' : 'xhr'),
          },
          submitter: submitter.value,
        }),
      );
    }
    const pack = await buildSeasonBundlePack(built, props.leagueId, props.season.number);
    const url = URL.createObjectURL(pack.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = pack.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    emit('close');
  } catch (e) {
    error.value = `Season bundle export failed: ${e instanceof Error ? e.message : String(e)}`;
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
    aria-label="Export season bundles"
    @click.self="emit('close')"
  >
    <div class="w-full max-w-xl rounded-md border border-line bg-panel shadow-xl">
      <div
        class="flex items-center justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3.5 py-2.5"
      >
        <span class="subhead"> Export Season {{ season.number }} bundles · {{ leagueName }} </span>
        <span
          v-if="chosenRows.length > 0"
          class="tag"
          :class="allEligible ? 'tone-good' : 'tone-warn'"
        >
          {{ allEligible ? 'WCRL ready' : 'Warnings — export allowed' }}
        </span>
      </div>

      <div class="flex flex-col gap-3 p-3.5 text-dense">
        <p class="text-dim">
          Packs each selected division and playoff bundle into one archive compatible with
          <span class="mono">bun run consolidate --in</span>.
        </p>

        <div class="max-h-64 overflow-y-auto rounded-md border border-line bg-panel2">
          <label
            v-for="{ item, readiness, failedLabels } in rows"
            :key="item.config.id"
            class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 border-b border-row px-2.5 py-2 last:border-0 hover:bg-hover"
          >
            <input
              type="checkbox"
              class="mt-0.5 accent-accent"
              :checked="selectedIds.has(item.config.id)"
              @change="toggle(item.config.id, ($event.target as HTMLInputElement).checked)"
            />
            <div class="min-w-0">
              <div class="flex flex-wrap items-baseline gap-1.5">
                <span class="truncate font-medium text-text">{{ item.config.name }}</span>
                <span class="num text-small text-dim">
                  {{ count(item.state.games.length) }} games
                </span>
              </div>
              <div
                v-if="failedLabels.length > 0"
                class="truncate text-small text-warn"
                :title="failedLabels.join(', ')"
              >
                Warn: {{ failedLabels.join(', ') }}
              </div>
              <div v-else class="text-small text-dim">All WCRL checks pass</div>
            </div>
            <span class="tag shrink-0" :class="readiness.eligible ? 'tone-good' : 'tone-warn'">
              {{ readiness.eligible ? 'Pass' : `${failedLabels.length} warn` }}
            </span>
          </label>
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
          <button
            type="button"
            class="btn-primary"
            :disabled="exporting || chosenRows.length === 0"
            @click="downloadPack"
          >
            {{
              exporting ? 'Building pack…' : `Download season pack (${count(chosenRows.length)})`
            }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
