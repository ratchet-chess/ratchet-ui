<script setup lang="ts">
/**
 * A run's jobs as chips, each its role and its result, linking to its job's page; the job in play is marked, and a
 * role still to come is faint. The job whose page is open is outlined.
 */
import { computed } from 'vue';
import type { Job, Run } from '../../manager/api.ts';
import { runChips, type Chip } from '../../manager/show.ts';

const props = defineProps<{ run: Run; jobs: readonly Job[]; open?: number | null }>();

const chips = computed(() => runChips(props.run, props.jobs));
const TONE: Record<Chip['tone'], string> = {
  live: 'border-accent/45 bg-accent/8',
  good: '',
  bad: '',
  dim: '',
  next: 'border-dashed text-faint',
  '': '',
};
const VALUE: Record<Chip['tone'], string> = {
  live: 'text-dim',
  good: 'text-good',
  bad: 'text-bad',
  dim: 'text-faint',
  next: '',
  '': 'text-dim',
};
/** a chip's hover text: its jobs and its whole result, which the chip may cut short */
const titleOf = (c: Chip) =>
  c.jobs.length === 0
    ? `${c.role}: still to come`
    : `${c.jobs.length === 1 ? 'job' : 'jobs'} ${c.jobs.map((j) => j.id).join(', ')}\n${c.role}: ${c.text}`;
</script>

<template>
  <div class="num mt-1.5 flex flex-wrap gap-x-1.5 gap-y-1 text-small">
    <template v-for="(c, k) in chips" :key="k">
      <RouterLink
        v-if="c.jobs[0]"
        :to="`/jobs/${c.jobs[0].id}`"
        class="inline-flex max-w-full min-w-0 items-baseline gap-1.5 rounded border border-line px-1.5 whitespace-nowrap hover:border-line-strong"
        :class="[TONE[c.tone], c.jobs.some((j) => j.id === open) ? 'outline outline-accent' : '']"
        :title="titleOf(c)"
      >
        <span class="font-medium text-text">{{ c.role }}</span>
        <span class="min-w-0 truncate" :class="VALUE[c.tone]">{{ c.text }}</span>
      </RouterLink>
      <span
        v-else
        class="inline-flex items-baseline rounded border border-line px-1.5"
        :class="TONE[c.tone]"
        :title="titleOf(c)"
        >{{ c.role }}</span
      >
    </template>
  </div>
</template>
