<script setup lang="ts">
/**
 * Live games view shared by the wide split-pane (B1) and the narrow Live tab (B2): switches
 * between the mosaic of active boards and a focused single-game view.
 */
import type { Color } from 'chessops/types';
import { computed } from 'vue';
import Segmented from '../../components/Segmented.vue';
import type { LiveSnapshot } from '../../match/runner.ts';
import type { Item } from '../../stores/tournaments.ts';
import LiveBoardCard from './LiveBoardCard.vue';
import LiveFocusBoard from './LiveFocusBoard.vue';
import LiveFocusPanel from './LiveFocusPanel.vue';
import { label } from './show.ts';

const LIVE_MODE_OPTIONS = [
  { value: 'mosaic', label: 'Mosaic' },
  { value: 'one', label: 'One game' },
] as const;

const props = defineProps<{
  item: Item;
  /** `wide` uses LiveFocusBoard (paired with LiveFocusPanel in the overview); `narrow` uses full LiveFocusPanel. */
  layout: 'wide' | 'narrow';
  active: readonly LiveSnapshot[];
  focused: LiveSnapshot | null;
  selectedKey: string | null;
  gameNo: (g: { pair: number; game: number }) => number;
}>();

const mode = defineModel<'mosaic' | 'one'>('mode', { required: true });
const showDetails = defineModel<boolean>('showDetails', { required: true });
const viewingPly = defineModel<number | null>('viewingPly', { required: true });
const orientation = defineModel<Color>('orientation', { required: true });
const showPvArrows = defineModel<boolean>('showPvArrows', { required: true });
const pinned = defineModel<boolean>('pinned', { required: true });

const emit = defineEmits<{
  select: [key: string];
  selectCard: [key: string];
  nextLive: [];
}>();

const hasOtherLive = computed(() => props.active.some((g) => g.key !== props.focused?.key));
const mosaicGridClass = computed(() => {
  if (props.layout === 'narrow') return 'grid-cols-[repeat(auto-fill,minmax(175px,1fr))]';
  return props.active.length <= 2
    ? 'grid-cols-1'
    : 'grid-cols-[repeat(auto-fill,minmax(195px,1fr))]';
});
</script>

<template>
  <!-- beside the overview, the column holds its place and scrolls its own boards -->
  <div
    class="min-w-0"
    :class="layout === 'wide' ? 'sticky top-0 max-h-[calc(100dvh-2rem)] overflow-y-auto' : ''"
  >
    <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="subhead">Live</span>
        <span class="tag tone-accent">{{ active.length }}</span>
        <Segmented v-model="mode" :options="LIVE_MODE_OPTIONS" size="sm" />
      </div>
      <label
        v-if="mode === 'mosaic'"
        class="flex cursor-pointer items-center gap-1 text-small text-dim select-none"
      >
        <input v-model="showDetails" type="checkbox" class="accent-accent" />
        <span>Details</span>
      </label>
    </div>

    <template v-if="mode === 'mosaic'">
      <div v-if="active.length > 0" class="grid gap-2.5" :class="mosaicGridClass">
        <LiveBoardCard
          v-for="snap in active"
          :key="snap.key"
          :snapshot="snap"
          :game-no="gameNo(snap)"
          :white-name="label(item, snap.white)"
          :black-name="label(item, snap.black)"
          :selected="snap.key === selectedKey"
          :details="showDetails"
          @select="emit('selectCard', $event)"
        />
      </div>
      <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
        No games currently in play.
      </div>
    </template>

    <template v-else>
      <div v-if="active.length > 1" class="mb-2 flex gap-1.5 overflow-x-auto pb-1">
        <button
          v-for="snap in active"
          :key="snap.key"
          type="button"
          class="btn-sm num shrink-0"
          :class="snap.key === selectedKey ? 'border-accent bg-chosen font-medium text-text' : ''"
          @click="emit('select', snap.key)"
        >
          #{{ gameNo(snap) }} · {{ snap.plies }}p
        </button>
      </div>
      <LiveFocusBoard
        v-if="focused && layout === 'wide'"
        :snapshot="focused"
        :white-name="label(item, focused.white)"
        :black-name="label(item, focused.black)"
        :control-label="item.config.control"
        v-model:viewing-ply="viewingPly"
        v-model:orientation="orientation"
        v-model:show-pv-arrows="showPvArrows"
        v-model:pinned="pinned"
        :show-toggles="false"
        :has-other-live="hasOtherLive"
        @next-live="emit('nextLive')"
      />
      <LiveFocusPanel
        v-else-if="focused"
        layout="full"
        :snapshot="focused"
        :game-no="gameNo(focused)"
        :white-name="label(item, focused.white)"
        :black-name="label(item, focused.black)"
        :control-label="item.config.control"
        v-model:viewing-ply="viewingPly"
        v-model:orientation="orientation"
        v-model:show-pv-arrows="showPvArrows"
        v-model:pinned="pinned"
        :has-other-live="hasOtherLive"
        @next-live="emit('nextLive')"
      />
      <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
        No game selected.
      </div>
    </template>
  </div>
</template>
