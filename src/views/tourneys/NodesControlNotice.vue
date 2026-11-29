<script setup lang="ts">
/**
 * Non-blocking `go nodes` capability warning and inline inspection trigger for tournament and
 * league setup when a fixed-node time control is chosen.
 */
import { Search, Square } from '@lucide/vue';
import { computed } from 'vue';
import { resolveControl } from '../../chess/clock.ts';
import { hasFullInspection } from '../../engine/cache.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import { useEngines } from '../../stores/engines.ts';

const props = defineProps<{
  control: string;
  entrants: readonly string[];
}>();

const engines = useEngines();

const isNodesControl = computed(() => resolveControl(props.control)?.kind === 'nodes');

const uniqueIds = computed(() => [...new Set(props.entrants.filter(Boolean))]);
const byId = computed(() => new Map(engines.list.map((e) => [e.id, e])));

const failed = computed(() =>
  uniqueIds.value.filter((id) => {
    const insp = engines.inspections.get(id);
    return insp?.state === 'failed' || insp?.nodesProbe?.status === 'fail';
  }),
);

const uninspected = computed<ServedEngine[]>(() => {
  const out: ServedEngine[] = [];
  for (const id of uniqueIds.value) {
    const insp = engines.inspections.get(id);
    if (insp?.state === 'failed' || hasFullInspection(insp)) continue;
    const e = byId.value.get(id);
    if (e) out.push(e);
  }
  return out;
});

const failedSummary = computed(() => {
  const shown = failed.value.slice(0, 4).join(', ');
  const extra = failed.value.length - 4;
  return extra > 0 ? `${shown} (+${extra} more)` : shown;
});

function inspectSelected(): void {
  void engines.inspectMany(uninspected.value);
}
</script>

<template>
  <div
    v-if="
      isNodesControl &&
      (failed.length > 0 || uninspected.length > 0 || engines.batchInspect.running)
    "
    class="mt-2 flex flex-col gap-1.5 text-small"
  >
    <div
      v-if="failed.length > 0"
      class="rounded border border-warn-line bg-warn-bg px-2.5 py-1.5 text-warn"
    >
      <strong class="num font-medium">{{ failed.length }} selected</strong> failed the
      <span class="mono">go nodes</span> check and may ignore node limits or hang:
      <span class="num text-text">{{ failedSummary }}</span>. You can still start.
    </div>

    <div
      v-if="engines.batchInspect.running"
      class="flex flex-wrap items-center gap-2 rounded border border-line bg-panel2 px-2.5 py-1.5 text-dim"
    >
      <span class="num">
        Inspecting {{ engines.batchInspect.done }}/{{ engines.batchInspect.total }}…
      </span>
      <button type="button" class="btn-sm ml-auto" @click="engines.stopBatchInspect()">
        <Square :size="11" /> Stop
      </button>
    </div>

    <div
      v-else-if="uninspected.length > 0"
      class="flex flex-wrap items-center gap-2 rounded border border-line bg-panel2 px-2.5 py-1.5 text-dim"
    >
      <span class="num">
        {{ uninspected.length }} selected
        {{ uninspected.length === 1 ? 'engine has' : 'engines have' }} not been checked for
        <span class="mono">go nodes</span>.
      </span>
      <button type="button" class="btn-sm num ml-auto" @click="inspectSelected">
        <Search :size="12" /> Inspect selected ({{ uninspected.length }})
      </button>
    </div>
  </div>
</template>
