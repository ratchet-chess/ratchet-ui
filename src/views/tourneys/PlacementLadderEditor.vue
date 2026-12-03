<script setup lang="ts">
/**
 * Placement ladder editor: manages rated reference rungs with auto-fill from Ratings or metadata,
 * inline Elo edits, and manual add/remove controls.
 */
import { computed, ref, watch } from 'vue';
import type { Rules } from '../../chess/game.ts';
import type { EngineRatingLookup } from '../../engine/filter.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import EngineCombo from './EngineCombo.vue';
import { autoLadder, referenceEloOf, type LadderRung } from './picker.ts';
import { finiteNum, sortLadder } from './setupForm.ts';

const props = defineProps<{
  engines: readonly ServedEngine[];
  /** the ratings of the setup's rules: Chess960's has no metadata to fall back on */
  ratings: ReadonlyMap<string, EngineRatingLookup>;
  rules: Rules;
  exclude: readonly string[];
}>();

const auto = () =>
  autoLadder(props.engines, props.ratings, new Set(props.exclude), undefined, props.rules);

const ladder = defineModel<LadderRung[]>({ required: true });
const touched = defineModel<boolean>('touched', { required: true });

const addRungId = ref('');
const addRungElo = ref(2000);

const engineIds = computed(() => props.engines.map((e) => e.id));
const engineMap = computed(() => new Map(props.engines.map((e) => [e.id, e])));
const sortedLadder = computed(() => sortLadder(ladder.value));
const availableForLadder = computed(() => {
  const taken = new Set([...props.exclude, ...ladder.value.map((r) => r.id)]);
  return engineIds.value.filter((id) => !taken.has(id));
});

function autoFill(): void {
  ladder.value = auto();
  touched.value = false;
}

function clearLadder(): void {
  ladder.value = [];
  touched.value = true;
}

function addRung(): void {
  const id = addRungId.value.trim();
  const elo = Number(addRungElo.value);
  if (!id || !engineIds.value.includes(id) || !Number.isFinite(elo)) return;
  if (ladder.value.some((r) => r.id === id)) return;
  ladder.value = [...ladder.value, { id, elo: Math.round(elo), source: 'custom' }];
  touched.value = true;
  addRungId.value = '';
}

function setRungElo(id: string, raw: string): void {
  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  ladder.value = ladder.value.map((r) =>
    r.id === id ? { ...r, elo: Math.round(n), source: 'custom' } : r,
  );
  touched.value = true;
}

function removeRung(id: string): void {
  ladder.value = ladder.value.filter((r) => r.id !== id);
  touched.value = true;
}

watch(
  [() => props.engines.length, () => props.ratings, () => props.exclude],
  () => {
    if (!touched.value) ladder.value = auto();
  },
  { immediate: true, deep: true },
);

watch(addRungId, (id) => {
  const e = engineMap.value.get(id);
  const refElo = e ? referenceEloOf(e, props.ratings, props.rules) : null;
  if (refElo) addRungElo.value = refElo.elo;
});
</script>

<template>
  <div class="min-w-0 rounded-md border border-line bg-panel2">
    <div class="flex flex-wrap items-center gap-1.5 border-b border-row px-2 py-1.5">
      <span class="num text-dense text-dim"
        ><b class="font-semibold text-text">{{ sortedLadder.length }}</b> rungs</span
      >
      <span class="flex-1" />
      <button
        type="button"
        class="btn-sm"
        :title="
          rules === 'chess960'
            ? 'Select up to 12 evenly spaced engines rated in the Chess960 pool'
            : 'Select up to 12 evenly spaced rated engines from Ratings or metadata'
        "
        @click="autoFill"
      >
        Auto-fill
      </button>
      <button
        type="button"
        class="btn-sm"
        :disabled="sortedLadder.length === 0"
        @click="clearLadder"
      >
        Clear
      </button>
    </div>

    <div class="max-h-44 overflow-auto">
      <div
        v-for="r in sortedLadder"
        :key="r.id"
        class="num grid grid-cols-[minmax(0,1fr)_5rem_auto_1.5rem] items-center gap-1.5 border-b border-row px-2 py-1 text-dense last:border-b-0"
      >
        <span class="truncate" :title="r.id">{{ r.id }}</span>
        <input
          :value="r.elo"
          type="number"
          class="field-sm num no-spin w-full text-right"
          :aria-label="`Elo for ${r.id}`"
          @change="setRungElo(r.id, ($event.target as HTMLInputElement).value)"
        />
        <span class="text-label text-faint">{{ r.source }}</span>
        <button
          type="button"
          class="px-0.5 text-dense text-faint hover:text-text"
          title="Remove rung"
          @click="removeRung(r.id)"
        >
          ✕
        </button>
      </div>
      <div v-if="sortedLadder.length === 0" class="px-2 py-2.5 text-dense text-faint">
        {{
          rules === 'chess960'
            ? 'No engine is rated in the Chess960 pool yet.'
            : 'No rated engines found yet.'
        }}
        Add at least two rungs below with estimated Elos.
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 border-t border-row bg-panel px-2 py-1.5">
      <EngineCombo
        v-model="addRungId"
        :engines="availableForLadder"
        placeholder="Pick rung engine…"
      />
      <input
        v-model.number="addRungElo"
        type="number"
        placeholder="Elo"
        aria-label="New rung Elo"
        class="field-sm num no-spin w-20 text-right"
      />
      <button
        type="button"
        class="btn-sm"
        :disabled="!addRungId || !finiteNum(addRungElo)"
        @click="addRung"
      >
        Add rung
      </button>
    </div>
  </div>
</template>
