<script setup lang="ts">
/**
 * A panel of a page, under a quiet tinted header with an optional note and right-side actions.
 * Bound to `v-model:open`, its title folds the body away and its header stays as the summary.
 */
defineProps<{ title?: string; note?: string }>();
const open = defineModel<boolean | undefined>('open', { default: undefined });
</script>

<template>
  <section class="mb-3 rounded-md border border-line bg-panel">
    <h2
      v-if="title"
      class="subhead flex flex-wrap items-center gap-x-2 gap-y-1 rounded-t-md bg-panel2 px-3 py-1.5"
      :class="open === false ? 'rounded-b-md' : 'border-b border-line'"
    >
      <button
        v-if="open !== undefined"
        type="button"
        class="flex min-w-0 items-center gap-x-2 text-left hover:text-text"
        :aria-expanded="open"
        @click="open = !open"
      >
        <span class="w-2.5 shrink-0 text-dim">{{ open ? '▾' : '▸' }}</span>
        <span class="truncate">{{ title }}</span>
        <span v-if="note" class="num shrink-0 font-normal text-faint">{{ note }}</span>
      </button>
      <template v-else>
        <span class="truncate">{{ title }}</span>
        <span v-if="note" class="num shrink-0 font-normal text-faint">{{ note }}</span>
      </template>
      <span v-if="$slots['actions']" class="ml-auto flex shrink-0 items-center gap-1.5 font-normal">
        <slot name="actions" />
      </span>
    </h2>
    <slot v-if="open !== false" />
  </section>
</template>
