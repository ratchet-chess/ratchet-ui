<script setup lang="ts">
/**
 * Pages of a long list: back, where, on, optional page jump, and optional page-size selector
 * (`0` means all rows). The page counts from 0.
 */
import { computed } from 'vue';
import { count } from '../ui/format.ts';
import { clampPage } from '../ui/page.ts';

const props = defineProps<{
  pages: number;
  jump?: boolean;
  /** selectable page sizes (`0` = All); shown when `total` exceeds the smallest finite size */
  sizes?: readonly number[];
  /** total row count, used with `sizes` to keep the selector visible when All is chosen */
  total?: number;
}>();
const model = defineModel<number>({ required: true });
const size = defineModel<number>('size');

const showSizes = computed(() => {
  if (!props.sizes?.length || size.value === undefined) return false;
  const finite = props.sizes.filter((n) => n > 0);
  if (finite.length === 0) return false;
  return (props.total ?? Infinity) > Math.min(...finite);
});

function onJump(e: Event): void {
  const input = e.target as HTMLInputElement;
  const n = Number.parseInt(input.value, 10);
  if (Number.isFinite(n)) {
    model.value = clampPage(n - 1, props.pages);
  }
  input.value = String(model.value + 1);
}

function onSize(e: Event): void {
  const select = e.target as HTMLSelectElement;
  const n = Number.parseInt(select.value, 10);
  if (Number.isFinite(n)) size.value = n;
}
</script>

<template>
  <div v-if="pages > 1 || showSizes" class="flex items-center gap-1.5">
    <select
      v-if="showSizes"
      :value="size"
      aria-label="rows per page"
      class="field-sm num h-6 px-1.5 text-small"
      @change="onSize"
    >
      <option v-for="s in sizes" :key="s" :value="s">
        {{ s > 0 ? `${count(s)} / page` : 'All' }}
      </option>
    </select>
    <template v-if="pages > 1">
      <button
        type="button"
        class="btn-sm"
        :disabled="model <= 0"
        aria-label="previous page"
        @click="model--"
      >
        ‹
      </button>
      <template v-if="jump && pages > 5">
        <input
          type="number"
          min="1"
          :max="pages"
          :value="model + 1"
          aria-label="page number"
          class="field-sm no-spin num h-6 w-14 px-1.5 text-right text-small"
          @change="onJump"
        />
        <span class="num text-small text-dim">of {{ count(pages) }}</span>
      </template>
      <span v-else class="num text-small text-dim"
        >{{ count(model + 1) }} of {{ count(pages) }}</span
      >
      <button
        type="button"
        class="btn-sm"
        :disabled="model >= pages - 1"
        aria-label="next page"
        @click="model++"
      >
        ›
      </button>
    </template>
  </div>
</template>
