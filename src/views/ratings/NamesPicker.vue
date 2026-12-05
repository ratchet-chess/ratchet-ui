<script setup lang="ts">
/** PGN names Ratings reads as another engine's: a button with the count, opening the list of joins. */
import { computed, ref } from 'vue';
import { resolveNames } from '../../ratings/list.ts';
import type { NameJoin } from '../../stores/settings.ts';
import { count } from '../../ui/format.ts';

const props = defineProps<{
  /** the engine names the list shows, offered for both sides of a join */
  names: readonly string[];
}>();
const joins = defineModel<NameJoin[]>({ required: true });

const open = ref(false);
const from = ref('');
const to = ref('');
const listId = `names-${Math.random().toString(36).slice(2)}`;
const offered = computed(() => [...new Set(props.names)].toSorted((a, b) => a.localeCompare(b)));

/** why the typed join cannot be added; '' when it can */
const problem = computed(() => {
  const f = from.value.trim();
  const t = to.value.trim();
  if (!f || !t) return '';
  if (f === t) return 'A name cannot join itself.';
  if (joins.value.some((j) => j.from === f)) return `${f} is already joined.`;
  if (!resolveNames([...joins.value, { from: f, to: t }]).has(f))
    return `${t} is already read as ${f}.`;
  return '';
});
const canAdd = computed(() => from.value.trim() && to.value.trim() && !problem.value);

function add(): void {
  if (!canAdd.value) return;
  joins.value = [...joins.value, { from: from.value.trim(), to: to.value.trim() }];
  from.value = '';
  to.value = '';
}
function remove(f: string): void {
  joins.value = joins.value.filter((j) => j.from !== f);
}
</script>

<template>
  <span class="relative inline-block">
    <button
      class="btn h-7"
      :aria-expanded="open"
      title="PGN names read as another engine's name"
      @click="open = !open"
    >
      Names
      <span class="num text-small text-dim">{{ count(joins.length) }}</span>
      <span class="text-dim">▾</span>
    </button>
    <template v-if="open">
      <span class="fixed inset-0 z-10" @click="open = false" />
      <span
        class="absolute top-8 left-0 z-20 flex w-96 max-w-[90vw] flex-col rounded-md border border-line bg-popover shadow-lg"
      >
        <span class="max-h-60 overflow-auto py-1">
          <span
            v-for="j in joins"
            :key="j.from"
            class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-0.5 text-dense hover:bg-hover"
          >
            <span class="truncate" :title="j.from">{{ j.from }}</span>
            <span class="text-faint">→</span>
            <span class="truncate" :title="j.to">{{ j.to }}</span>
            <button
              class="btn-sm px-1"
              :title="`Read ${j.from} as its own engine again`"
              @click="remove(j.from)"
            >
              ✕
            </button>
          </span>
          <span v-if="joins.length === 0" class="block px-2.5 py-1 text-dense text-faint">
            No names joined.
          </span>
        </span>
        <span class="flex flex-col gap-1.5 border-t border-row p-1.5">
          <span class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5">
            <input
              v-model="from"
              :list="listId"
              placeholder="PGN name"
              class="field-sm min-w-0"
              aria-label="PGN name"
            />
            <span class="text-faint">→</span>
            <input
              v-model="to"
              :list="listId"
              placeholder="engine it is"
              class="field-sm min-w-0"
              aria-label="engine it is"
              @keydown.enter="add"
            />
          </span>
          <datalist :id="listId">
            <option v-for="n in offered" :key="n" :value="n" />
          </datalist>
          <span class="flex items-center gap-2">
            <span class="flex-1 text-small" :class="problem ? 'text-bad' : 'text-faint'">{{
              problem || 'Games under the PGN name count as the engine’s.'
            }}</span>
            <button class="btn-sm" :disabled="!canAdd" @click="add">Add</button>
          </span>
        </span>
      </span>
    </template>
  </span>
</template>
