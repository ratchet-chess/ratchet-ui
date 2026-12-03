<script setup lang="ts">
/**
 * Opening book picker: the rules' own starts (Standard, or the Chess960 starts) plus every book
 * in browser, with a link to Books when none are loaded. `sm` fits a compact panel.
 */
import { computed } from 'vue';
import type { Rules } from '../chess/game.ts';
import { useBooks } from '../stores/books.ts';

const props = defineProps<{ size?: 'sm'; disabled?: boolean; rules?: Rules }>();
const model = defineModel<string>({ required: true });
const books = useBooks();
/** why the chosen book cannot be played under the rules; empty when it can */
const rulesError = computed(() => books.rulesError(model.value, props.rules ?? 'standard'));
</script>

<template>
  <div class="min-w-0">
    <select
      v-model="model"
      :class="size === 'sm' ? 'field-sm num w-full' : 'field num w-60 max-w-full'"
      :disabled="disabled"
    >
      <option value="">{{ rules === 'chess960' ? 'Chess960 starts (0–959)' : 'Standard' }}</option>
      <option v-for="b in books.usable" :key="b.id" :value="b.id">{{ b.id }}</option>
    </select>
    <div v-if="rulesError" class="mt-1 text-small text-warn">{{ rulesError }}</div>
    <div v-else-if="rules === 'chess960' && model" class="mt-1 text-small text-dim">
      Read as Chess960 starts
    </div>
    <div
      v-if="books.loaded && !books.error && books.usable.length === 0"
      class="mt-1 text-small text-dim"
    >
      No books in browser — add in
      <RouterLink to="/books" class="text-accent hover:underline">Books</RouterLink>
    </div>
  </div>
</template>
