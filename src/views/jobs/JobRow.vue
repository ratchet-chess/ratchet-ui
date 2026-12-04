<script setup lang="ts">
/**
 * A job's row in the Jobs list, by its panel: a running job with its bar, its units and its outcome; a queued one with
 * why it waits; an ended one with its verdict; or the compact row beside an open job. A job of a run that shows as
 * its job names the run and carries its tags; a row that stands for like jobs says how many.
 */
import { computed } from 'vue';
import OutcomeLine from '../../components/OutcomeLine.vue';
import ProgressBar from '../../components/ProgressBar.vue';
import type { Job, Run } from '../../manager/api.ts';
import {
  endText,
  finishingText,
  jobTitle,
  kindTag,
  notCollected,
  outcomeText,
  runTag,
  statusTag,
  testText,
  unitParts,
  unitsNote,
  unitsText,
  verdictLlr,
  verdictTag,
  waitingDetail,
  waitingText,
} from '../../manager/show.ts';
import { clockText, count } from '../../ui/format.ts';

const props = defineProps<{
  job: Job;
  now: number;
  panel: 'running' | 'queued' | 'done' | 'compact';
  /** the run the row stands for, when the run shows as its one job */
  run?: Run;
  /** the run a job belongs to, named on the row, when the row does not stand for it */
  runId?: number | null;
  /** the like jobs the row stands for, itself first */
  folded?: readonly Job[];
  selected?: boolean;
}>();

const j = computed(() => props.job);
const times = computed(() => props.folded?.length ?? 1);
const foldTitle = computed(() =>
  times.value > 1 ? `jobs ${props.folded?.map((f) => f.id).join(', ')}` : undefined,
);
/** the tag a row ends with: its run's, which holds while the run restarts or once it stopped, else the job's */
const tag = computed(() => (props.run ? runTag(props.run, [j.value]) : statusTag(j.value)));
const hosts = computed(() => j.value.hosts.join(' '));
const runLabel = computed(() => props.run?.id ?? props.runId ?? null);
const line1 = 'flex items-baseline gap-2';
const line2 = 'num mt-1 flex items-baseline gap-2 text-small text-dim';
</script>

<template>
  <RouterLink
    :to="`/jobs/${j.id}`"
    class="row block px-3"
    :class="[panel === 'done' ? 'py-1.5' : 'py-2', selected ? 'bg-selected' : '']"
  >
    <div :class="line1">
      <span class="num shrink-0 text-dim">{{ j.id }}</span>
      <span
        class="min-w-0 flex-1 truncate"
        :class="panel === 'running' || panel === 'queued' ? 'font-medium' : ''"
        :title="j.name"
        >{{ jobTitle(j)
        }}<span v-if="times > 1" class="num ml-1.5 text-dim" :title="foldTitle"
          >×{{ times }}</span
        ></span
      >
      <span v-if="runLabel !== null" class="num shrink-0 text-small text-dim"
        >run {{ runLabel }}</span
      >
      <span
        v-if="run && notCollected(run)"
        class="tag tone-warn"
        :title="`bun tools/queue.ts collect ${run.id}`"
        >Not collected</span
      >
      <template v-if="panel === 'running'">
        <span v-if="run" class="tag" :class="tag.tone">{{ tag.text }}</span>
        <span v-if="j.allocation" class="tag tone-dim">Allocation</span>
        <span v-if="j.priority !== 0" class="tag tone-warn">Priority {{ j.priority }}</span>
        <span class="num shrink-0 text-small text-dim">{{ endText(j, now) }}</span>
      </template>
      <template v-else-if="panel === 'queued'">
        <span v-if="j.priority !== 0" class="tag tone-warn">Priority {{ j.priority }}</span>
        <span class="tag tone-dim">{{ kindTag(j.kind) }}</span>
      </template>
      <template v-else-if="panel === 'done'">
        <span v-if="(j.units.failed ?? 0) > 0" class="tag tone-bad"
          >{{ count(j.units.failed ?? 0) }} failed</span
        >
        <span v-if="run" class="tag" :class="tag.tone">{{ tag.text }}</span>
        <span v-else-if="verdictTag(j)" class="tag" :class="verdictTag(j)?.tone">{{
          verdictTag(j)?.text
        }}</span>
        <span
          v-else
          class="tag tone-dim"
          :title="
            j.state === 'cancelled' ? 'Stopped early (stop rule or manual cancel)' : undefined
          "
          >{{ j.state === 'cancelled' ? 'Stopped' : 'Done' }}</span
        >
        <span class="num w-24 shrink-0 text-right text-small text-dim">{{
          j.ended === null ? '' : clockText(j.ended, now)
        }}</span>
      </template>
      <span v-else class="tag" :class="tag.tone">{{ tag.text }}</span>
    </div>

    <template v-if="panel === 'running'">
      <ProgressBar v-if="!j.allocation" class="mt-1.5" :parts="unitParts(j)" />
      <div :class="line2">
        <span class="min-w-0 truncate">{{ testText(j) || `${j.kind} · ${hosts}` }}</span>
        <span class="flex-1" />
        <span v-if="(j.units.failed ?? 0) > 0" class="shrink-0 text-bad"
          >{{ count(j.units.failed ?? 0) }} failed</span
        >
        <span v-if="(j.units.running ?? 0) > 0" class="shrink-0"
          >{{ count(j.units.running ?? 0) }} in play</span
        >
        <span v-if="!j.allocation" class="shrink-0">{{ unitsText(j) }}</span>
      </div>
      <OutcomeLine
        v-if="j.summary && outcomeText(j)"
        :llr="verdictLlr(j.summary)"
        :text="outcomeText(j)"
        :ptnml="j.summary.line ? null : (j.summary.ptnml ?? null)"
      />
      <div
        v-if="unitsNote(j)"
        class="mt-0.5 truncate text-small text-dim"
        :title="finishingText(j) || waitingDetail(j)"
      >
        {{ unitsNote(j) }}
      </div>
      <div v-if="run && run.attempts > 0 && run.note" class="mt-0.5 truncate text-small text-warn">
        {{ run.note }}
      </div>
    </template>
    <div v-else-if="panel === 'queued'" :class="line2">
      <span class="shrink-0">{{ hosts }}</span>
      <span class="flex-1" />
      <span class="min-w-0 truncate" :title="waitingDetail(j)">{{ waitingText(j) }}</span>
    </div>
    <div
      v-else-if="panel === 'done' && outcomeText(j)"
      class="num mt-0.5 truncate text-small text-dim"
      :title="outcomeText(j)"
    >
      {{ [testText(j), outcomeText(j)].filter((t) => t !== '').join(' · ') }}
    </div>
    <template v-else-if="panel === 'compact'">
      <div class="num mt-0.5 flex gap-2 text-small text-dim">
        <span class="min-w-0 flex-1 truncate">{{ testText(j) || j.kind }}</span>
        <span v-if="!j.allocation" class="shrink-0">{{ unitsText(j) }}</span>
      </div>
      <ProgressBar
        v-if="j.state === 'running' && !j.allocation"
        class="mt-1"
        :parts="unitParts(j)"
      />
    </template>
  </RouterLink>
</template>
