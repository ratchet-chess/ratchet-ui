<script setup lang="ts">
/**
 * Anchor engine picker and rating input in one joined control, supporting both single-anchor mode
 * (default) and an optional rigid-shift anchor set. Clicking opens a searchable popover scaled to
 * 100+ engines.
 */
import { computed, nextTick, ref, useId, watch } from 'vue';
import type { ServedEngine } from '../../engine/manifest.ts';
import type { Rules } from '../../chess/game.ts';
import { DEFAULT_ANCHOR, type Anchor, type RatingList } from '../../ratings/list.ts';
import { count } from '../../ui/format.ts';
import { scrollChildIntoView } from '../../ui/scroll.ts';
import {
  anchorOptions,
  anchorSetSummary,
  autoAnchorSet,
  pickAnchor,
  suggestedAnchorRating,
} from './anchor.ts';

const props = defineProps<{
  list: RatingList;
  engines: readonly ServedEngine[];
  anchorName: string | null;
  anchorRating: number | null;
  anchorSet: readonly Anchor[];
  present: boolean;
  /** the rules whose pool the anchor fixes: they set the default rating */
  rules: Rules;
}>();
const def = computed(() => DEFAULT_ANCHOR[props.rules]);

const emit = defineEmits<{
  'update:anchorName': [name: string | null];
  'update:anchorRating': [rating: number | null];
  'update:anchorSet': [set: Anchor[]];
}>();

const listId = useId();
const open = ref(false);
const mode = ref<'single' | 'set'>(props.anchorSet.length > 0 ? 'set' : 'single');
const query = ref('');
const active = ref(0);
const searchInput = ref<HTMLInputElement | null>(null);
const ratingInput = ref<HTMLInputElement | null>(null);
const listbox = ref<HTMLElement | null>(null);

const isSet = computed(() => props.anchorSet.length > 0);
const setSummary = computed(() => anchorSetSummary(props.anchorSet, props.list));
const setNames = computed(() => new Set(props.anchorSet.map((a) => a.name)));
const rowByName = computed(() => new Map(props.list.rows.map((r) => [r.name, r])));

const isNone = computed(() => !isSet.value && props.anchorName === null);
const isAbsent = computed(() =>
  isSet.value ? setSummary.value.active.length === 0 : !isNone.value && !props.present,
);
const displayLabel = computed(() => {
  if (isSet.value) {
    const n = props.anchorSet.length;
    return `${count(n)} ${n === 1 ? 'anchor' : 'anchors'}`;
  }
  return isNone.value ? 'None (average 0)' : (props.anchorName ?? '');
});
const showReset = computed(
  () =>
    props.anchorSet.length > 0 ||
    props.anchorName !== def.value.name ||
    props.anchorRating !== def.value.rating,
);

const options = computed(() =>
  anchorOptions(props.list.rows, query.value, isSet.value ? null : props.anchorName),
);
const setCandidates = computed(() => options.value.hits.filter((o) => o.name !== null));

function scrollActive(): void {
  void nextTick(() => {
    const box = listbox.value;
    const el = box?.querySelector<HTMLElement>(`[data-opt-idx="${active.value}"]`);
    if (box && el) scrollChildIntoView(box, el);
  });
}

watch(active, () => {
  if (open.value && mode.value === 'single') scrollActive();
});

function toggle(): void {
  if (open.value) {
    close();
    return;
  }
  open.value = true;
  mode.value = props.anchorSet.length > 0 ? 'set' : 'single';
  query.value = '';
  const idx = options.value.hits.findIndex((o) => o.name === props.anchorName);
  active.value = idx >= 0 ? idx : 0;
  void nextTick(() => {
    searchInput.value?.focus();
    if (mode.value === 'single') scrollActive();
  });
}

function close(): void {
  open.value = false;
  query.value = '';
}

function setMode(next: 'single' | 'set'): void {
  mode.value = next;
  query.value = '';
  active.value = 0;
  void nextTick(() => searchInput.value?.focus());
}

function chooseSingle(nextName: string | null): void {
  const picked = pickAnchor(props.list, nextName, props.rules);
  if (props.anchorSet.length > 0) emit('update:anchorSet', []);
  emit('update:anchorName', picked.name);
  emit('update:anchorRating', picked.rating);
  close();
  if (picked.needsRating) {
    void nextTick(() => {
      ratingInput.value?.focus();
      ratingInput.value?.select();
    });
  }
}

