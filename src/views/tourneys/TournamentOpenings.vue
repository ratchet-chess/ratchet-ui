<script setup lang="ts">
/** Openings: a tournament's results by opening, the most played first. */
import { computed, ref, watch } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import type { Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import { clampPage, pageCount, slicePage } from '../../ui/page.ts';
import { bookOf, byOpening } from './openings.ts';

const props = defineProps<{ item: Item }>();
const open = defineModel<boolean>('open', { required: true });

const PAGE = 10;

const rows = computed(() => byOpening(props.item.state.pairs, props.item.state.games));
/** the book as a whole, so a folded panel still answers whether the openings decided games */
const note = computed(() => {
  const n = rows.value.length;
  const b = bookOf(rows.value);
  return [
    `${count(n)} ${n === 1 ? 'opening' : 'openings'}`,
    `${count(b.games)} games`,
    `White ${Math.round(b.whiteScore * 100)}%`,
    `draws ${Math.round((b.draws / b.games) * 100)}%`,
    ...(b.pairs > 0 ? [`one-sided ${count(b.oneSided)} of ${count(b.pairs)} pairs`] : []),
  ].join(' · ');
});

const page = ref(0);
const pages = computed(() => pageCount(rows.value.length, PAGE));
watch(pages, (p) => (page.value = clampPage(page.value, p)));
const shown = computed(() => slicePage(rows.value, page.value, PAGE));

/** the tag's words: a count only where the opening has more than one pair */
const oneSidedLabel = (n: number, pairs: number) =>
  pairs > 1 ? `One-sided ${count(n)}` : 'One-sided';
const oneSidedTitle = (n: number, pairs: number) =>
  `In ${count(n)} of its ${count(pairs)} ${pairs === 1 ? 'pair' : 'pairs'}, one engine won both games.`;
</script>

<template>
  <Panel v-if="rows.length > 0" v-model:open="open" title="Openings" :note="note">
    <template #actions>
      <HelpTip side="left">
        Each opening's finished games, White's score over them, and its draws. One-sided marks an
        opening where one engine won both games of a pair, so the opening, not the engines, may have
        decided it. The header gives the same over the whole book.
      </HelpTip>
    </template>
    <div class="overflow-x-auto">
      <table class="w-full border-collapse text-dense">
        <thead>
          <tr class="text-left text-small text-dim">
            <th class="th w-full">opening</th>
            <th class="th text-right">games</th>
            <th class="th text-right">White's score</th>
            <th class="th text-right">draws</th>
            <th class="th"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in shown" :key="r.opening" class="border-b border-row last:border-0">
            <td
              class="max-w-0 truncate px-2 py-1"
              :class="r.opening.includes('/') ? 'mono' : 'num'"
              :title="r.opening || 'Standard'"
            >
              {{ r.opening || 'Standard' }}
            </td>
            <td class="num px-2 py-1 text-right">{{ count(r.games) }}</td>
            <td class="num px-2 py-1 text-right">{{ Math.round(r.whiteScore * 100) }}%</td>
            <td class="num px-2 py-1 text-right">{{ count(r.draws) }}</td>
            <td class="px-2 py-1 whitespace-nowrap">
              <span
                v-if="r.oneSided > 0"
                class="tag tone-warn"
                :title="oneSidedTitle(r.oneSided, r.pairs)"
                >{{ oneSidedLabel(r.oneSided, r.pairs) }}</span
              >
            </td>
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
