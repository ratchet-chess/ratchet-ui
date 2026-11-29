<script setup lang="ts">
/**
 * Shared filter and optional sort bar for engine lists (Engines rail and Tourneys EnginePicker):
 * Family popover, optional Elo range inputs, Filters popover (Library, Kind, Evaluation, Year,
 * Capabilities, Rating), Reset, and optional Sort selector.
 */
import { computed, ref, useId } from 'vue';
import type { EngineInspection } from '../engine/cache.ts';
import {
  CAPABILITY_FILTERS,
  EVAL_FILTERS,
  KIND_FILTERS,
  LIBRARY_OPTIONS,
  RATED_OPTIONS,
  activeFilterPopoverCount,
  capabilityCountsOf,
  evalCountsOf,
  familiesOf,
  hasActiveStructuredFilters,
  kindCountsOf,
  libraryCountsOf,
  yearBoundsOf,
  type CapabilityFilter,
  type EngineFilter,
  type EngineKindFilter,
  type EngineSort,
  type EngineSortKey,
  type EvalFilter,
  type LibraryFilter,
  type RatedFilter,
} from '../engine/filter.ts';
import type { ServedEngine } from '../engine/manifest.ts';

const props = withDefaults(
  defineProps<{
    engines: readonly ServedEngine[];
    inspections: ReadonlyMap<string, EngineInspection>;
    /** when provided, displays the Library (Downloaded / Not downloaded) section in Filters */
    downloadedIds?: ReadonlySet<string>;
    /** show inline Elo min-max inputs in the bar (Tourneys picker) */
    showEloRange?: boolean;
    /** show Rating (Any / Rated only / Unrated only) section in Filters */
    showRatingFilter?: boolean;
    /** when provided along with v-model:sort, renders a right-aligned sort selector */
    sortOptions?: readonly { key: EngineSortKey; label: string }[];
  }>(),
  {
    downloadedIds: undefined,
    showEloRange: false,
    showRatingFilter: true,
    sortOptions: undefined,
  },
);

const filter = defineModel<EngineFilter>({ required: true });
const sort = defineModel<EngineSort | undefined>('sort');

const familyQuery = ref('');
const openPopover = ref<'family' | 'filters' | null>(null);
const libraryRadioName = useId();
const ratingRadioName = useId();

const families = computed(() => familiesOf(props.engines));
const familySet = computed(() => new Set(families.value.map(([f]) => f)));
const selectedFamilyCount = computed(() => {
  let n = 0;
  for (const f of filter.value.families) {
    if (familySet.value.has(f)) n++;
  }
  return n;
});
const kindCounts = computed(() => kindCountsOf(props.engines));
const evalCounts = computed(() => evalCountsOf(props.engines));
const yearBounds = computed(() => yearBoundsOf(props.engines));
const capabilityCounts = computed(() => capabilityCountsOf(props.engines, props.inspections));
const libraryCounts = computed(() =>
  props.downloadedIds ? libraryCountsOf(props.engines, props.downloadedIds) : null,
);

const visibleKinds = computed(() =>
  KIND_FILTERS.filter((k) => kindCounts.value[k.key] > 0 || filter.value.kinds.has(k.key)),
);
const visibleEvals = computed(() =>
  EVAL_FILTERS.filter((ev) => evalCounts.value[ev.key] > 0 || filter.value.evals?.has(ev.key)),
);
const hasYearBound = computed(
  () => (filter.value.yearMin ?? '').trim() !== '' || (filter.value.yearMax ?? '').trim() !== '',
);
const showYear = computed(() => yearBounds.value !== null || hasYearBound.value);
const visibleCapabilities = computed(() =>
  CAPABILITY_FILTERS.filter(
    (c) => capabilityCounts.value[c.key] > 0 || filter.value.capabilities?.has(c.key),
  ),
);

const shownFamilies = computed(() => {
  const q = familyQuery.value.trim().toLowerCase();
  return q ? families.value.filter(([f]) => f.toLowerCase().includes(q)) : families.value;
});

const moreCount = computed(() => activeFilterPopoverCount(filter.value));
const hasActiveFilters = computed(() => hasActiveStructuredFilters(filter.value));

function patch(partial: Partial<EngineFilter>): void {
  filter.value = { ...filter.value, ...partial };
}

function toggleFamily(fam: string, on: boolean): void {
  const all = families.value.map(([f]) => f);
  if (filter.value.familiesAll) {
    patch({ familiesAll: false, families: new Set(all.filter((f) => f !== fam)) });
    return;
  }
  const next = new Set(filter.value.families);
  if (on) next.add(fam);
  else next.delete(fam);
  if (all.length > 0 && all.every((f) => next.has(f))) {
    patch({ familiesAll: true, families: new Set() });
  } else {
    patch({ families: next });
  }
}

function setAllFamilies(on: boolean): void {
  patch({ familiesAll: on, families: new Set() });
}

