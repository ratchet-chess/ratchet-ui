<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import Pager from '../components/Pager.vue';
import Panel from '../components/Panel.vue';
import ProgressBar from '../components/ProgressBar.vue';
import { useBooks } from '../stores/books.ts';
import { useLeagues } from '../stores/leagues.ts';
import { useTournaments, type Item } from '../stores/tournaments.ts';
import { clampPage, pageCount, pageOfIndex, slicePage } from '../ui/page.ts';
import { archived, groupOf, type Group } from './tourneys/overview.ts';
import LeaguePage from './tourneys/LeaguePage.vue';
import LeagueSetup from './tourneys/LeagueSetup.vue';
import NewRunMenu from './tourneys/NewRunMenu.vue';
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

/** a New pressed while the setup is open starts it over */
const fresh = ref(0);
const qStr = (k: string) => (typeof route.query[k] === 'string' ? route.query[k] : '');
const setupKey = computed(
  () => `${fresh.value}.${qStr('from')}.${qStr('kind')}.${qStr('template')}`,
);
const leagueSetupKey = computed(() => `${fresh.value}.${qStr('seedFrom')}`);
const item = computed<Item | undefined>(() =>
  tournaments.items.find((i) => i.config.id === selected.value),
);

/** the list beside a tournament: by state, paginated per group, the archive left to the overview */
const GROUPS: [Group, string][] = [
  ['running', 'Running'],
  ['queued', 'Queued'],
  ['stopped', 'Stopped'],
  ['finished', 'Finished'],
];
const SIDEBAR_PAGE = 10;
const groupPage = reactive<Record<Group, number>>({
  running: 0,
  queued: 0,
  stopped: 0,
  finished: 0,
});
const sidebarGroups = computed(() => {
  const now = Date.now();
  const shown = tournaments.items.filter(
    (i) => !archived(i, now) || i.config.id === selected.value,
  );
  const queued = tournaments.queue.filter((i) => groupOf(i) === 'queued');
  const byGroup: Record<Group, Item[]> = {
    running: shown.filter((i) => groupOf(i) === 'running'),
    queued,
    stopped: shown.filter((i) => groupOf(i) === 'stopped'),
    finished: shown.filter((i) => groupOf(i) === 'finished'),
  };
  return { byGroup, archived: tournaments.items.length - shown.length };
});

/** keep the selected tournament visible on navigation or group change, without snapping back while paging */
let syncedId = '';
let syncedGroup: Group | '' = '';
watch(
  [selected, sidebarGroups],
  ([id, { byGroup }]) => {
    for (const [g] of GROUPS) {
      groupPage[g] = clampPage(groupPage[g], pageCount(byGroup[g].length, SIDEBAR_PAGE));
    }
    if (!id) {
      syncedId = '';
      syncedGroup = '';
      return;
    }
    for (const [g] of GROUPS) {
      const idx = byGroup[g].findIndex((i) => i.config.id === id);
      if (idx >= 0) {
        if (id !== syncedId || g !== syncedGroup) {
          groupPage[g] = pageOfIndex(idx, SIDEBAR_PAGE);
          syncedId = id;
          syncedGroup = g;
        }
        return;
      }
    }
    syncedId = '';
    syncedGroup = '';
  },
  { immediate: true },
);

const listed = computed(() => ({
  groups: GROUPS.map(([g, name]) => {
    const all = sidebarGroups.value.byGroup[g];
    const pages = pageCount(all.length, SIDEBAR_PAGE);
    const page = clampPage(groupPage[g], pages);
    return {
      g,
      name,
      total: all.length,
      pages,
      page,
      items: slicePage(all, page, SIDEBAR_PAGE),
    };
  }),
  archived: sidebarGroups.value.archived,
}));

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
    <NewRunMenu @new-default="fresh++" />
  </PageHeader>
  <div v-if="tournaments.error" class="mb-3 text-bad">{{ tournaments.error }}</div>
  <div v-if="leagues.error" class="mb-3 text-bad">{{ leagues.error }}</div>

  <LeagueSetup v-if="leagueMode === 'new'" :key="leagueSetupKey" />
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
    :class="liveOpen ? '' : '@split/main:grid-cols-[minmax(300px,380px)_1fr]'"
  >
    <!-- Folded list drawer overlay when Live is open on a wide page -->
    <div
      v-if="liveOpen && listDrawerOpen"
      class="fixed inset-0 z-30 hidden @split/main:block"
      @click="listDrawerOpen = false"
    />
    <div
      :class="
        liveOpen
          ? listDrawerOpen
            ? 'absolute top-10 left-0 z-40 hidden max-h-[75dvh] w-80 overflow-auto rounded-md shadow-xl @split/main:block [&>section]:mb-0'
            : 'hidden'
          : 'hidden @split/main:block'
      "
    >
      <Panel>
        <template v-for="group in listed.groups" :key="group.g">
          <div
            v-if="group.total > 0"
            class="subhead flex items-center gap-2 border-b border-line bg-panel2 px-3 py-1 first:rounded-t-md"
          >
            <span>{{ group.name }}</span>
            <span class="num font-normal text-faint">{{ group.total }}</span>
            <Pager
              v-if="group.pages > 1"
              :model-value="group.page"
              :pages="group.pages"
              jump
              class="ml-auto font-normal"
              @update:model-value="groupPage[group.g] = $event"
            />
          </div>
          <RouterLink
            v-for="i in group.items"
            :key="i.config.id"
            :to="`/tournaments/${i.config.id}`"
            class="row block px-3 py-2"
            :class="i.config.id === selected ? 'bg-selected' : ''"
            @click="listDrawerOpen = false"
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
          </RouterLink>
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
    <Panel v-else>
      <div class="px-3 py-3 text-dim">
        Tournament not found.
        <RouterLink to="/tournaments" class="text-accent">Back to Tourneys</RouterLink>
      </div>
    </Panel>
  </div>
</template>
