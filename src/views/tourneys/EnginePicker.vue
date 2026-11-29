<script setup lang="ts">
/**
 * A tournament's field picked from the available engines, designed for lists of a hundred or more:
 * search, family, Elo range, and kind/eval/year/capability/rating filters above a sortable engine
 * list with Ratings' Elo; the selected field beside or below it in seeding order, reordered by
 * headers, drag, or arrows, with duplicates added through +.
 */
import { computed, ref, watch } from 'vue';
import EngineFilterBar from '../../components/EngineFilterBar.vue';
import {
  emptyEngineFilter,
  filterEngines,
  formatEngineElo,
  ratingsByEngine,
  sortEngines,
  type EngineFilter,
} from '../../engine/filter.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import type { RatingList } from '../../ratings/list.ts';
import { useEngines } from '../../stores/engines.ts';
import { sortFieldIds, type PickerSort, type PickerSortKey } from './picker.ts';

const props = defineProps<{
  engines: readonly ServedEngine[];
  ratings: RatingList;
  /** how many at the top of the field are seeds, tagged as such */
  seeds: number;
}>();
const model = defineModel<string[]>({ required: true });

/**
 * the field as edited here: each edit reads this, not the prop, which the parent updates a render
 * later, so two edits in one task both count
 */
const field = ref<string[]>([...model.value]);
watch(model, (m) => {
  if (m.join('\n') !== field.value.join('\n')) field.value = [...m];
});
watch(field, (f) => (model.value = [...f]));

// ── filters and sorting ────────────────────────────────────────────────────
const engineStore = useEngines();
const filter = ref<EngineFilter>(emptyEngineFilter());

const leftSort = ref<PickerSort>({ key: 'name', dir: 'asc' });
/** active one-shot reorder of the selected field; null after any manual order change */
const rightSort = ref<PickerSort | null>(null);

const ratingsMap = computed(() => ratingsByEngine(props.ratings));

const filtered = computed(() =>
  filterEngines(props.engines, ratingsMap.value, filter.value, engineStore.inspections),
);
const shown = computed(() => sortEngines(filtered.value, ratingsMap.value, leftSort.value));

const inField = computed(() => new Set(field.value));
const addable = computed(() => shown.value.filter((e) => !inField.value.has(e.id)));

function toggleLeftSort(key: PickerSortKey): void {
  if (leftSort.value.key === key) {
    leftSort.value = { key, dir: leftSort.value.dir === 'asc' ? 'desc' : 'asc' };
  } else {
    leftSort.value = { key, dir: key === 'elo' ? 'desc' : 'asc' };
  }
}

function reorderField(key: PickerSortKey): void {
  if (field.value.length < 2) return;
  const dir: PickerSort['dir'] =
    rightSort.value?.key === key
      ? rightSort.value.dir === 'asc'
        ? 'desc'
        : 'asc'
      : key === 'elo'
        ? 'desc'
        : 'asc';
  const nextSort: PickerSort = { key, dir };
  rightSort.value = nextSort;
  field.value = sortFieldIds(field.value, ratingsMap.value, nextSort);
}

// ── field edits ────────────────────────────────────────────────────────────
function tick(id: string, on: boolean): void {
  field.value = on ? [...field.value, id] : field.value.filter((x) => x !== id);
  rightSort.value = null;
}
function addShown(): void {
  field.value = [...field.value, ...addable.value.map((e) => e.id)];
  rightSort.value = null;
}
function clearField(): void {
  field.value = [];
  rightSort.value = null;
}
function move(from: number, to: number): void {
  if (to < 0 || to >= field.value.length || from === to) return;
  const next = [...field.value];
  const [x] = next.splice(from, 1);
  if (x !== undefined) next.splice(to, 0, x);
  field.value = next;
  rightSort.value = null;
}
function again(i: number): void {
  const next = [...field.value];
  const x = next[i];
  if (x !== undefined) next.splice(i + 1, 0, x);
  field.value = next;
  rightSort.value = null;
}
function remove(i: number): void {
  field.value = field.value.filter((_, k) => k !== i);
}

