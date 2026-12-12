<script setup lang="ts">
/** Search: each engine's mean depth, seldepth, speed and time a move over a tournament's games. */
import { computed, ref, watch } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import type { Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import { clampPage, pageCount, pageOffset, slicePage } from '../../ui/page.ts';
import { anySearch, searchOf, type EntrantSearch } from './search.ts';
import { label, tableOrder } from './show.ts';

const props = defineProps<{
  item: Item;
  /** rows a page, as the main table shows them; 0 for all */
  size: number;
}>();
const open = defineModel<boolean>('open', { required: true });

/** the engines in the main table's order, then any it does not list */
const rows = computed<EntrantSearch[]>(() => {
  const all = searchOf(props.item.state.games, props.item.config.entrants.length);
  const order = tableOrder(props.item);
  const listed = new Set(order);
  return [...order.flatMap((e) => all[e] ?? []), ...all.filter((r) => !listed.has(r.entrant))];
});
const shows = computed(() => anySearch(rows.value));

const page = ref(0);
const pages = computed(() => pageCount(rows.value.length, props.size));
watch(pages, (p) => (page.value = clampPage(page.value, p)));
const shown = computed(() => slicePage(rows.value, page.value, props.size));
const offset = computed(() => pageOffset(rows.value.length, page.value, props.size));

const one = (x: number | null) => (x === null ? '–' : x.toFixed(1));
const knps = (x: number | null) => (x === null ? '–' : count(Math.round(x / 1000)));
const seconds = (ms: number | null) => (ms === null ? '–' : (ms / 1000).toFixed(2));
</script>

<template>
  <Panel v-if="shows" v-model:open="open" title="Search" note="a move, mean over games">
    <template #actions>
      <HelpTip side="left">
        Each engine's last reported depth and seldepth for the move it played, its nodes per second
        over timed moves, and the wall time it took a move; a mean over the games that report each.
        Games played before this was recorded, and nodes per second under nodes or depth a move,
        show –.
      </HelpTip>
    </template>
    <div class="overflow-x-auto">
      <table class="w-full border-collapse text-dense">
        <thead>
          <tr class="text-left text-small text-dim">
            <th class="th">#</th>
            <th class="th">engine</th>
            <th class="th text-right">depth</th>
            <th class="th text-right">seldepth</th>
            <th class="th text-right">kn/s</th>
            <th class="th text-right">s a move</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, n) in shown" :key="r.entrant" class="border-b border-row last:border-0">
            <td class="num px-2 py-1 text-faint">{{ offset + n + 1 }}</td>
            <td class="max-w-52 truncate px-2 py-1" :title="label(item, r.entrant)">
              {{ label(item, r.entrant) }}
            </td>
            <td class="num px-2 py-1 text-right">{{ one(r.depth) }}</td>
            <td class="num px-2 py-1 text-right">{{ one(r.seldepth) }}</td>
            <td class="num px-2 py-1 text-right">{{ knps(r.nps) }}</td>
            <td class="num px-2 py-1 text-right">{{ seconds(r.moveMs) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <Pager
      v-if="pages > 1"
      v-model="page"
      :pages="pages"
      class="border-t border-line px-3 py-1.5"
    />
  </Panel>
</template>