function toggleKind(k: EngineKindFilter, on: boolean): void {
  const next = new Set(filter.value.kinds);
  if (on) next.add(k);
  else next.delete(k);
  patch({ kinds: next });
}

function toggleEval(ev: EvalFilter, on: boolean): void {
  const next = new Set(filter.value.evals ?? []);
  if (on) next.add(ev);
  else next.delete(ev);
  patch({ evals: next });
}

function toggleCapability(c: CapabilityFilter, on: boolean): void {
  const next = new Set(filter.value.capabilities ?? []);
  if (on) next.add(c);
  else next.delete(c);
  patch({ capabilities: next });
}

function setLibrary(value: LibraryFilter): void {
  patch({ library: value });
}

function setRated(value: RatedFilter): void {
  patch({ rated: value });
}

function resetFilters(): void {
  familyQuery.value = '';
  openPopover.value = null;
  patch({
    familiesAll: true,
    families: new Set(),
    kinds: new Set(),
    evals: new Set(),
    yearMin: '',
    yearMax: '',
    capabilities: new Set(),
    library: 'any',
    rated: 'any',
    eloMin: '',
    eloMax: '',
  });
}

function onSortKeyChange(key: EngineSortKey): void {
  const defaultDir = key === 'name' ? 'asc' : 'desc';
  sort.value = { key, dir: defaultDir };
}