const dragging = ref<number | null>(null);
function drop(to: number): void {
  if (dragging.value !== null) move(dragging.value, to);
  dragging.value = null;
}

const eloOf = (id: string) => formatEngineElo(ratingsMap.value.get(id));

const head =
  'flex min-h-10 items-center gap-1.5 border-b border-row px-2 py-1.5 text-dense text-dim';
const icon = 'px-0.5 text-dense text-faint hover:text-text';
const sortBtn =
  'inline-flex items-center gap-1 text-small font-medium text-dim hover:text-text cursor-pointer';
</script>

<template>
  <div class="@container">
    <div
      class="grid rounded-md border border-line bg-panel2 @2xl:grid-cols-2 @2xl:divide-x @2xl:divide-line"
    >
      <!-- ── available engines ────────────────────────────────────────────── -->
      <div class="flex min-w-0 flex-col max-@2xl:border-b max-@2xl:border-line">
        <div :class="head">
          <input
            v-model="filter.query"
            type="search"
            :placeholder="`Search ${engines.length} engines`"
            class="field-sm num min-w-0 flex-1 placeholder:text-faint placeholder:italic"
          />
          <button
            type="button"
            class="btn-sm shrink-0"
            :disabled="addable.length === 0"
            title="Add all matching engines"
            @click="addShown"
          >
            Add all ({{ addable.length }})
          </button>
        </div>

        <!-- shared filter bar -->
        <div class="border-b border-row bg-panel px-2 py-1.5">
          <EngineFilterBar
            v-model="filter"
            :engines="engines"
            :inspections="engineStore.inspections"
            show-elo-range
            show-rating-filter
          />
        </div>

        <div
          v-if="shown.length < engines.length"
          class="num border-b border-row bg-selected px-2 py-0.5 text-label text-dim"
        >
          Showing {{ shown.length }} of {{ engines.length }}
        </div>

        <!-- clickable column headers -->
        <div
          class="grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-1.5 border-b border-line px-2 py-1 select-none"
        >
          <span />
          <button
            type="button"
            :class="[sortBtn, leftSort.key === 'name' ? 'text-text' : '']"
            @click="toggleLeftSort('name')"
          >
            engine
            <span
              class="text-label"
              :class="leftSort.key === 'name' ? 'text-accent' : 'text-faint'"
            >
              {{ leftSort.key === 'name' ? (leftSort.dir === 'asc' ? '▲' : '▼') : '⇅' }}
            </span>
          </button>
          <button
            type="button"
            class="justify-self-end"
            :class="[sortBtn, leftSort.key === 'elo' ? 'text-text' : '']"
            @click="toggleLeftSort('elo')"
          >
            Elo
            <span class="text-label" :class="leftSort.key === 'elo' ? 'text-accent' : 'text-faint'">
              {{ leftSort.key === 'elo' ? (leftSort.dir === 'asc' ? '▲' : '▼') : '⇅' }}
            </span>
          </button>
        </div>

        <!-- engine rows -->
        <div class="max-h-56 min-h-16 overflow-auto py-0.5">
          <label
            v-for="e in shown"
            :key="e.id"
            class="num grid cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-1.5 px-2 py-0.5 text-dense hover:bg-hover"
          >
            <input
              type="checkbox"
              class="accent-accent"
              :checked="inField.has(e.id)"
              @change="tick(e.id, ($event.target as HTMLInputElement).checked)"
            />
            <span class="truncate" :title="e.id">{{ e.id }}</span>
            <span
              class="num text-right text-small whitespace-nowrap"
              :class="
                eloOf(e.id).unrated ? 'text-faint' : eloOf(e.id).dimmed ? 'text-dim opacity-75' : ''
              "
              :title="eloOf(e.id).title"
            >
              {{ eloOf(e.id).text
              }}<span
                v-if="eloOf(e.id).errorText"
                class="ml-0.5 text-label"
                :class="eloOf(e.id).errorWarn ? 'text-warn' : 'text-dim'"
                >{{ eloOf(e.id).errorText }}</span
              >
            </span>
          </label>
          <div v-if="shown.length === 0" class="px-2 py-3 text-dense text-faint">
            No matching engines.
          </div>
        </div>
      </div>

      <!-- ── selected field ───────────────────────────────────────────────── -->
      <div class="flex min-w-0 flex-col">
        <div :class="head">
          <b class="font-semibold text-text">{{ field.length }}</b> selected
          <span class="flex-1" />
          <button type="button" class="btn-sm" :disabled="field.length === 0" @click="clearField">
            Clear
          </button>
        </div>

        <!-- clickable reorder headers -->
        <div
          class="grid grid-cols-[1.75rem_minmax(0,1fr)_auto_3.5rem] items-center gap-1.5 border-b border-line px-2 py-1 select-none"
        >
          <span class="text-small text-faint">#</span>
          <button
            type="button"
            :disabled="field.length < 2"
            title="Reorder selected engines by name"
            :class="[
              sortBtn,
              rightSort?.key === 'name' ? 'text-text' : '',
              field.length < 2 ? 'cursor-not-allowed opacity-50' : '',
            ]"
            @click="reorderField('name')"
          >
            engine
            <span
              class="text-label"
              :class="rightSort?.key === 'name' ? 'text-accent' : 'text-faint'"
            >
              {{ rightSort?.key === 'name' ? (rightSort.dir === 'asc' ? '▲' : '▼') : '⇅' }}
            </span>
          </button>
          <button
            type="button"
            :disabled="field.length < 2"
            title="Reorder selected engines by Elo"
            class="justify-self-end"
            :class="[
              sortBtn,
              rightSort?.key === 'elo' ? 'text-text' : '',
              field.length < 2 ? 'cursor-not-allowed opacity-50' : '',
            ]"
            @click="reorderField('elo')"
          >
            Elo
            <span
              class="text-label"
              :class="rightSort?.key === 'elo' ? 'text-accent' : 'text-faint'"
            >
              {{ rightSort?.key === 'elo' ? (rightSort.dir === 'asc' ? '▲' : '▼') : '⇅' }}
            </span>
          </button>
          <span />
        </div>

        <!-- selected rows -->
        <div class="max-h-56 min-h-16 overflow-auto @2xl:max-h-[17.5rem]">
          <div
            v-for="(e, i) in field"
            :key="`${i}.${e}`"
            draggable="true"
            class="num grid cursor-grab grid-cols-[1.75rem_minmax(0,1fr)_auto_3.5rem] items-center gap-1.5 border-b border-row px-2 py-0.5 text-dense last:border-b-0 hover:bg-hover"
            :class="dragging === i ? 'opacity-40' : ''"
            @dragstart="dragging = i"
            @dragover.prevent
            @drop.prevent="drop(i)"
            @dragend="dragging = null"
          >
            <span class="text-faint">{{ i + 1 }}</span>
            <span class="truncate" :title="e">
              {{ e }} <span v-if="i < seeds" class="tag tone-accent ml-1">Seed</span>
            </span>
            <span
              class="num text-right text-small whitespace-nowrap"
              :class="
                eloOf(e).unrated ? 'text-faint' : eloOf(e).dimmed ? 'text-dim opacity-75' : ''
              "
              :title="eloOf(e).title"
            >
              {{ eloOf(e).text }}
            </span>
            <span class="flex justify-end whitespace-nowrap">
              <button type="button" :class="icon" title="Up" @click="move(i, i - 1)">↑</button>
              <button type="button" :class="icon" title="Down" @click="move(i, i + 1)">↓</button>
              <button type="button" :class="icon" title="Add duplicate" @click="again(i)">+</button>
              <button type="button" :class="icon" title="Remove" @click="remove(i)">✕</button>
            </span>
          </div>
          <div v-if="field.length === 0" class="px-2 py-3 text-dense text-faint">
            Select engines to add.
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
