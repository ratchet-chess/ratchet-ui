<script setup lang="ts">
/** Which engines Ratings leaves out of the fit: a button with the count, opening a searchable list. */
import { computed, ref } from 'vue';
import { count } from '../../ui/format.ts';

const props = defineProps<{
  /** the engines the list could show: its rows, and those left out */
  names: readonly string[];
  /** the engines that hold the scale; they always count */
  anchors: ReadonlySet<string>;
}>();
const leftOut = defineModel<string[]>({ required: true });

const SHOWN = 80;
const open = ref(false);
const query = ref('');
const out = computed(() => new Set(leftOut.value));
/** the left-out engines first, then the rest that match the search, a few at a time */
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  const match = (n: string) => !q || n.toLowerCase().includes(q);
  const rest = [...new Set(props.names)]
    .filter((n) => !out.value.has(n) && match(n))
    .toSorted((a, b) => a.localeCompare(b));
  return [...leftOut.value.filter(match), ...rest.slice(0, SHOWN)];
});
const more = computed(() => {
  const q = query.value.trim().toLowerCase();
  const n = [...new Set(props.names)].filter(
    (x) => !out.value.has(x) && (!q || x.toLowerCase().includes(q)),
  ).length;
  return Math.max(0, n - SHOWN);
});

function set(name: string, on: boolean): void {
  leftOut.value = on
    ? [...leftOut.value.filter((n) => n !== name), name]
    : leftOut.value.filter((n) => n !== name);
}
</script>

<template>
  <span class="relative inline-block">
    <button
      class="btn h-7"
      :aria-expanded="open"
      title="Engines whose games the fit leaves out"
      @click="open = !open"
    >
      Left out
      <span class="num text-small text-dim">{{ count(leftOut.length) }}</span>
      <span class="text-dim">▾</span>
    </button>
    <template v-if="open">
      <span class="fixed inset-0 z-10" @click="open = false" />
      <span
        class="absolute top-8 left-0 z-20 flex w-80 max-w-[90vw] flex-col rounded-md border border-line bg-popover shadow-lg"
      >
        <span class="flex gap-1.5 border-b border-row p-1.5">
          <input
            v-model="query"
            type="search"
            placeholder="Search engines"
            class="field-sm min-w-0 flex-1"
          />
          <button class="btn-sm" :disabled="leftOut.length === 0" @click="leftOut = []">
            Clear
          </button>
        </span>
        <span class="max-h-72 overflow-auto py-1">
          <label
            v-for="n in shown"
            :key="n"
            class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-2 px-2.5 py-0.5 text-dense hover:bg-hover"
            :class="anchors.has(n) && 'cursor-not-allowed text-faint'"
            :title="anchors.has(n) ? 'The anchor always counts' : n"
          >
            <input
              type="checkbox"
              class="accent-accent"
              :checked="out.has(n)"
              :disabled="anchors.has(n)"
              @change="set(n, ($event.target as HTMLInputElement).checked)"
            />
            <span class="truncate">{{ n }}</span>
          </label>
          <span v-if="shown.length === 0" class="block px-2.5 py-1 text-dense text-faint">
            none match
          </span>
          <span v-if="more > 0" class="block px-2.5 py-1 text-small text-faint">
            {{ count(more) }} more; search to find one
          </span>
        </span>
      </span>
    </template>
  </span>
</template>
