<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import { useRoute } from 'vue-router';
import ManagerGate from '../components/ManagerGate.vue';
import NoticeList from '../components/NoticeList.vue';
import PageHeader from '../components/PageHeader.vue';
import Panel from '../components/Panel.vue';
import JobPage from './jobs/JobPage.vue';
import JobRow from './jobs/JobRow.vue';
import RunRow from './jobs/RunRow.vue';
import { headline, listRows, notices, runAsJob, runNotices } from '../manager/show.ts';
import { useManager } from '../stores/manager.ts';

const manager = useManager();
const route = useRoute();

/** the job whose page is open, from the address; null for the list alone */
const selected = computed(() => {
  const id = route.params['id'];
  return typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : null;
});
watch(selected, (id) => manager.open(id), { immediate: true });
onBeforeUnmount(() => manager.open(null));

/** the last read's time stands for now, so a row's text changes only with a read */
const now = computed(() => manager.readAt ?? 0);
/** the runs and the jobs of no run, as the list's panels hold them */
const rows = computed(() => listRows(manager.runs, manager.jobs));
const notes = computed(() => [
  ...notices(manager.hosts, manager.jobs),
  ...runNotices(manager.runs),
]);
const sub = computed(() =>
  manager.readAt === null
    ? 'manager · read only'
    : `${headline(manager.hosts, manager.jobs)} · read only`,
);

/** the list beside an open job: the same rows, compact */
const groups = computed(() => [
  { name: 'Running', rows: rows.value.running },
  {
    name: 'Queued',
    rows: rows.value.queued.map((j) => ({ kind: 'job' as const, job: j, folded: [j], at: 0 })),
  },
  { name: 'Done', rows: rows.value.done },
]);

/** the open job's run, with the run's jobs that the list holds, for the page's head */
const openRun = computed(() => {
  const id = manager.job?.producer;
  const run = id == null ? undefined : manager.runs.find((r) => r.id === id);
  if (!run) return null;
  const byId = new Map(manager.jobs.map((j) => [j.id, j]));
  return { run, jobs: run.jobs.flatMap((j) => byId.get(j) ?? []) };
});
</script>

<template>
  <PageHeader title="Jobs" :sub="sub" />
  <ManagerGate />

  <template v-if="manager.readAt !== null && selected === null">
    <Panel v-if="notes.length > 0" title="Notices" :note="String(notes.length)">
      <NoticeList :notices="notes" />
    </Panel>

    <Panel title="Running" :note="String(rows.running.length)">
      <div v-if="rows.running.length === 0" class="px-3 py-2 text-dense text-dim">
        Nothing running.
      </div>
      <template v-for="r in rows.running" :key="r.kind === 'run' ? `r${r.run.id}` : r.job.id">
        <JobRow v-if="r.kind === 'job'" :job="r.job" :now="now" panel="running" />
        <JobRow
          v-else-if="runAsJob(r)"
          :job="runAsJob(r)!"
          :run="r.run"
          :now="now"
          panel="running"
        />
        <RunRow v-else :run="r.run" :jobs="r.jobs" :now="now" />
      </template>
    </Panel>

    <Panel v-if="rows.queued.length > 0" title="Queued" :note="String(rows.queued.length)">
      <JobRow
        v-for="j in rows.queued"
        :key="j.id"
        :job="j"
        :run-id="j.producer"
        :now="now"
        panel="queued"
      />
    </Panel>

    <Panel title="Done" note="last 24 h">
      <div v-if="rows.done.length === 0" class="px-3 py-2 text-dense text-dim">
        Nothing finished in the last 24 h.
      </div>
      <template v-for="r in rows.done" :key="r.kind === 'run' ? `r${r.run.id}` : r.job.id">
        <JobRow v-if="r.kind === 'job'" :job="r.job" :folded="r.folded" :now="now" panel="done" />
        <JobRow v-else-if="runAsJob(r)" :job="runAsJob(r)!" :run="r.run" :now="now" panel="done" />
        <RunRow v-else :run="r.run" :jobs="r.jobs" :now="now" />
      </template>
    </Panel>
  </template>

  <div
    v-else-if="manager.readAt !== null"
    class="grid gap-3.5 @split/main:grid-cols-[minmax(300px,380px)_1fr]"
  >
    <div class="hidden @split/main:block">
      <Panel>
        <template v-for="g in groups" :key="g.name">
          <div
            v-if="g.rows.length > 0"
            class="subhead border-b border-line bg-panel2 px-3 py-1 first:rounded-t-md"
          >
            {{ g.name }}
            <span class="num ml-1 font-normal text-faint">{{ g.rows.length }}</span>
          </div>
          <template v-for="r in g.rows" :key="r.kind === 'run' ? `r${r.run.id}` : r.job.id">
            <RunRow
              v-if="r.kind === 'run' && !runAsJob(r)"
              :run="r.run"
              :jobs="r.jobs"
              :now="now"
              :open="selected"
              compact
            />
            <JobRow
              v-else
              :job="r.kind === 'run' ? runAsJob(r)! : r.job"
              :run="r.kind === 'run' ? r.run : undefined"
              :run-id="r.kind === 'job' ? r.job.producer : undefined"
              :folded="r.kind === 'job' ? r.folded : undefined"
              :now="now"
              :selected="(r.kind === 'run' ? runAsJob(r)!.id : r.job.id) === selected"
              panel="compact"
            />
          </template>
        </template>
        <div v-if="manager.jobs.length === 0" class="px-3 py-3 text-dim">No jobs.</div>
      </Panel>
    </div>

    <JobPage
      v-if="manager.job"
      :key="manager.job.id"
      :job="manager.job"
      :run="openRun?.run ?? null"
      :run-jobs="openRun?.jobs ?? []"
      :now="now"
    />
    <div v-else>
      <RouterLink to="/jobs" class="mb-2 inline-block text-dense text-accent @split/main:hidden"
        >‹ Jobs</RouterLink
      >
      <div class="text-dense text-dim">
        {{
          manager.jobMissing
            ? `Job ${selected} not found.`
            : manager.link === 'unreachable'
              ? `Could not load job ${selected} (manager unreachable).`
              : `Loading job ${selected}…`
        }}
      </div>
    </div>
  </div>
</template>
