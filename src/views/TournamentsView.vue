<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import Panel from '../components/Panel.vue';
import ProgressBar from '../components/ProgressBar.vue';
import { useBooks } from '../stores/books.ts';
import { useLeagues } from '../stores/leagues.ts';
import { useTournaments, type Item } from '../stores/tournaments.ts';
import { archived, groupOf, type Group } from './tourneys/overview.ts';
import LeaguePage from './tourneys/LeaguePage.vue';
import LeagueSetup from './tourneys/LeagueSetup.vue';
import TournamentOverview from './tourneys/TournamentOverview.vue';
import TournamentPage from './tourneys/TournamentPage.vue';
import TournamentSetup from './tourneys/TournamentSetup.vue';
import {
  formatShort,
  pct,
  plannedText,
  progressShort,
  statusClass,
  statusText,
} from './tourneys/show.ts';

const tournaments = useTournaments();
const leagues = useLeagues();
const books = useBooks();
const route = useRoute();
const router = useRouter();

onMounted(() => Promise.all([tournaments.load(), leagues.load(), books.load()]));

const leagueMode = computed(() =>
  route.meta['league'] === 'new' ? 'new' : route.meta['league'] === 'detail' ? 'detail' : '',
);
const leagueId = computed(() =>
  typeof route.params['leagueId'] === 'string' ? route.params['leagueId'] : '',
);
const activeLeague = computed(() => leagues.items.find((l) => l.config.id === leagueId.value));
const selected = computed(() => (typeof route.params['id'] === 'string' ? route.params['id'] : ''));
const creating = computed(() => selected.value === 'new');
/** whether the Live split-pane is open on the selected tournament (folds the wide list away) */
const liveOpen = ref(false);
/** whether the folded tournament list drawer is open while Live is open */
const listDrawerOpen = ref(false);

watch(selected, () => {
  liveOpen.value = false;
  listDrawerOpen.value = false;
});

watch(liveOpen, (open) => {
  if (!open) listDrawerOpen.value = false;
});

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && listDrawerOpen.value) listDrawerOpen.value = false;
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

function openTournament(id: string): void {
  listDrawerOpen.value = false;
  void router.push(`/tournaments/${id}`);
}
/** a New pressed while the setup is open starts it over */
const fresh = ref(0);
const setupKey = computed(
  () => `${fresh.value}.${typeof route.query['from'] === 'string' ? route.query['from'] : ''}`,
);
const item = computed<Item | undefined>(() =>
  tournaments.items.find((i) => i.config.id === selected.value),
);

/** the list beside a tournament: by state, the archive left to the overview */
const GROUPS: [Group, string][] = [
  ['running', 'Running'],
  ['queued', 'Queued'],
  ['stopped', 'Stopped'],
  ['finished', 'Finished'],
];
/** the queued tournaments the list shows, in the queue's order; the overview shows them all */
const QUEUED_SHOWN = 10;
const listed = computed(() => {
  const now = Date.now();
  const shown = tournaments.items.filter(
    (i) => !archived(i, now) || i.config.id === selected.value,
  );
  const queued = tournaments.queue.filter((i) => groupOf(i) === 'queued');
  const queuedShown = queued.filter((i, k) => k < QUEUED_SHOWN || i.config.id === selected.value);
  return {
    groups: GROUPS.map(([g, name]) => ({
      g,
      name,
      count: g === 'queued' ? queued.length : undefined,
      items: g === 'queued' ? queuedShown : shown.filter((i) => groupOf(i) === g),
    })),
    queuedMore: queued.length > queuedShown.length ? queued.length : 0,
    archived: tournaments.items.length - shown.length,
  };
});

/** Pause all while a run in this tab plays; Resume all once every run it stopped has stopped */
const pauseAction = computed<'pause' | 'resume' | ''>(() => {
  if (tournaments.items.some((i) => !i.elsewhere && i.state.status === 'running')) return 'pause';
  const paused = tournaments.items.filter((i) => tournaments.paused.includes(i.config.id));
  if (paused.some((i) => i.state.status === 'stopping')) return '';
  return paused.some((i) => i.state.status === 'stopped' && i.ended !== 'done') ? 'resume' : '';
});
</script>

