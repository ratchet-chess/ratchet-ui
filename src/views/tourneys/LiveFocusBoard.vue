<script setup lang="ts">
/**
 * Focused live chessboard with player/clock bars, PV arrows, ply navigation, board flip, and a
 * finished game's result: each side's points in its bar, and the reason under the controls. Shared
 * between B1 wide (One game or inline panel) and B2 narrow.
 */
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  FlipVertical2,
  Pin,
} from '@lucide/vue';
import type { Key } from 'chessground/types';
import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { computed } from 'vue';
import Board from '../../components/Board.vue';
import { shortReason } from '../../match/referee.ts';
import type { LiveSnapshot } from '../../match/runner.ts';
import { isLowClock, liveClockText, pvShapes, sidePoints, uciMoveAt } from './live.ts';

const props = withDefaults(
  defineProps<{
    snapshot: LiveSnapshot;
    whiteName: string;
    blackName: string;
    controlLabel: string;
    /** null follows the live ply; a number inspects an earlier ply */
    viewingPly: number | null;
    orientation: Color;
    showPvArrows: boolean;
    pinned: boolean;
    hasOtherLive: boolean;
    /** compact bar sizing for the inline B1 inspector board */
    compact?: boolean;
    /** show PV arrows, Pin and Next live in the controls row (omitted when the parent header has them) */
    showToggles?: boolean;
  }>(),
  { compact: false, showToggles: true },
);

const emit = defineEmits<{
  'update:viewingPly': [ply: number | null];
  'update:orientation': [color: Color];
  'update:showPvArrows': [value: boolean];
  'update:pinned': [value: boolean];
  'next-live': [];
}>();

const totalPlies = computed(() => props.snapshot.full?.san.length ?? props.snapshot.plies);
const activePly = computed(() =>
  props.viewingPly === null ? totalPlies.value : Math.min(totalPlies.value, props.viewingPly),
);
const viewingLive = computed(
  () => props.viewingPly === null || activePly.value >= totalPlies.value,
);

function goTo(ply: number): void {
  const clamped = Math.max(0, Math.min(totalPlies.value, ply));
  emit('update:viewingPly', clamped >= totalPlies.value ? null : clamped);
}

const boardFen = computed(() => {
  const fens = props.snapshot.full?.fens;
  if (fens && fens[activePly.value]) return fens[activePly.value] ?? props.snapshot.fen;
  return props.snapshot.fen;
});

const boardTurn = computed<Color>(() => (boardFen.value.split(' ')[1] === 'b' ? 'black' : 'white'));

const boardLastMove = computed<[Key, Key] | undefined>(() => {
  if (viewingLive.value) return props.snapshot.lastMove as [Key, Key] | undefined;
  const uci = props.snapshot.full?.uci;
  return uci ? uciMoveAt(uci, activePly.value) : undefined;
});

const shapes = computed(() => pvShapes(props.snapshot, props.showPvArrows, viewingLive.value));

const sides = computed(() => {
  const bottom = props.orientation;
  return { top: opposite(bottom), bottom };
});

const names = computed<Record<Color, string>>(() => ({
  white: props.whiteName,
  black: props.blackName,
}));

const points = computed(() => {
  const o = props.snapshot.outcome;
  return o ? { white: sidePoints(o.result, 'white'), black: sidePoints(o.result, 'black') } : null;
});

/** the side to move is outlined in play, the winner once the game ends */
function barBorder(color: Color): string {
  if (points.value) return points.value[color] === '1' ? 'border-good-line' : 'border-line';
  return props.snapshot.turn === color ? 'border-accent' : 'border-line';
}
</script>