function toggleInSet(name: string): void {
  if (setNames.value.has(name)) {
    emit(
      'update:anchorSet',
      props.anchorSet.filter((a) => a.name !== name),
    );
    return;
  }
  const rating = suggestedAnchorRating(props.list, props.engines, name, props.rules);
  const next = [...props.anchorSet, { name, rating }].toSorted((a, b) =>
    b.rating !== a.rating ? b.rating - a.rating : a.name.localeCompare(b.name),
  );
  emit('update:anchorSet', next);
}

function updateSetRating(name: string, input: HTMLInputElement): void {
  const trimmed = input.value.trim();
  if (trimmed === '') {
    const prev = props.anchorSet.find((a) => a.name === name);
    if (prev) input.value = String(prev.rating);
    return;
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) {
    const prev = props.anchorSet.find((a) => a.name === name);
    if (prev) input.value = String(prev.rating);
    return;
  }
  emit(
    'update:anchorSet',
    props.anchorSet.map((a) => (a.name === name ? { ...a, rating: n } : a)),
  );
}

function removeFromSet(name: string): void {
  emit(
    'update:anchorSet',
    props.anchorSet.filter((a) => a.name !== name),
  );
}

function autoFillSet(): void {
  const picked = autoAnchorSet(props.list, props.engines, undefined, props.rules);
  if (picked.length > 0) emit('update:anchorSet', picked);
}

function clearSet(): void {
  emit('update:anchorSet', []);
}

function resetDefault(): void {
  if (props.anchorSet.length > 0) emit('update:anchorSet', []);
  emit('update:anchorName', def.value.name);
  emit('update:anchorRating', def.value.rating);
  mode.value = 'single';
  close();
}

function onSearchInput(e: Event): void {
  query.value = (e.target as HTMLInputElement).value;
  active.value = 0;
}

function onSearchKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    close();
    e.preventDefault();
    return;
  }
  if (mode.value !== 'single') return;
  const hits = options.value.hits;
  if (e.key === 'ArrowDown') {
    active.value = Math.min(Math.max(0, hits.length - 1), active.value + 1);
  } else if (e.key === 'ArrowUp') {
    active.value = Math.max(0, active.value - 1);
  } else if (e.key === 'Enter') {
    const hit = hits[active.value];
    if (hit) chooseSingle(hit.name);
  } else {
    return;
  }
  e.preventDefault();
}