<template>
  <PageHeader title="Tourneys" sub="matches and tournaments in browser">
    <button
      v-if="pauseAction === 'pause'"
      class="btn"
      title="Stop every run in this tab; games in play finish. The queue waits."
      @click="tournaments.pauseAll()"
    >
      Pause all
    </button>
    <button
      v-else-if="pauseAction === 'resume'"
      class="btn"
      title="Resume the runs Pause all stopped"
      @click="tournaments.resumeAll()"
    >
      Resume all
    </button>
    <RouterLink to="/tournaments/leagues/new" class="btn">New league…</RouterLink>
    <RouterLink to="/tournaments/new" class="btn" @click="fresh++">New…</RouterLink>
  </PageHeader>
  <div v-if="tournaments.error" class="mb-3 text-bad">{{ tournaments.error }}</div>
  <div v-if="leagues.error" class="mb-3 text-bad">{{ leagues.error }}</div>

  <LeagueSetup v-if="leagueMode === 'new'" />
  <LeaguePage
    v-else-if="leagueMode === 'detail' && activeLeague"
    :key="activeLeague.config.id"
    :league="activeLeague"
  />
  <Panel v-else-if="leagueMode === 'detail'">
    <div class="px-3 py-3 text-dim">
      League not found.
      <RouterLink to="/tournaments" class="text-accent">Back to Tourneys</RouterLink>
    </div>
  </Panel>
  <TournamentOverview v-else-if="!selected" />
  <div
    v-else
    class="relative grid gap-3.5"
    :class="liveOpen ? '' : 'wide:grid-cols-[minmax(300px,380px)_1fr]'"
  >
    <!-- Folded list drawer overlay when Live is open on wide viewports -->
    <div
      v-if="liveOpen && listDrawerOpen"
      class="fixed inset-0 z-30 hidden wide:block"
      @click="listDrawerOpen = false"
    />
    <div
      :class="
        liveOpen
          ? listDrawerOpen
            ? 'absolute top-10 left-0 z-40 hidden max-h-[75dvh] w-80 overflow-auto rounded-md shadow-xl wide:block [&>section]:mb-0'
            : 'hidden'
          : 'hidden wide:block'
      "
    >
      <Panel>
        <template v-for="group in listed.groups" :key="group.g">
          <div
            v-if="group.items.length > 0"
            class="subhead border-b border-line bg-panel2 px-3 py-1 first:rounded-t-md"
          >
            {{ group.name }}
            <span class="num ml-1 font-normal text-faint">{{
              group.count ?? group.items.length
            }}</span>
          </div>
          <div
            v-for="i in group.items"
            :key="i.config.id"
            class="row px-3 py-2"
            :class="i.config.id === selected ? 'bg-selected' : ''"
            @click="openTournament(i.config.id)"
          >
            <div class="flex items-baseline gap-2">
              <span class="flex-1 truncate">{{ i.config.name }}</span>
              <span class="tag" :class="statusClass(statusText(i))">{{ statusText(i) }}</span>
            </div>
            <div class="num mt-0.5 flex gap-2 text-small text-dim">
              <span class="min-w-0 flex-1 truncate"
                >{{ formatShort(i.config.format) }} · {{ i.config.control }}</span
              >
              <span class="shrink-0">{{
                group.g === 'queued' ? plannedText(i) : progressShort(i)
              }}</span>
            </div>
            <ProgressBar
              v-if="group.g !== 'queued'"
              class="mt-1"
              :parts="[{ share: pct(i), tone: 'accent' }]"
            />
          </div>
          <RouterLink
            v-if="group.g === 'queued' && listed.queuedMore > 0"
            :to="{ path: '/tournaments', query: { show: 'queued' } }"
            class="block border-b border-row px-3 py-2 text-dense text-dim hover:text-text"
            >All {{ listed.queuedMore }} queued ›</RouterLink
          >
        </template>
        <RouterLink
          v-if="listed.archived > 0"
          :to="{ path: '/tournaments', query: { show: 'finished' } }"
          class="block px-3 py-2 text-dense text-dim hover:text-text"
          >Archive · {{ listed.archived }} ›</RouterLink
        >
        <div v-if="tournaments.items.length === 0" class="px-3 py-3 text-dim">None yet.</div>
      </Panel>
    </div>

    <TournamentSetup v-if="creating" :key="setupKey" />
    <TournamentPage
      v-else-if="item"
      :key="item.config.id"
      :item="item"
      v-model:live-open="liveOpen"
      :list-drawer-open="listDrawerOpen"
      @toggle-list="listDrawerOpen = !listDrawerOpen"
    />
  </div>
</template>
