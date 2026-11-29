<script setup lang="ts">
/**
 * Reusable sentence-case division warning tags (wide Elo span and same-family collisions), shared
 * by League setup, Season overview cards, and Next season previews.
 */
import type { DivisionWarning } from '../../match/league.ts';
import { count } from '../../ui/format.ts';

const props = defineProps<{
  warnings: readonly DivisionWarning[];
  divisionName?: string;
}>();

function label(w: DivisionWarning): string {
  return w.kind === 'wide-span' ? `Wide span (${count(w.span)})` : `Same family: ${w.family}`;
}

function tooltip(w: DivisionWarning): string {
  const where = props.divisionName ? ` in ${props.divisionName}` : '';
  return w.kind === 'wide-span'
    ? `Rated engines${where} span ${count(w.span)} Elo`
    : `Multiple ${w.family} builds${where}: ${w.engines.join(', ')}`;
}
</script>

<template>
  <span
    v-for="(w, wi) in warnings"
    :key="wi"
    class="tag tone-warn"
    :class="w.kind === 'wide-span' ? 'num' : ''"
    :title="tooltip(w)"
  >
    {{ label(w) }}
  </span>
</template>
