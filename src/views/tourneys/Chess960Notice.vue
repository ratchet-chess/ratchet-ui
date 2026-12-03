<script setup lang="ts">
/**
 * The block on a Chess960 run in tournament and league setup: the engines whose Chess960 probe
 * has not passed, with an inline inspection of those not checked yet.
 */
import { Search, Square } from '@lucide/vue';
import { computed } from 'vue';
import type { Lacks960 } from '../../engine/cache.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import { useEngines } from '../../stores/engines.ts';
import { someOf } from './show.ts';

const props = defineProps<{
  lacks: readonly { id: string; why: Lacks960 }[];
  /** the button the block holds back, as `Start` */
  action: string;
}>();

const engines = useEngines();

const failed = computed(() => props.lacks.filter((x) => x.why === 'fail').map((x) => x.id));
const unchecked = computed<ServedEngine[]>(() => {
  const ids = new Set(props.lacks.filter((x) => x.why === 'unchecked').map((x) => x.id));
  return engines.list.filter((e) => ids.has(e.id));
});
const checking = computed(
  () => engines.batchInspect.running || props.lacks.some((x) => x.why === 'checking'),
);

function inspectSelected(): void {
  void engines.inspectMany(unchecked.value);
}
</script>

<template>
  <div v-if="lacks.length > 0" class="mt-2 flex flex-col gap-1.5 text-small">
    <div
      v-if="failed.length > 0"
      class="rounded border border-warn-line bg-warn-bg px-2.5 py-1.5 text-warn"
    >
      <span class="num text-text">{{ someOf(failed) }}</span>
      {{ failed.length === 1 ? 'has' : 'have' }} no verified Chess960 support. {{ action }} is
      blocked; pick another engine.
    </div>

    <div
      v-if="checking"
      class="flex flex-wrap items-center gap-2 rounded border border-line bg-panel2 px-2.5 py-1.5 text-dim"
    >
      <span class="num">
        <template v-if="engines.batchInspect.running">
          Inspecting {{ engines.batchInspect.done }}/{{ engines.batchInspect.total }}…
        </template>
        <template v-else>Inspecting…</template>
      </span>
      <button
        v-if="engines.batchInspect.running"
        type="button"
        class="btn-sm ml-auto"
        @click="engines.stopBatchInspect()"
      >
        <Square :size="11" /> Stop
      </button>
    </div>

    <div
      v-else-if="unchecked.length > 0"
      class="flex flex-wrap items-center gap-2 rounded border border-warn-line bg-warn-bg px-2.5 py-1.5 text-warn"
    >
      <span class="num">
        <span class="text-text">{{ unchecked.length }} selected</span>
        {{ unchecked.length === 1 ? 'engine has' : 'engines have' }} not been checked for Chess960.
        {{ action }} is blocked.
      </span>
      <button type="button" class="btn-sm num ml-auto" @click="inspectSelected">
        <Search :size="12" /> Inspect selected ({{ unchecked.length }})
      </button>
    </div>
  </div>
</template>