function toggleSortDir(): void {
  if (!sort.value) return;
  sort.value = { key: sort.value.key, dir: sort.value.dir === 'asc' ? 'desc' : 'asc' };
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-1.5 text-small text-dim"
    @keydown.escape="openPopover = null"
  >
    <!-- Family dropdown -->
    <span v-if="families.length > 1" class="relative inline-block">
      <button
        type="button"
        class="btn-sm"
        :class="!filter.familiesAll ? 'border-accent-line bg-selected text-accent' : ''"
        :aria-expanded="openPopover === 'family'"
        @click="openPopover = openPopover === 'family' ? null : 'family'"
      >
        Family
        <span v-if="!filter.familiesAll" class="num text-label">
          {{ selectedFamilyCount }}/{{ families.length }}
        </span>
        <span class="text-dim">▾</span>
      </button>
      <template v-if="openPopover === 'family'">
        <span class="fixed inset-0 z-10" @click="openPopover = null" />
        <span
          class="absolute top-7 left-0 z-20 flex w-64 max-w-[85vw] flex-col rounded-md border border-line bg-popover shadow-lg"
        >
          <span class="flex gap-1 border-b border-row p-1.5">
            <input
              v-model="familyQuery"
              type="search"
              placeholder="Search families"
              class="field-sm min-w-0 flex-1"
            />
            <button type="button" class="btn-sm" @click="setAllFamilies(true)">All</button>
            <button type="button" class="btn-sm" @click="setAllFamilies(false)">None</button>
          </span>
          <span class="max-h-60 overflow-auto py-1">
            <label
              v-for="[fam, n] in shownFamilies"
              :key="fam"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="checkbox"
                class="accent-accent"
                :checked="filter.familiesAll || filter.families.has(fam)"
                @change="toggleFamily(fam, ($event.target as HTMLInputElement).checked)"
              />
              <span class="truncate" :title="fam">{{ fam }}</span>
              <span class="num text-small text-faint">{{ n }}</span>
            </label>
            <span
              v-if="shownFamilies.length === 0"
              class="block px-2.5 py-1.5 text-dense text-faint"
            >
              No matching families.
            </span>
          </span>
        </span>
      </template>
    </span>

    <!-- Optional inline Elo range -->
    <span v-if="showEloRange" class="num inline-flex items-center gap-1">
      <span>Elo</span>
      <input
        :value="filter.eloMin"
        type="number"
        placeholder="min"
        aria-label="minimum Elo"
        class="field-sm no-spin num w-14 text-right placeholder:text-faint"
        @input="patch({ eloMin: ($event.target as HTMLInputElement).value })"
      />
      <span>–</span>
      <input
        :value="filter.eloMax"
        type="number"
        placeholder="max"
        aria-label="maximum Elo"
        class="field-sm no-spin num w-14 text-right placeholder:text-faint"
        @input="patch({ eloMax: ($event.target as HTMLInputElement).value })"
      />
    </span>

    <span v-if="showEloRange" class="flex-1" />

    <!-- Filters popover -->
    <span class="relative inline-block">
      <button
        type="button"
        class="btn-sm"
        :class="moreCount > 0 ? 'border-accent-line bg-selected text-accent' : ''"
        :aria-expanded="openPopover === 'filters'"
        @click="openPopover = openPopover === 'filters' ? null : 'filters'"
      >
        Filters
        <span v-if="moreCount > 0" class="num text-label">{{ moreCount }}</span>
        <span class="text-dim">▾</span>
      </button>
      <template v-if="openPopover === 'filters'">
        <span class="fixed inset-0 z-10" @click="openPopover = null" />
        <span
          class="absolute top-7 z-20 flex max-h-[75vh] w-60 max-w-[85vw] flex-col overflow-y-auto rounded-md border border-line bg-popover py-1 shadow-lg"
          :class="showEloRange ? 'right-0' : 'left-0'"
        >
          <span
            v-if="libraryCounts"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-0.5">Library</span>
            <label
              v-for="opt in LIBRARY_OPTIONS"
              :key="opt.value"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="radio"
                :name="libraryRadioName"
                :value="opt.value"
                class="accent-accent"
                :checked="(filter.library ?? 'any') === opt.value"
                @change="setLibrary(opt.value)"
              />
              <span class="truncate">{{ opt.label }}</span>
              <span class="num text-small text-faint">{{ libraryCounts[opt.value] }}</span>
            </label>
          </span>

          <span
            v-if="visibleKinds.length > 0"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-0.5">Kind</span>
            <label
              v-for="k in visibleKinds"
              :key="k.key"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="checkbox"
                class="accent-accent"
                :checked="filter.kinds.has(k.key)"
                @change="toggleKind(k.key, ($event.target as HTMLInputElement).checked)"
              />
              <span class="truncate">{{ k.label }}</span>
              <span class="num text-small text-faint">{{ kindCounts[k.key] }}</span>
            </label>
          </span>

          <span
            v-if="visibleEvals.length > 0"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-0.5">Evaluation</span>
            <label
              v-for="ev in visibleEvals"
              :key="ev.key"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="checkbox"
                class="accent-accent"
                :checked="filter.evals?.has(ev.key) ?? false"
                @change="toggleEval(ev.key, ($event.target as HTMLInputElement).checked)"
              />
              <span class="truncate">{{ ev.label }}</span>
              <span class="num text-small text-faint">{{ evalCounts[ev.key] }}</span>
            </label>
          </span>

          <span
            v-if="showYear"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-1">Year</span>
            <span class="num flex items-center gap-1.5 px-2.5 pb-0.5 text-small text-dim">
              <input
                :value="filter.yearMin ?? ''"
                type="number"
                :placeholder="yearBounds ? String(yearBounds.min) : 'min'"
                aria-label="minimum year"
                class="field-sm no-spin num min-w-0 flex-1 text-right placeholder:text-faint"
                @input="patch({ yearMin: ($event.target as HTMLInputElement).value })"
              />
              <span>–</span>
              <input
                :value="filter.yearMax ?? ''"
                type="number"
                :placeholder="yearBounds ? String(yearBounds.max) : 'max'"
                aria-label="maximum year"
                class="field-sm no-spin num min-w-0 flex-1 text-right placeholder:text-faint"
                @input="patch({ yearMax: ($event.target as HTMLInputElement).value })"
              />
            </span>
          </span>

          <span
            v-if="visibleCapabilities.length > 0"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-0.5">Capabilities</span>
            <label
              v-for="c in visibleCapabilities"
              :key="c.key"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="checkbox"
                class="accent-accent"
                :checked="filter.capabilities?.has(c.key) ?? false"
                @change="toggleCapability(c.key, ($event.target as HTMLInputElement).checked)"
              />
              <span class="truncate">{{ c.label }}</span>
              <span class="num text-small text-faint">{{ capabilityCounts[c.key] }}</span>
            </label>
          </span>

          <span
            v-if="showRatingFilter"
            class="border-t border-row py-1 first:border-t-0 first:pt-0.5 last:pb-0.5"
          >
            <span class="subhead block px-2.5 pt-0.5 pb-0.5">Rating</span>
            <label
              v-for="opt in RATED_OPTIONS"
              :key="opt.value"
              class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-2 px-2.5 py-0.5 text-dense text-text hover:bg-hover"
            >
              <input
                type="radio"
                :name="ratingRadioName"
                :value="opt.value"
                class="accent-accent"
                :checked="filter.rated === opt.value"
                @change="setRated(opt.value)"
              />
              <span>{{ opt.label }}</span>
            </label>
          </span>
        </span>
      </template>
    </span>

    <button
      v-if="hasActiveFilters"
      type="button"
      class="text-small text-accent hover:underline"
      @click="resetFilters"
    >
      Reset
    </button>

    <!-- Optional right-aligned sort selector -->
    <span
      v-if="sort && sortOptions && sortOptions.length > 0"
      class="ml-auto inline-flex items-center gap-1"
    >
      <select
        :value="sort.key"
        aria-label="Sort engines by"
        class="field-sm h-6 px-1.5 text-small"
        @change="onSortKeyChange(($event.target as HTMLSelectElement).value as EngineSortKey)"
      >
        <option v-for="opt in sortOptions" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
      </select>
      <button
        type="button"
        class="btn-sm num px-1.5"
        :title="
          sort.dir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'
        "
        :aria-label="sort.dir === 'asc' ? 'Sort ascending' : 'Sort descending'"
        @click="toggleSortDir"
      >
        {{ sort.dir === 'asc' ? '▲' : '▼' }}
      </button>
    </span>
  </div>
</template>