function onRatingChange(e: Event): void {
  const v = (e.target as HTMLInputElement).value.trim();
  emit('update:anchorRating', v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
}

function onRatingKey(e: KeyboardEvent): void {
  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
}
</script>

<template>
  <span class="relative inline-flex items-center">
    <span
      class="inline-flex h-7 items-stretch rounded-md border bg-panel2 focus-within:border-accent"
      :class="isAbsent ? 'border-warn-line' : 'border-line hover:border-line-strong'"
    >
      <button
        type="button"
        class="inline-flex max-w-52 min-w-0 cursor-pointer items-center gap-1.5 rounded-l-md px-2 text-dense outline-none"
        :class="isNone ? 'text-dim' : 'text-text'"
        :title="displayLabel"
        :aria-expanded="open"
        :aria-controls="open ? listId : undefined"
        aria-label="Anchor engine"
        @click="toggle"
      >
        <span class="truncate">{{ displayLabel }}</span>
        <span class="flex-none text-small text-dim">▾</span>
      </button>
      <template v-if="isSet && !isAbsent">
        <span class="my-1 w-px bg-line" />
        <button
          type="button"
          class="num inline-flex cursor-pointer items-center rounded-r-md px-2 text-dense text-dim hover:text-text"
          :title="`${count(setSummary.active.length)}/${count(anchorSet.length)} active · mean reference ${count(Math.round(setSummary.mean ?? 0))}`"
          @click="toggle"
        >
          ~{{ count(Math.round(setSummary.mean ?? 0)) }}
        </button>
      </template>
      <template v-else-if="!isSet && !isNone && !isAbsent">
        <span class="my-1 w-px bg-line" />
        <input
          ref="ratingInput"
          :value="anchorRating ?? ''"
          type="number"
          placeholder="Elo"
          aria-label="Anchor rating"
          class="no-spin num w-16 rounded-r-md bg-transparent px-2 text-right text-dense text-text outline-none placeholder:text-faint placeholder:italic"
          @change="onRatingChange"
          @keydown="onRatingKey"
        />
      </template>
      <template v-else-if="isAbsent">
        <span class="my-1 w-px bg-line" />
        <span class="inline-flex items-center px-2 text-small text-warn">not in games</span>
      </template>
    </span>

    <template v-if="open">
      <span class="fixed inset-0 z-10" @click="close" />
      <span
        class="absolute top-8 right-0 z-20 flex max-w-[92vw] flex-col rounded-md border border-line bg-popover shadow-lg"
        :class="mode === 'set' ? 'w-96' : 'w-80'"
      >
        <span class="flex items-center gap-1.5 border-b border-row px-2 py-1.5">
          <span class="inline-flex rounded border border-line bg-panel2 p-0.5 text-small">
            <button
              type="button"
              class="cursor-pointer rounded-sm px-2 py-0.5"
              :class="mode === 'single' ? 'bg-panel font-medium text-text shadow-xs' : 'text-dim'"
              @click="setMode('single')"
            >
              Single
            </button>
            <button
              type="button"
              class="cursor-pointer rounded-sm px-2 py-0.5"
              :class="mode === 'set' ? 'bg-panel font-medium text-text shadow-xs' : 'text-dim'"
              @click="setMode('set')"
            >
              Set{{ anchorSet.length > 0 ? ` (${anchorSet.length})` : '' }}
            </button>
          </span>
          <span class="flex-1" />
          <template v-if="mode === 'set'">
            <button
              type="button"
              class="btn-sm"
              title="Pick up to 8 evenly spaced reference engines from these games"
              :disabled="list.rows.length < 2"
              @mousedown.prevent="autoFillSet"
            >
              Auto-fill
            </button>
            <button
              type="button"
              class="btn-sm"
              :disabled="anchorSet.length === 0"
              @mousedown.prevent="clearSet"
            >
              Clear
            </button>
          </template>
        </span>

        <!-- ── Set mode: selected anchors ────────────────────────────────── -->
        <template v-if="mode === 'set'">
          <template v-if="anchorSet.length > 0">
            <span class="max-h-40 overflow-auto bg-panel2/50 py-1">
              <span
                v-for="a in anchorSet"
                :key="a.name"
                class="grid grid-cols-[minmax(0,1fr)_auto_4.25rem_auto] items-center gap-1.5 px-2.5 py-0.5 text-dense"
              >
                <span class="truncate text-text" :title="a.name">{{ a.name }}</span>
                <span v-if="!rowByName.has(a.name)" class="tag tone-warn">Absent</span>
                <span
                  v-else-if="
                    !rowByName.get(a.name)?.anchor && (rowByName.get(a.name)?.pool ?? 0) > 0
                  "
                  class="tag tone-dim"
                  >Pool {{ (rowByName.get(a.name)?.pool ?? 0) + 1 }}</span
                >
                <span v-else />
                <input
                  :value="a.rating"
                  type="number"
                  :aria-label="`Reference Elo for ${a.name}`"
                  class="field-sm num no-spin w-full text-right"
                  @change="updateSetRating(a.name, $event.target as HTMLInputElement)"
                />
                <button
                  type="button"
                  class="cursor-pointer px-1 text-dense text-faint hover:text-text"
                  title="Remove from anchor set"
                  @mousedown.prevent="removeFromSet(a.name)"
                >
                  ✕
                </button>
              </span>
            </span>
            <span
              v-if="setSummary.mean !== null"
              class="num block border-y border-row bg-panel2/50 px-2.5 py-1 text-small text-dim"
            >
              {{ count(setSummary.active.length) }}/{{ count(anchorSet.length) }} active · mean
              {{ count(Math.round(setSummary.mean)) }}
            </span>
            <span
              v-else
              class="block border-y border-row bg-panel2/50 px-2.5 py-1 text-small text-warn"
            >
              No selected anchors in these games
            </span>
          </template>
          <span v-else class="border-b border-row px-2.5 py-2 text-small text-dim">
            Select two or more engines below, or click Auto-fill. Their mean reference Elo sets the
            scale without distorting fitted gaps.
          </span>
        </template>

        <span class="flex gap-1.5 border-b border-row p-1.5">
          <input
            ref="searchInput"
            :value="query"
            type="search"
            :placeholder="`Search ${count(list.rows.length)} engines`"
            class="field-sm min-w-0 flex-1"
            aria-label="Search anchor engines"
            :aria-controls="listId"
            :aria-activedescendant="
              mode === 'single' && options.hits[active] ? `${listId}-${active}` : undefined
            "
            @input="onSearchInput"
            @keydown="onSearchKey"
          />
        </span>

        <!-- ── Single mode listbox ───────────────────────────────────────── -->
        <span
          v-if="mode === 'single'"
          :id="listId"
          ref="listbox"
          class="max-h-72 overflow-auto py-1"
          role="listbox"
        >
          <template v-for="(opt, idx) in options.hits" :key="opt.name ?? '__none__'">
            <button
              :id="`${listId}-${idx}`"
              :data-opt-idx="idx"
              type="button"
              role="option"
              :aria-selected="!isSet && opt.name === anchorName"
              class="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1 text-left text-dense"
              :class="idx === active ? 'bg-chosen text-text' : 'hover:bg-hover'"
              @mouseenter="active = idx"
              @mousedown.prevent="chooseSingle(opt.name)"
            >
              <span class="flex min-w-0 items-center gap-1.5">
                <span
                  class="truncate"
                  :class="
                    !isSet && opt.name === anchorName ? 'font-medium text-accent' : 'text-text'
                  "
                  :title="opt.label"
                  >{{ opt.label }}</span
                >
                <span v-if="opt.isDefault" class="tag tone-dim">Default</span>
                <span
                  v-if="list.pools > 1 && opt.pool !== null && opt.pool > 0"
                  class="tag tone-dim"
                  >Pool {{ opt.pool + 1 }}</span
                >
              </span>
              <span v-if="opt.games !== null" class="num text-small text-faint"
                >{{ count(opt.games) }} games</span
              >
            </button>
            <span
              v-if="opt.name === null && options.hits[idx + 1]"
              class="my-1 block h-px bg-row"
            />
          </template>
          <span v-if="options.hits.length === 0" class="block px-2.5 py-1.5 text-dense text-faint">
            No matching engines.
          </span>
        </span>

        <!-- ── Set mode checkbox list ────────────────────────────────────── -->
        <span v-else :id="listId" class="max-h-56 overflow-auto py-1" role="listbox">
          <button
            v-for="opt in setCandidates"
            :key="opt.name ?? ''"
            type="button"
            role="option"
            :aria-selected="opt.name !== null && setNames.has(opt.name)"
            class="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1 text-left text-dense hover:bg-hover"
            @mousedown.prevent="opt.name !== null && toggleInSet(opt.name)"
          >
            <input
              type="checkbox"
              tabindex="-1"
              class="pointer-events-none accent-accent"
              :checked="opt.name !== null && setNames.has(opt.name)"
            />
            <span class="flex min-w-0 items-center gap-1.5">
              <span
                class="truncate"
                :class="
                  opt.name !== null && setNames.has(opt.name)
                    ? 'font-medium text-accent'
                    : 'text-text'
                "
                :title="opt.label"
                >{{ opt.label }}</span
              >
              <span v-if="list.pools > 1 && opt.pool !== null && opt.pool > 0" class="tag tone-dim"
                >Pool {{ opt.pool + 1 }}</span
              >
            </span>
            <span v-if="opt.games !== null" class="num text-small text-faint"
              >{{ count(opt.games) }} games</span
            >
          </button>
          <span v-if="setCandidates.length === 0" class="block px-2.5 py-1.5 text-dense text-faint">
            No matching engines.
          </span>
        </span>

        <span
          v-if="options.truncated || showReset"
          class="flex items-center justify-between gap-2 border-t border-row px-2.5 py-1 text-small text-faint"
        >
          <span v-if="options.truncated"
            >Showing {{ count(options.hits.length - (options.hits[0]?.name === null ? 1 : 0)) }} of
            {{ count(options.matchedEngines) }} — type to filter</span
          >
          <span v-else>{{ count(list.rows.length) }} engines in these games</span>
          <button v-if="showReset" type="button" class="btn-sm" @mousedown.prevent="resetDefault">
            Reset default
          </button>
        </span>
      </span>
    </template>
  </span>
</template>
