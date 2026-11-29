<script setup lang="ts">
/**
 * Season-level Model C bundle export modal for `LeaguePage`: inspects every division and playoff
 * tournament in a season, displays per-run readiness flags, lets the user include/skip runs, and
 * downloads one `<leagueId>-s<N>-bundles.zip` archive unpacked automatically by `consolidate.ts`.
 */
import { computed, onMounted, ref, watch } from 'vue';
import ModalDialog from '../../components/ModalDialog.vue';
import { buildSeasonBundlePack, type BuiltBundle } from '../../match/bundle.ts';
import type { SeasonRecord } from '../../match/league.ts';
import { useBooks } from '../../stores/books.ts';
import { useCalibration } from '../../stores/calibration.ts';
import { useEngines } from '../../stores/engines.ts';
import { useGames } from '../../stores/games.ts';
import type { Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import { assessItemReadiness, buildItemBundle, downloadBlob } from './bundleExport.ts';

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
    const readiness = assessItemReadiness(item, {
      calibration: calibration.data,
      engines: engines.list,
      books: books.list,
    });
    const failedLabels = readiness.checks.filter((c) => !c.ok).map((c) => c.label);
    return { item, readiness, failedLabels };
  }),
);

// Initialize selection once on open; on later live ticks, reconcile only added/removed IDs so user toggles persist.
let initialized = false;
let knownIds = new Set<string>();

watch(
  () => props.items,
  (items) => {
    if (!initialized) {
      if (items.length === 0) return;
      initialized = true;
      knownIds = new Set(items.map((i) => i.config.id));
      const finished = items.filter((i) => i.ended === 'done' && i.state.games.length > 0);
      const defaults =
        finished.length > 0 ? finished : items.filter((i) => i.state.games.length > 0);
      selectedIds.value = new Set(defaults.map((i) => i.config.id));
      return;
    }
    const currentIds = new Set(items.map((i) => i.config.id));
    let changed = false;
    const next = new Set(selectedIds.value);
    for (const id of next) {
      if (!currentIds.has(id)) {
        next.delete(id);
        changed = true;
      }
    }
    for (const item of items) {
      const id = item.config.id;
      if (!knownIds.has(id) && item.ended === 'done' && item.state.games.length > 0) {
        next.add(id);
        changed = true;
      }
    }
    knownIds = currentIds;
    if (changed) selectedIds.value = next;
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
    const ctx = {
      calibration: calibration.data,
      engines: engines.list,
      books: books.list,
      readPgn: (collection: string) => games.read(collection),
      submitter: submitter.value,
    };
    const built: BuiltBundle[] = [];
    for (const { item } of chosenRows.value) {
      built.push(await buildItemBundle(item, ctx));
    }
    const pack = await buildSeasonBundlePack(built, props.leagueId, props.season.number);
    downloadBlob(pack.blob, pack.filename);
    emit('close');
  } catch (e) {
    error.value = `Season bundle export failed: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <ModalDialog
    label="Export season bundles"
    max-width="xl"
    :busy="exporting"
    @close="emit('close')"
  >
    <template #header>
      <span class="subhead">Export Season {{ season.number }} bundles · {{ leagueName }}</span>
      <span
        v-if="chosenRows.length > 0"
        class="tag"
        :class="allEligible ? 'tone-good' : 'tone-warn'"
      >
        {{ allEligible ? 'WCRL ready' : 'Warnings — export allowed' }}
      </span>
    </template>

    <div class="flex flex-col gap-3">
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
            :disabled="exporting"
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
              {{ failedLabels.length === 1 ? 'Warning' : 'Warnings' }}:
              {{ failedLabels.join(', ') }}
            </div>
            <div v-else class="text-small text-dim">All WCRL checks pass</div>
          </div>
          <span class="tag num shrink-0" :class="readiness.eligible ? 'tone-good' : 'tone-warn'">
            {{
              readiness.eligible
                ? 'Pass'
                : `${failedLabels.length} ${failedLabels.length === 1 ? 'warning' : 'warnings'}`
            }}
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
          :disabled="exporting"
        />
      </label>

      <div v-if="error" class="text-dense text-bad">{{ error }}</div>
    </div>

    <template #footer>
      <button type="button" class="btn" :disabled="exporting" @click="emit('close')">Cancel</button>
      <button
        type="button"
        class="btn-primary"
        :disabled="exporting || chosenRows.length === 0"
        @click="downloadPack"
      >
        {{ exporting ? 'Building pack…' : `Download season pack (${count(chosenRows.length)})` }}
      </button>
    </template>
  </ModalDialog>
</template>
