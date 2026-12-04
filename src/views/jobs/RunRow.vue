<script setup lang="ts">
/**
 * A run's row in the Jobs list: what it plays, its kind and its state, its jobs as chips, and the bar and LLR of the
 * job it plays now. Its title opens that job's page, or its last job's. In the list beside an open job it is
 * compact: no bar, no lines.
 */
import { computed } from 'vue';
import OutcomeLine from '../../components/OutcomeLine.vue';
import ProgressBar from '../../components/ProgressBar.vue';
import type { Job, Run } from '../../manager/api.ts';
import {
  liveJob,
  notCollected,
  outcomeText,
  runEndText,
  runKind,
  runRunning,
  runTag,
  runTitle,
  testText,
  unitParts,
  unitsText,
  verdictLlr,
} from '../../manager/show.ts';
import { count } from '../../ui/format.ts';
import RunChips from './RunChips.vue';

const props = defineProps<{
  run: Run;
  jobs: readonly Job[];
  now: number;
  compact?: boolean;
  /** the job whose page is open */
  open?: number | null;
}>();

const live = computed(() => liveJob(props.jobs));
const tag = computed(() => runTag(props.run, props.jobs));
const to = computed(() => {
  const id = live.value?.id ?? props.jobs.at(-1)?.id;
  return id === undefined ? null : `/jobs/${id}`;
});
/**
 * The line under a running run with no job in play: its own summary's line. An ended run's line names what decided
 * its verdict, which its tag shows on hover.
 */
const line = computed(() =>
  live.value || !runRunning(props.run) ? '' : (props.run.summary?.line ?? ''),
);
const tagTitle = computed(() => props.run.note ?? props.run.summary?.line ?? undefined);
</script>

<template>
  <div class="row cursor-default px-3 py-2">
    <div class="flex items-baseline gap-2">
      <span class="num shrink-0 text-small text-dim">run {{ run.id }}</span>
      <RouterLink
        v-if="to"
        :to="to"
        class="min-w-0 flex-1 truncate hover:text-accent"
        :class="compact ? '' : 'font-medium'"
        :title="run.label"
        >{{ runTitle(run, jobs) }}</RouterLink
      >
      <span v-else class="min-w-0 flex-1 truncate" :title="run.label">{{
        runTitle(run, jobs)
      }}</span>
      <span v-if="!compact" class="tag tone-dim">{{ runKind(run) }}</span>
      <span
        v-if="notCollected(run)"
        class="tag tone-warn"
        :title="`bun tools/queue.ts collect ${run.id}`"
        >Not collected</span
      >
      <span class="tag" :class="tag.tone" :title="tagTitle">{{ tag.text }}</span>
      <span v-if="!compact" class="num w-24 shrink-0 text-right text-small text-dim">{{
        runEndText(run, jobs, now)
      }}</span>
    </div>
    <RunChips :run="run" :jobs="jobs" :open="open" />
    <template v-if="!compact && live">
      <ProgressBar class="mt-1.5" :parts="unitParts(live)" />
      <div class="num mt-1 flex items-baseline gap-2 text-small text-dim">
        <span class="min-w-0 truncate">{{
          [live.summary?.role, testText(live)].filter(Boolean).join(' · ')
        }}</span>
        <span class="flex-1" />
        <span v-if="(live.units.running ?? 0) > 0" class="shrink-0"
          >{{ count(live.units.running ?? 0) }} in play</span
        >
        <span class="shrink-0">{{ unitsText(live) }}</span>
      </div>
      <OutcomeLine
        v-if="live.summary && outcomeText(live)"
        :llr="verdictLlr(live.summary)"
        :text="outcomeText(live)"
        :ptnml="live.summary.line ? null : (live.summary.ptnml ?? null)"
      />
    </template>
    <div v-if="!compact && line" class="mt-1 truncate text-small text-dim" :title="line">
      {{ line }}
    </div>
    <div
      v-if="!compact && runRunning(run) && run.attempts > 0 && run.note"
      class="mt-0.5 truncate text-small text-warn"
    >
      {{ run.note }}
    </div>
  </div>
</template>