<template>
  <div class="min-w-0">
    <!-- Top player bar -->
    <div
      class="flex items-center justify-between gap-2 rounded-md border bg-panel2"
      :class="[
        compact ? 'mb-1 px-2 py-1 text-small' : 'mb-1.5 px-2.5 py-1.5',
        barBorder(sides.top),
      ]"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <span
          class="inline-block shrink-0 rounded-full border border-dim"
          :class="[
            compact ? 'size-2' : 'size-2.5',
            sides.top === 'white' ? 'bg-white' : 'bg-black',
          ]"
        />
        <span class="truncate font-semibold" :title="names[sides.top]">{{ names[sides.top] }}</span>
      </span>
      <span class="flex shrink-0 items-center gap-1.5">
        <span
          v-if="points"
          class="tag min-w-5 justify-center"
          :class="points[sides.top] === '1' ? 'tone-good' : 'tone-dim'"
        >
          {{ points[sides.top] }}
        </span>
        <span
          v-if="snapshot.clock"
          class="num"
          :class="[
            compact ? '' : 'text-stat',
            isLowClock(snapshot.clock[sides.top], snapshot.clock.baseMs)
              ? 'font-semibold text-warn'
              : '',
          ]"
        >
          {{ liveClockText(snapshot.clock[sides.top]) }}
        </span>
        <span v-else-if="!compact" class="tag tone-dim">{{ controlLabel }}</span>
      </span>
    </div>

    <!-- Board with PV arrows; the result stays off it, so the final position shows whole -->
    <div class="overflow-hidden rounded border border-line">
      <Board
        :fen="boardFen"
        :orientation="orientation"
        :turn="boardTurn"
        :last-move="boardLastMove"
        :check="viewingLive ? snapshot.check : false"
        view-only
        :animated="false"
        :shapes="shapes"
      />
    </div>

    <!-- Bottom player bar -->
    <div
      class="flex items-center justify-between gap-2 rounded-md border bg-panel2"
      :class="[
        compact ? 'mt-1 px-2 py-1 text-small' : 'mt-1.5 px-2.5 py-1.5',
        barBorder(sides.bottom),
      ]"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <span
          class="inline-block shrink-0 rounded-full border border-dim"
          :class="[
            compact ? 'size-2' : 'size-2.5',
            sides.bottom === 'white' ? 'bg-white' : 'bg-black',
          ]"
        />
        <span class="truncate font-semibold" :title="names[sides.bottom]">{{
          names[sides.bottom]
        }}</span>
      </span>
      <span class="flex shrink-0 items-center gap-1.5">
        <span
          v-if="points"
          class="tag min-w-5 justify-center"
          :class="points[sides.bottom] === '1' ? 'tone-good' : 'tone-dim'"
        >
          {{ points[sides.bottom] }}
        </span>
        <span
          v-if="snapshot.clock"
          class="num"
          :class="[
            compact ? '' : 'text-stat',
            isLowClock(snapshot.clock[sides.bottom], snapshot.clock.baseMs)
              ? 'font-semibold text-warn'
              : '',
          ]"
        >
          {{ liveClockText(snapshot.clock[sides.bottom]) }}
        </span>
        <span v-else-if="!compact" class="tag tone-dim">{{ controlLabel }}</span>
      </span>
    </div>

    <!-- Navigation & flip controls -->
    <div class="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
      <div class="flex items-center gap-1">
        <button
          v-if="!compact"
          type="button"
          class="btn-sm px-1.5"
          :disabled="activePly === 0"
          title="Start"
          @click="goTo(0)"
        >
          <ChevronFirst :size="13" />
        </button>
        <button
          type="button"
          class="btn-sm px-1.5"
          :disabled="activePly === 0"
          title="Previous move"
          @click="goTo(activePly - 1)"
        >
          <ChevronLeft :size="13" />
        </button>
        <button
          type="button"
          class="btn-sm px-1.5"
          :disabled="viewingLive"
          title="Next move"
          @click="goTo(activePly + 1)"
        >
          <ChevronRight :size="13" />
        </button>
        <button
          type="button"
          class="btn-sm px-1.5"
          :disabled="viewingLive"
          title="Back to live position"
          @click="goTo(totalPlies)"
        >
          <ChevronLast v-if="!compact" :size="13" />
          <span v-else>Live</span>
        </button>
        <button
          type="button"
          class="btn-sm px-1.5"
          title="Flip board"
          @click="emit('update:orientation', opposite(orientation))"
        >
          <FlipVertical2 :size="13" />
        </button>
      </div>

      <div v-if="showToggles" class="flex items-center gap-2">
        <label class="flex cursor-pointer items-center gap-1 text-small text-dim select-none">
          <input
            :checked="showPvArrows"
            type="checkbox"
            class="accent-accent"
            @change="emit('update:showPvArrows', ($event.target as HTMLInputElement).checked)"
          />
          <span>PV arrows</span>
        </label>
        <button
          type="button"
          class="btn-sm"
          :class="pinned ? 'border-accent-line bg-chosen text-text' : ''"
          :title="
            pinned
              ? 'Pinned on this game; click to auto-follow the next live game when it ends'
              : 'Auto-following live games; click to pin this board when it ends'
          "
          @click="emit('update:pinned', !pinned)"
        >
          <Pin :size="12" />
          {{ pinned ? 'Pinned' : 'Auto-follow' }}
        </button>
        <button
          v-if="snapshot.outcome && hasOtherLive"
          type="button"
          class="btn-sm"
          @click="emit('next-live')"
        >
          Next live
        </button>
      </div>
    </div>

    <!-- below the controls, so no button moves when a game ends -->
    <div
      v-if="snapshot.outcome"
      class="mt-1 truncate text-small text-dim"
      :title="snapshot.outcome.reason"
    >
      {{ shortReason(snapshot.outcome.reason) }}
    </div>
  </div>
</template>
