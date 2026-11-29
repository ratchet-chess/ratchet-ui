<script setup lang="ts">
/**
 * One match's or tournament's page: its statistics, standings, setup, abnormal endings, bracket and
 * games; for a queued one, its place in the queue and its field.
 */
import { List } from '@lucide/vue';
import type { Color } from 'chessops/types';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import MatchCards from '../../components/MatchCards.vue';
import PentaCounts from '../../components/PentaCounts.vue';
import Segmented from '../../components/Segmented.vue';
import StatCard from '../../components/StatCard.vue';
import Tabs from '../../components/Tabs.vue';
import { bracket, multiElimTable, placementStatus } from '../../match/director.ts';
import { analyzeDrift, driftLines } from '../../match/drift.ts';
import { BYE, gameNumber, gamesPerPair, plannedGames } from '../../match/format.ts';
import { matchText, score, standingsText, TIEBREAK_NAMES, tiebreaks } from '../../match/report.ts';
import { matchSeries } from '../../match/series.ts';
import { problemOf } from '../../match/referee.ts';
import { pointsOf, type GameRecord, type PairRecord } from '../../match/summary.ts';
import { useGames } from '../../stores/games.ts';
import { collectionOf, useTournaments, type Item } from '../../stores/tournaments.ts';
import BundleExportModal from './BundleExportModal.vue';
import LiveBoardCard from './LiveBoardCard.vue';
import LiveFocusBoard from './LiveFocusBoard.vue';
import LiveFocusPanel from './LiveFocusPanel.vue';
import MatchChart, { type ChartPoint } from './MatchChart.vue';
import { endsText, problemsLine, queuePlace } from './overview.ts';
import { count, sentence, signed, thousands, whenText } from '../../ui/format.ts';
import { clampPage, pageCount, pageOffset, remapPage, slicePage } from '../../ui/page.ts';
import { formatText, label, progress, roundName, statusClass, statusText } from './show.ts';
import { useLiveGames } from './useLiveGames.ts';

// ── state, clock, and navigation ───────────────────────────────────────────
const props = withDefaults(
  defineProps<{
    item: Item;
    /** wide-viewport split-pane state synced with TournamentsView so the list folds away */
    liveOpen?: boolean;
    /** whether the folded tournament list drawer is currently open */
    listDrawerOpen?: boolean;
  }>(),
  { liveOpen: false, listDrawerOpen: false },
);
const emit = defineEmits<{
  'update:liveOpen': [value: boolean];
  'toggle-list': [];
}>();
const tournaments = useTournaments();
const router = useRouter();

/** stays in lockstep with Tailwind's `wide:` breakpoint (1100 px) */
const WIDE_QUERY = '(min-width: 1100px)';
const isWide = ref(typeof window !== 'undefined' ? window.matchMedia(WIDE_QUERY).matches : true);
let mql: MediaQueryList | undefined;
const onWideChange = (e: MediaQueryListEvent) => {
  isWide.value = e.matches;
};

/** the clock the end estimate reads, moved on every few seconds */
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
onMounted(() => {
  ticker = setInterval(() => (now.value = Date.now()), 10_000);
  if (typeof window !== 'undefined') {
    mql = window.matchMedia(WIDE_QUERY);
    isWide.value = mql.matches;
    mql.addEventListener('change', onWideChange);
  }
});
onBeforeUnmount(() => {
  clearInterval(ticker);
  clearTimeout(noticeTimer);
  mql?.removeEventListener('change', onWideChange);
});

/** a knockout's bracket, round by round */
const bracketRounds = computed(() => {
  const i = props.item;
  if (i.config.format.kind !== 'knockout') return [];
  return bracket(i.config.entrants.length, i.config.format.pairs, i.state.pairs, i.state.games);
});
/** per-candidate state for a placement tournament */
const placementRows = computed(() => {
  const i = props.item;
  if (i.config.format.kind !== 'placement') return [];
  return placementStatus(i.config.format, i.config.entrants.length, i.state.pairs, i.state.games);
});
/** loss-bucket standings for a multi-elim qualifier */
const multiElim = computed(() => {
  const i = props.item;
  if (i.config.format.kind !== 'multielim') return null;
  const f = i.config.format;
  return multiElimTable(
    i.config.entrants.length,
    f.pairs,
    f.losses,
    f.maxRounds,
    i.state.pairs,
    i.state.games,
  );
});
const standingByEntrant = computed(
  () => new Map(props.item.state.summary.standings.map((r) => [r.entrant, r])),
);
/** a tournament this tab may play on or delete: not done, and not played by a tab */
const idle = (i: Item) => !tournaments.running(i.config.id) && !i.elsewhere;

/** where a queued tournament stands in the queue; null once it runs */
const queued = computed(() =>
  props.item.queued !== null && statusText(props.item) === 'Queued'
    ? queuePlace(props.item, tournaments.items, tournaments.paused.length > 0)
    : null,
);

async function remove(i: Item): Promise<void> {
  const ask = queued.value
    ? `Remove “${i.config.name}” from the queue? It has no games.`
    : `Delete “${i.config.name}”? Its games stay in Games.`;
  if (!confirm(ask)) return;
  try {
    await tournaments.remove(i.config.id);
    await router.push('/tournaments');
  } catch (e) {
    i.state.error = `Delete failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** games an opening gives in this tournament */
const per = computed(() => gamesPerPair(props.item.config.format, props.item.config.paired));
/** a game's number in its tournament, as its PGN Round tag ends */
const number = (g: { pair: number; game: number }) => gameNumber(g.pair, g.game, per.value);
/** the last games to finish, by number, newest first */
const recent = computed(() =>
  props.item.state.games.slice(-12).toSorted((a, b) => number(b) - number(a)),
);
const pairOf = computed(() => new Map(props.item.state.pairs.map((p) => [p.pair, p])));
/** opens a finished game in Games, found there by its PGN Round tag */
function openGame(g: GameRecord): void {
  const round = (pairOf.value.get(g.pair)?.round ?? 0) + 1;
  void router.push({
    path: `/games/${collectionOf(props.item.config.id)}`,
    query: { round: `${round}.${number(g)}` },
  });
}

const games = useGames();
async function exportPgn(): Promise<void> {
  const id = collectionOf(props.item.config.id);
  await games.load();
  if (!games.list.some((c) => c.id === id && c.games > 0)) {
    tell('No PGN: collection was deleted from Games');
    return;
  }
  await games.download(id, props.item.config.name);
}

// ── setup and health ───────────────────────────────────────────────────────
const setupRows = computed<[string, string][]>(() => {
  const i = props.item;
  const c = i.config;
  const rows: [string, string][] = [
    ['Format', formatText(c.format, c.paired)],
    ['Control', c.control],
    ['Book', c.book || 'Start position'],
    [
      'Adjudication',
      c.adjudication ? (c.adjudication.resign ? 'Draw and resign' : 'Draw') : 'None',
    ],
    ['Concurrent', String(c.concurrency)],
    ['Games', progress(i)],
    ['Created', whenText(c.created, now.value)],
  ];
  const ends = endsText(i, Math.max(now.value, Date.now()));
  if (ends) rows.push(['Ends', ends]);
  else if (i.endedAt && statusText(i) !== 'Running')
    rows.push([i.ended === 'done' ? 'Ended' : 'Stopped', whenText(i.endedAt, now.value)]);
  return rows;
});

const HEALTH_PAGE = 40;
const healthPage = ref(0);
/** the games that ended abnormally, newest first */
const faulted = computed(() =>
  props.item.state.games
    .filter((g) => problemOf(g.reason) !== null)
    .toSorted((a, b) => number(b) - number(a)),
);
const healthPages = computed(() => Math.max(1, Math.ceil(faulted.value.length / HEALTH_PAGE)));
watch(healthPages, (p) => {
  if (healthPage.value >= p) healthPage.value = p - 1;
});
const healthRows = computed(() => {
  const page = Math.min(healthPage.value, healthPages.value - 1);
  return faulted.value.slice(page * HEALTH_PAGE, (page + 1) * HEALTH_PAGE);
});
const drift = computed(() =>
  analyzeDrift(props.item.config.control, props.item.state.games, props.item.config.paired),
);
const driftWarnings = computed(() => driftLines(drift.value, (idx) => label(props.item, idx)));
const healthNote = computed(() =>
  [problemsLine(props.item.state.games), driftWarnings.value.length > 0 ? 'speed drift' : '']
    .filter(Boolean)
    .join(' · '),
);

// ── statistics over the pairs ──────────────────────────────────────────────
const series = computed(() => {
  const f = props.item.config.format;
  return f.kind === 'match'
    ? matchSeries(props.item.state.games, f.sprt, 200, props.item.config.paired)
    : [];
});
const llrPoints = computed<ChartPoint[]>(() =>
  series.value.flatMap((p) => (p.llr === null ? [] : [{ pairs: p.pairs, value: p.llr }])),
);
const eloPoints = computed<ChartPoint[]>(() =>
  series.value.map((p) => ({
    pairs: p.pairs,
    value: p.elo.value,
    ci: p.elo.ci,
    note: `nElo ${signed(p.nelo.value)}`,
  })),
);

// ── standings, pagination, and crosstable ──────────────────────────────────
const TABLE_SIZES = [10, 25, 0] as const;
const tablePage = ref(0);
const tableSize = ref<number>(10);
const mainListCount = computed(() => {
  if (queued.value) return props.item.config.entrants.length;
  if (props.item.config.format.kind === 'placement') return placementRows.value.length;
  if (props.item.config.format.kind === 'multielim') return multiElim.value?.rows.length ?? 0;
  return props.item.state.summary.standings.length;
});
const tablePages = computed(() => pageCount(mainListCount.value, tableSize.value));
const tableOffset = computed(() =>
  pageOffset(mainListCount.value, tablePage.value, tableSize.value),
);
watch(tableSize, (next, prev) => {
  tablePage.value = remapPage(tablePage.value, prev, next);
});
watch(tablePages, (p) => {
  tablePage.value = clampPage(tablePage.value, p);
});
watch(
  () => Boolean(queued.value),
  () => {
    tablePage.value = 0;
  },
);
const pagedEntrants = computed(() =>
  slicePage(props.item.config.entrants, tablePage.value, tableSize.value),
);
const pagedPlacement = computed(() =>
  slicePage(placementRows.value, tablePage.value, tableSize.value),
);
const pagedMultiElim = computed(() =>
  slicePage(multiElim.value?.rows ?? [], tablePage.value, tableSize.value),
);
const pagedStandings = computed(() =>
  slicePage(props.item.state.summary.standings, tablePage.value, tableSize.value),
);

const breaks = computed(() => tiebreaks(props.item.config.format));
const TIEBREAK_HELP = {
  buchholz:
    'Buchholz: the points of the opponents met, once per game. It breaks a tie on points first in a Swiss.',
  sb: 'Sonneborn-Berger: for each opponent, the points scored against it times its points. It breaks a tie on points.',
} as const;
const isSwiss = computed(() => props.item.config.format.kind === 'swiss');
/** the crosstable's rows and columns, in standings order, so its numbers are the standings' */
const crossOrder = computed(() => props.item.state.summary.standings.map((r) => r.entrant));

// ── the schedule ───────────────────────────────────────────────────────────
const SCHEDULE_PAGE = 40;
const scheduleOpen = ref(false);
const schedulePage = ref(0);
/** the issued pairs, newest first */
const issued = computed(() => props.item.state.pairs.toReversed());
const schedulePages = computed(() => Math.max(1, Math.ceil(issued.value.length / SCHEDULE_PAGE)));
watch(schedulePages, (p) => {
  if (schedulePage.value >= p) schedulePage.value = p - 1;
});
const scheduleRows = computed(() => {
  const page = Math.min(schedulePage.value, schedulePages.value - 1);
  return issued.value.slice(page * SCHEDULE_PAGE, (page + 1) * SCHEDULE_PAGE);
});
/** pairs a fixed schedule has yet to issue; null where the director pairs from results */
const unissued = computed(() => {
  const f = props.item.config.format;
  if (
    f.kind === 'swiss' ||
    f.kind === 'knockout' ||
    f.kind === 'placement' ||
    f.kind === 'multielim'
  )
    return null;
  const total =
    plannedGames(f, props.item.config.entrants.length, props.item.config.paired) / per.value;
  return Math.max(0, total - props.item.state.pairs.length);
});
const gamesByPair = computed(() => {
  const m = new Map<number, GameRecord[]>();
  for (const g of props.item.state.games) m.set(g.pair, [...(m.get(g.pair) ?? []), g]);
  return m;
});
/** points as a reader writes them: ½ for a half */
const halves = (p: number) => `${Math.floor(p) || (p % 1 ? '' : '0')}${p % 1 ? '½' : ''}`;
/** what became of a pair: its score in the order it is listed, and whether it plays or waits */
function pairState(p: PairRecord): string {
  if (p.b === BYE) return 'bye';
  const done = gamesByPair.value.get(p.pair) ?? [];
  const playing = props.item.state.live.some((g) => g.pair === p.pair);
  if (done.length === 0) return playing ? 'playing' : 'waiting';
  const a = done.reduce((t, g) => t + pointsOf(g.result, g.white === p.a), 0);
  const result = `${halves(a)}–${halves(done.length - a)}`;
  return playing ? `${result}, playing` : result;
}
/** a match gives every pair its own round, so only the other formats group by round */
const byRound = computed(() => props.item.config.format.kind !== 'match');

// ── live view (B1 wide split-pane, B2 narrow tabs) ─────────────────────────
const LIVE_MODE_OPTIONS = [
  { value: 'mosaic', label: 'Mosaic' },
  { value: 'one', label: 'One game' },
] as const;

const narrowTab = ref<'overview' | 'live'>('overview');
const wideLiveMode = ref<'mosaic' | 'one'>('mosaic');
const narrowLiveMode = ref<'mosaic' | 'one'>('mosaic');
const showMosaicDetails = ref(false);
const viewingPly = ref<number | null>(null);
const focusOrientation = ref<Color>('white');
const showPvArrows = ref(true);

const liveMounted = computed(() => (isWide.value ? props.liveOpen : narrowTab.value === 'live'));
const live = useLiveGames(
  () => props.item.config.id,
  () => liveMounted.value,
);

const canLive = computed(
  () =>
    !queued.value &&
    (tournaments.running(props.item.config.id) ||
      props.item.state.live.length > 0 ||
      live.focused.value !== null),
);
const liveCount = computed(() =>
  liveMounted.value ? live.active.value.length : props.item.state.live.length,
);
const narrowTabs = computed(
  () =>
    [
      { key: 'overview', name: 'Overview' },
      { key: 'live', name: 'Live', count: liveCount.value },
    ] as const,
);

watch(live.selectedKey, () => {
  viewingPly.value = null;
});

watch(canLive, (avail) => {
  if (!avail) {
    if (props.liveOpen) emit('update:liveOpen', false);
    narrowTab.value = 'overview';
  }
});

function openLive(key?: string): void {
  if (key) live.select(key);
  if (isWide.value) {
    emit('update:liveOpen', true);
  } else {
    narrowTab.value = 'live';
    if (key) narrowLiveMode.value = 'one';
  }
}

function toggleWideLive(): void {
  if (props.liveOpen) {
    if (!tournaments.running(props.item.config.id)) live.clearFinished();
    emit('update:liveOpen', false);
  } else {
    emit('update:liveOpen', true);
  }
}

function selectMosaicCard(key: string): void {
  live.select(key);
  if (!isWide.value) narrowLiveMode.value = 'one';
}

// ── copy as text ───────────────────────────────────────────────────────────
/** what Copy or PGN did, shown for a moment beside the buttons */
const notice = ref('');
const bundleOpen = ref(false);
function tell(text: string): void {
  notice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = ''), 4000);
}
async function copy(): Promise<void> {
  const i = props.item;
  const setup = `${formatText(i.config.format, i.config.paired)} · ${i.config.control} · ${i.config.book || 'start position'}`;
  const names = i.config.entrants.map((_, n) => label(i, n));
  const text = i.state.summary.match
    ? matchText(i.config.name, setup, i.state.summary.match)
    : standingsText(
        `${i.config.name}: ${setup}`,
        i.config.format,
        i.state.summary.standings,
        names,
        `${progress(i)} games`,
      );
  try {
    await navigator.clipboard.writeText(text);
    tell('copied');
  } catch (e) {
    tell(`not copied: ${e instanceof Error ? e.message : String(e)}`);
  }
}
</script>

<template>
  <div class="@container">
    <RouterLink to="/tournaments" class="mb-2 inline-block text-dense text-accent wide:hidden"
      >‹ Tourneys</RouterLink
    >
    <!-- ── header and actions ─────────────────────────────────────────── -->
    <div class="mb-2 flex flex-wrap items-baseline gap-2">
      <button
        v-if="isWide && liveOpen"
        type="button"
        class="btn-sm self-center"
        :class="listDrawerOpen ? 'border-accent bg-chosen text-text' : ''"
        title="Show tournament list"
        @click="emit('toggle-list')"
      >
        <List :size="13" />
        List
      </button>
      <h2 class="text-title font-semibold">{{ item.config.name }}</h2>
      <span class="tag" :class="statusClass(statusText(item))">{{ statusText(item) }}</span>
      <RouterLink
        v-if="item.config.league"
        :to="`/tournaments/leagues/${item.config.league.id}`"
        class="tag tone-accent hover:underline"
      >
        League · S{{ item.config.league.season }}
      </RouterLink>
      <span class="flex-1" />
      <span v-if="notice" class="text-dense text-dim">{{ notice }}</span>
      <button
        v-if="isWide && canLive"
        type="button"
        class="btn"
        :class="liveOpen ? 'border-accent bg-chosen text-text' : ''"
        title="Show or hide live games beside overview"
        @click="toggleWideLive"
      >
        Live
        <span class="tag tone-accent">{{ liveCount }}</span>
      </button>
      <template v-if="queued">
        <button
          class="btn"
          title="Start now, beside what runs"
          @click="tournaments.startNow(item.config.id)"
        >
          Start now
        </button>
        <button class="btn" @click="remove(item)">Remove</button>
      </template>
      <template v-else-if="tournaments.running(item.config.id)">
        <button
          class="btn"
          :disabled="item.state.status !== 'running'"
          @click="tournaments.stop(item.config.id, false)"
        >
          Finish active games
        </button>
        <button class="btn" @click="tournaments.stop(item.config.id, true)">Stop now</button>
      </template>
      <template v-else-if="idle(item)">
        <button
          v-if="item.ended !== 'done'"
          class="btn"
          title="Resume unfinished pairs, then remaining games"
          @click="tournaments.resume(item.config.id)"
        >
          Resume
        </button>
        <button class="btn" @click="remove(item)">Delete</button>
      </template>
      <RouterLink v-if="!queued" :to="`/games/${collectionOf(item.config.id)}`" class="btn"
        >Games</RouterLink
      >
      <RouterLink
        v-if="
          item.ended === 'done' &&
          item.state.games.length > 0 &&
          (item.config.format.kind === 'multielim' || item.config.format.kind === 'swiss')
        "
        :to="{ path: '/tournaments/leagues/new', query: { seedFrom: item.config.id } }"
        class="btn-primary"
        title="Create a League seeded from this tournament's results"
        >Seed league…</RouterLink
      >
      <RouterLink
        :to="{ path: '/tournaments/new', query: { from: item.config.id } }"
        class="btn"
        title="Clone settings into a new setup"
        >Clone</RouterLink
      >
      <button
        v-if="!queued"
        class="btn"
        title="Download played games as PGN"
        :disabled="item.state.games.length === 0"
        @click="exportPgn"
      >
        PGN
      </button>
      <button
        v-if="!queued"
        class="btn"
        title="Export Model C submission bundle (.zip)"
        :disabled="item.state.games.length === 0"
        @click="bundleOpen = true"
      >
        Bundle
      </button>
      <button
        v-if="!queued"
        class="btn"
        :title="
          item.state.summary.match
            ? 'Copy stats as text (OpenBench format)'
            : 'Copy standings as text'
        "
        @click="copy"
      >
        Copy
      </button>
    </div>
    <div v-if="item.state.error" class="mb-3 text-bad">{{ item.state.error }}</div>
    <BundleExportModal v-if="bundleOpen" :item="item" @close="bundleOpen = false" />

    <!-- ── narrow viewport Overview / Live tabs (B2) ──────────────────── -->
    <Tabs
      v-if="!isWide && canLive"
      v-model="narrowTab"
      :tabs="narrowTabs"
      class="border-b border-line pb-1.5"
    />

    <!-- ── queue details ──────────────────────────────────────────────── -->
    <template v-if="queued">
      <Panel title="Queue">
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-1 px-3 py-2.5 text-dense">
          <dt class="text-dim">Place</dt>
          <dd class="num">{{ queued.place }} of {{ queued.of }}</dd>
          <dt class="text-dim">Starts</dt>
          <dd>{{ queued.starts }}</dd>
          <dt class="text-dim">Queued</dt>
          <dd class="num">{{ whenText(item.config.created, now) }}</dd>
        </dl>
      </Panel>
      <Panel title="Engines" :note="count(item.config.entrants.length)">
        <template #actions>
          <Pager
            v-model="tablePage"
            v-model:size="tableSize"
            :pages="tablePages"
            :sizes="TABLE_SIZES"
            :total="mainListCount"
            jump
          />
        </template>
        <ol class="num columns-2 gap-6 px-3 py-2 text-dense @3xl:columns-3">
          <li v-for="(_, n) in pagedEntrants" :key="tableOffset + n">
            <span class="text-faint">{{ tableOffset + n + 1 }}</span>
            {{ label(item, tableOffset + n) }}
          </li>
        </ol>
      </Panel>
      <Panel title="Setup">
        <dl
          class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-1 px-3 py-2.5 text-dense @3xl:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] @6xl:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
        >
          <template v-for="[k, v] in setupRows" :key="k">
            <dt class="text-dim">{{ k }}</dt>
            <dd class="num truncate" :title="v">{{ v }}</dd>
          </template>
        </dl>
      </Panel>
      <div class="text-dense text-dim">Standings, schedule and games appear once it starts.</div>
    </template>

    <!-- ── main workspace: B1 wide split-pane or B2 narrow tabs ───────── -->
    <div
      v-else
      :class="
        isWide && liveOpen
          ? 'grid items-start gap-3.5 grid-cols-[minmax(320px,44%)_minmax(0,1fr)]'
          : ''
      "
    >
      <!-- ── B1 wide left pane: Live mosaic or One game ───────────────── -->
      <div v-if="isWide && liveOpen" class="min-w-0">
        <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="subhead">Live</span>
            <span class="tag tone-accent">{{ live.active.value.length }}</span>
            <Segmented v-model="wideLiveMode" :options="LIVE_MODE_OPTIONS" size="sm" />
          </div>
          <label
            v-if="wideLiveMode === 'mosaic'"
            class="flex cursor-pointer items-center gap-1 text-small text-dim select-none"
          >
            <input v-model="showMosaicDetails" type="checkbox" class="accent-accent" />
            <span>Details</span>
          </label>
        </div>

        <template v-if="wideLiveMode === 'mosaic'">
          <div
            v-if="live.active.value.length > 0"
            class="grid gap-2.5"
            :class="
              live.active.value.length <= 2
                ? 'grid-cols-1'
                : 'grid-cols-[repeat(auto-fill,minmax(195px,1fr))]'
            "
          >
            <LiveBoardCard
              v-for="snap in live.active.value"
              :key="snap.key"
              :snapshot="snap"
              :game-no="number(snap)"
              :white-name="label(item, snap.white)"
              :black-name="label(item, snap.black)"
              :selected="snap.key === live.selectedKey.value"
              :details="showMosaicDetails"
              @select="selectMosaicCard"
            />
          </div>
          <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
            No games currently in play.
          </div>
        </template>

        <template v-else>
          <div v-if="live.active.value.length > 1" class="mb-2 flex gap-1.5 overflow-x-auto pb-1">
            <button
              v-for="snap in live.active.value"
              :key="snap.key"
              type="button"
              class="btn-sm num shrink-0"
              :class="
                snap.key === live.selectedKey.value
                  ? 'border-accent bg-chosen font-medium text-text'
                  : ''
              "
              @click="live.select(snap.key)"
            >
              #{{ number(snap) }} · {{ snap.plies }}p
            </button>
          </div>
          <LiveFocusBoard
            v-if="live.focused.value"
            :snapshot="live.focused.value"
            :white-name="label(item, live.focused.value.white)"
            :black-name="label(item, live.focused.value.black)"
            :control-label="item.config.control"
            v-model:viewing-ply="viewingPly"
            v-model:orientation="focusOrientation"
            v-model:show-pv-arrows="showPvArrows"
            v-model:pinned="live.pinned.value"
            :show-toggles="false"
            :has-other-live="live.active.value.some((g) => g.key !== live.focused.value?.key)"
            @next-live="live.nextLive()"
          />
          <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
            No game selected.
          </div>
        </template>
      </div>

      <!-- ── B2 narrow Live tab: Mosaic or full One game ──────────────── -->
      <div v-if="!isWide && narrowTab === 'live'" class="min-w-0">
        <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="subhead">Live</span>
            <span class="tag tone-accent">{{ live.active.value.length }}</span>
            <Segmented v-model="narrowLiveMode" :options="LIVE_MODE_OPTIONS" size="sm" />
          </div>
          <label
            v-if="narrowLiveMode === 'mosaic'"
            class="flex cursor-pointer items-center gap-1 text-small text-dim select-none"
          >
            <input v-model="showMosaicDetails" type="checkbox" class="accent-accent" />
            <span>Details</span>
          </label>
        </div>

        <template v-if="narrowLiveMode === 'mosaic'">
          <div
            v-if="live.active.value.length > 0"
            class="grid grid-cols-[repeat(auto-fill,minmax(175px,1fr))] gap-2.5"
          >
            <LiveBoardCard
              v-for="snap in live.active.value"
              :key="snap.key"
              :snapshot="snap"
              :game-no="number(snap)"
              :white-name="label(item, snap.white)"
              :black-name="label(item, snap.black)"
              :selected="snap.key === live.selectedKey.value"
              :details="showMosaicDetails"
              @select="selectMosaicCard"
            />
          </div>
          <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
            No games currently in play.
          </div>
        </template>

        <template v-else>
          <div v-if="live.active.value.length > 1" class="mb-2 flex gap-1.5 overflow-x-auto pb-1">
            <button
              v-for="snap in live.active.value"
              :key="snap.key"
              type="button"
              class="btn-sm num shrink-0"
              :class="
                snap.key === live.selectedKey.value
                  ? 'border-accent bg-chosen font-medium text-text'
                  : ''
              "
              @click="live.select(snap.key)"
            >
              #{{ number(snap) }} · {{ snap.plies }}p
            </button>
          </div>
          <LiveFocusPanel
            v-if="live.focused.value"
            layout="full"
            :snapshot="live.focused.value"
            :game-no="number(live.focused.value)"
            :white-name="label(item, live.focused.value.white)"
            :black-name="label(item, live.focused.value.black)"
            :control-label="item.config.control"
            v-model:viewing-ply="viewingPly"
            v-model:orientation="focusOrientation"
            v-model:show-pv-arrows="showPvArrows"
            v-model:pinned="live.pinned.value"
            :has-other-live="live.active.value.some((g) => g.key !== live.focused.value?.key)"
            @next-live="live.nextLive()"
          />
          <div v-else class="rounded-md border border-line bg-panel px-3 py-4 text-dense text-dim">
            No game selected.
          </div>
        </template>
      </div>

      <!-- ── Overview column (always visible on wide, Overview tab on narrow) -->
      <div v-if="isWide || narrowTab === 'overview'" class="min-w-0">
        <!-- ── match statistics and charts ────────────────────────────────── -->
        <template v-if="item.state.summary.match">
          <MatchCards
            :llr="
              item.state.summary.match.llr !== null && item.state.summary.match.bounds
                ? {
                    value: item.state.summary.match.llr,
                    lower: item.state.summary.match.bounds.lower,
                    upper: item.state.summary.match.bounds.upper,
                  }
                : null
            "
            :nelo="item.state.summary.match.nelo"
            :elo="item.state.summary.match.elo"
            :los="item.state.summary.match.los"
          >
            <StatCard :label="per === 2 ? 'W D L · pairs' : 'W D L'">
              <template v-if="per === 2" #help>
                <HelpTip side="left"
                  >The tested engine's wins, draws and losses; under them the pairs by their score
                  from its side, 0, ½, 1, 1½ and 2 points (pentanomial).</HelpTip
                >
              </template>
              <span class="text-title">{{
                item.state.summary.match.wdl.map(count).join(' ')
              }}</span>
              <template v-if="item.state.summary.match.model === 'pentanomial'" #sub>
                <PentaCounts :counts="item.state.summary.match.ptnml" />
              </template>
            </StatCard>
          </MatchCards>
          <Panel
            v-if="eloPoints.length >= 2"
            :title="per === 2 ? 'Over pairs' : 'Over games'"
            note="hover for values"
          >
            <div class="grid gap-4 px-3 py-2.5 @3xl:grid-cols-2">
              <MatchChart
                v-if="llrPoints.length >= 2 && item.state.summary.match.bounds"
                title="LLR"
                :unit="per === 2 ? 'pairs' : 'games'"
                :points="llrPoints"
                :bounds="item.state.summary.match.bounds"
                :digits="2"
              />
              <MatchChart
                title="Elo, with its 95% interval"
                :unit="per === 2 ? 'pairs' : 'games'"
                :points="eloPoints"
              />
            </div>
          </Panel>
        </template>

        <!-- ── placement results ─────────────────────────────────────────── -->
        <Panel
          v-else-if="item.config.format.kind === 'placement'"
          title="Placement"
          :note="`${placementRows.filter((c) => c.phase === 'done').length}/${placementRows.length} placed · ${item.config.format.rungElos.length} rungs`"
        >
          <template #actions>
            <Pager
              v-model="tablePage"
              v-model:size="tableSize"
              :pages="tablePages"
              :sizes="TABLE_SIZES"
              :total="mainListCount"
              jump
            />
          </template>
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-dense">
              <thead>
                <tr class="text-left text-small text-dim">
                  <th class="th">candidate</th>
                  <th class="th">phase</th>
                  <th class="th text-right">Elo</th>
                  <th class="th text-right">games</th>
                  <th class="th text-right">score</th>
                  <th class="th">probes</th>
                  <th class="th">settling</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="c in pagedPlacement"
                  :key="c.entrant"
                  class="border-b border-row last:border-0"
                >
                  <td class="max-w-44 truncate px-2 py-1" :title="label(item, c.entrant)">
                    {{ label(item, c.entrant) }}
                  </td>
                  <td class="px-2 py-1 whitespace-nowrap">
                    <span
                      class="tag"
                      :class="
                        c.phase === 'done'
                          ? 'tone-good'
                          : c.phase === 'settling'
                            ? 'tone-accent'
                            : 'tone-dim'
                      "
                      >{{ sentence(c.phase) }}</span
                    >
                  </td>
                  <td class="num px-2 py-1 text-right whitespace-nowrap">
                    <template v-if="c.estimate !== null">
                      {{ c.bound === 'floor' ? '>' : c.bound === 'ceiling' ? '<' : ''
                      }}{{ count(Math.round(c.estimate)) }}
                    </template>
                    <template v-else>—</template>
                  </td>
                  <td class="num px-2 py-1 text-right whitespace-nowrap">{{ c.games }}</td>
                  <td class="num px-2 py-1 text-right whitespace-nowrap">
                    {{ c.games > 0 ? `${((100 * c.points) / c.games).toFixed(1)}%` : '—' }}
                  </td>
                  <td class="num px-2 py-1 text-small text-dim">
                    <template v-if="c.probes.length > 0">
                      {{
                        c.probes
                          .map((pr) => `${count(pr.rungElo)} (${halves(pr.points)}/${pr.done * 2})`)
                          .join(' → ')
                      }}
                    </template>
                    <template v-else>—</template>
                  </td>
                  <td class="num px-2 py-1 text-small text-dim">
                    <template v-if="c.settling.length > 0">
                      {{
                        c.settling
                          .map((s) => `${count(s.rungElo)} ${halves(s.points)}/${s.done * 2}`)
                          .join(' · ')
                      }}
                    </template>
                    <template v-else>—</template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>

        <!-- ── multi-elim qualifier standings ────────────────────────────── -->
        <Panel
          v-else-if="item.config.format.kind === 'multielim' && multiElim"
          title="Multi-elim"
          :note="
            multiElim.done
              ? `${multiElim.activeCount} survived · ${multiElim.rows.length - multiElim.activeCount} out`
              : `Round ${multiElim.round + 1} · ${multiElim.activeCount} active · ${multiElim.rows.length - multiElim.activeCount} out`
          "
        >
          <template #actions>
            <Pager
              v-model="tablePage"
              v-model:size="tableSize"
              :pages="tablePages"
              :sizes="TABLE_SIZES"
              :total="mainListCount"
              jump
            />
          </template>
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-dense">
              <thead>
                <tr class="text-left text-small text-dim">
                  <th class="th">#</th>
                  <th class="th">engine</th>
                  <th class="th">status</th>
                  <th class="th text-right">match W–L</th>
                  <th class="th text-right">games</th>
                  <th class="th text-right">points</th>
                  <th class="th text-right">score</th>
                  <th class="th text-right">Elo vs field</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(r, n) in pagedMultiElim"
                  :key="r.entrant"
                  class="border-b border-row last:border-0"
                >
                  <td class="num px-2 py-1 text-faint">{{ tableOffset + n + 1 }}</td>
                  <td class="max-w-52 truncate px-2 py-1" :title="label(item, r.entrant)">
                    {{ label(item, r.entrant) }}
                  </td>
                  <td class="px-2 py-1 whitespace-nowrap">
                    <span
                      class="tag"
                      :class="
                        r.status === 'survived'
                          ? 'tone-good'
                          : r.status === 'active'
                            ? 'tone-accent'
                            : 'tone-dim'
                      "
                    >
                      {{
                        r.status === 'eliminated'
                          ? `Out R${(r.eliminatedRound ?? 0) + 1}`
                          : sentence(r.status)
                      }}
                    </span>
                  </td>
                  <td class="num px-2 py-1 text-right whitespace-nowrap">
                    {{ halves(r.matchWins) }}–{{ halves(r.matchLosses) }}
                    <span v-if="r.byes > 0" class="text-label text-faint">({{ r.byes }}b)</span>
                  </td>
                  <td class="num px-2 py-1 text-right">{{ r.games }}</td>
                  <td class="num px-2 py-1 text-right">{{ halves(r.gamePoints) }}</td>
                  <td class="num px-2 py-1 text-right">
                    {{ r.games > 0 ? `${((100 * r.gamePoints) / r.games).toFixed(1)}%` : '—' }}
                  </td>
                  <td class="num px-2 py-1 text-right">
                    {{
                      standingByEntrant.get(r.entrant)?.elo != null
                        ? signed(standingByEntrant.get(r.entrant)!.elo!, 0)
                        : '—'
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>

        <!-- ── standings ──────────────────────────────────────────────────── -->
        <Panel
          v-else
          title="Standings"
          :note="`${count(item.state.summary.standings.length)} engines`"
        >
          <template #actions>
            <Pager
              v-model="tablePage"
              v-model:size="tableSize"
              :pages="tablePages"
              :sizes="TABLE_SIZES"
              :total="mainListCount"
              jump
            />
          </template>
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-dense">
              <thead>
                <tr class="text-left text-small text-dim">
                  <th class="th">#</th>
                  <th class="th">engine</th>
                  <th class="th text-right">games</th>
                  <th class="th text-right">W</th>
                  <th class="th text-right">D</th>
                  <th class="th text-right">L</th>
                  <th class="th text-right">points</th>
                  <th class="th text-right">score</th>
                  <th v-if="isSwiss" class="th text-right">byes</th>
                  <th v-for="t in breaks" :key="t" class="th text-right">
                    <span class="inline-flex items-center gap-1">
                      {{ TIEBREAK_NAMES[t] }}
                      <HelpTip side="left">{{ TIEBREAK_HELP[t] }}</HelpTip>
                    </span>
                  </th>
                  <th class="th text-right">Elo vs field</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(r, n) in pagedStandings"
                  :key="r.entrant"
                  class="border-b border-row last:border-0"
                >
                  <td class="num px-2 py-1 text-faint">{{ tableOffset + n + 1 }}</td>
                  <td class="px-2 py-1 whitespace-nowrap">{{ label(item, r.entrant) }}</td>
                  <td class="num px-2 py-1 text-right">{{ r.games }}</td>
                  <td class="num px-2 py-1 text-right">{{ r.wins }}</td>
                  <td class="num px-2 py-1 text-right">{{ r.draws }}</td>
                  <td class="num px-2 py-1 text-right">{{ r.losses }}</td>
                  <td class="num px-2 py-1 text-right">{{ r.points }}</td>
                  <td class="num px-2 py-1 text-right">
                    {{ score(r) === null ? '—' : `${(100 * (score(r) ?? 0)).toFixed(1)}%` }}
                  </td>
                  <td v-if="isSwiss" class="num px-2 py-1 text-right">{{ r.byes }}</td>
                  <td v-for="t in breaks" :key="t" class="num px-2 py-1 text-right">
                    {{ Number(r[t].toFixed(2)) }}
                  </td>
                  <td class="num px-2 py-1 text-right">
                    {{ r.elo === null ? '—' : signed(r.elo, 0) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>

        <!-- ── B1 wide focused game inspector right below key stats ───────── -->
        <LiveFocusPanel
          v-if="isWide && liveOpen && live.focused.value"
          layout="panel"
          :hide-board="wideLiveMode === 'one'"
          :snapshot="live.focused.value"
          :game-no="number(live.focused.value)"
          :white-name="label(item, live.focused.value.white)"
          :black-name="label(item, live.focused.value.black)"
          :control-label="item.config.control"
          v-model:viewing-ply="viewingPly"
          v-model:orientation="focusOrientation"
          v-model:show-pv-arrows="showPvArrows"
          v-model:pinned="live.pinned.value"
          :has-other-live="live.active.value.some((g) => g.key !== live.focused.value?.key)"
          @next-live="live.nextLive()"
        />

        <!-- ── setup, health, bracket, crosstable, schedule, games ────────── -->
        <Panel title="Setup">
          <dl
            class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-1 px-3 py-2.5 text-dense @3xl:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] @6xl:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
          >
            <template v-for="[k, v] in setupRows" :key="k">
              <dt class="text-dim">{{ k }}</dt>
              <dd class="num truncate" :title="v">{{ v }}</dd>
            </template>
          </dl>
        </Panel>

        <Panel
          v-if="faulted.length > 0 || driftWarnings.length > 0"
          title="Health"
          :note="healthNote"
        >
          <div
            v-if="driftWarnings.length > 0"
            class="px-3 py-2 text-dense"
            :class="faulted.length > 0 ? 'border-b border-row' : ''"
          >
            <div class="mb-1 flex items-center gap-1.5 text-small font-medium text-warn">
              <span>Speed drift</span>
              <HelpTip>
                Passive check on UCI info.nps over clocked games. Warns when an engine's 4-game
                median drops 25% or more below its opening baseline, or when White and Black
                relative speeds swing 1.5× inside a color-swapped pair.
              </HelpTip>
            </div>
            <div v-for="d in drift.drops" :key="d.entrant" class="num text-warn">
              {{ label(item, d.entrant) }} down {{ Math.round(d.drop * 100) }}%
              <span class="text-dim">
                · {{ thousands(d.baselineNps) }} → {{ thousands(d.lowNps) }} nps low ({{
                  thousands(d.recentNps)
                }}
                recent across {{ count(d.games) }} games)
              </span>
            </div>
            <div v-if="drift.asymmetricPairs.length > 0" class="num text-warn">
              {{ count(drift.asymmetricPairs.length) }} asymmetric speed
              {{ drift.asymmetricPairs.length === 1 ? 'pair' : 'pairs' }}
              <span class="text-dim">
                ·
                {{
                  drift.asymmetricPairs
                    .slice(0, 6)
                    .map((p) => `#${p.pair + 1} (${p.ratio.toFixed(1)}×)`)
                    .join(', ')
                }}{{
                  drift.asymmetricPairs.length > 6
                    ? `, +${drift.asymmetricPairs.length - 6} more`
                    : ''
                }}
              </span>
            </div>
          </div>
          <div v-if="faulted.length > 0" class="num px-1.5 py-1 text-dense">
            <button
              v-for="g in healthRows"
              :key="`${g.pair}.${g.game}`"
              class="grid w-full grid-cols-[3rem_minmax(0,1.2fr)_4.5rem_minmax(0,1fr)] gap-2 rounded px-1.5 py-0.5 text-left hover:bg-hover"
              @click="openGame(g)"
            >
              <span class="text-faint">{{ number(g) }}</span>
              <span class="truncate"
                >{{ label(item, g.white) }} <span class="text-dim">vs</span>
                {{ label(item, g.black) }}</span
              >
              <span class="text-right">{{ g.result }}</span>
              <span
                class="truncate"
                :class="problemOf(g.reason) === 'time' ? 'text-warn' : 'text-bad'"
                :title="g.reason"
                >{{ g.reason }}</span
              >
            </button>
            <Pager v-model="healthPage" :pages="healthPages" class="mt-1.5" />
          </div>
        </Panel>

        <Panel v-if="bracketRounds.length > 0" title="Bracket" note="points over finished pairs">
          <div class="grid gap-3 px-3 py-2 text-dense @3xl:grid-flow-col">
            <div v-for="(round, r) in bracketRounds" :key="r">
              <div class="subhead mb-1">
                {{ sentence(roundName(r, bracketRounds.length)) }}
              </div>
              <div
                v-for="(t, k) in round"
                :key="k"
                class="num mb-1.5 rounded border border-line bg-panel2 px-2 py-1"
              >
                <div
                  v-for="(side, s) in [t.a, t.b]"
                  :key="s"
                  class="flex gap-2"
                  :class="t.winner !== null && side === t.winner ? 'text-text' : 'text-dim'"
                >
                  <span class="flex-1 truncate">{{
                    side === null ? (t.by === 'bye' ? 'bye' : '…') : label(item, side)
                  }}</span>
                  <span v-if="t.pairs.length > 0">{{ t.points[s] }}</span>
                </div>
                <div v-if="t.by === 'seed'" class="text-small text-faint">
                  tied after {{ t.done }} pairs: the higher seed goes through
                </div>
              </div>
            </div>
          </div>
        </Panel>

        <Panel
          v-if="
            (item.config.format.kind === 'roundrobin' || item.config.format.kind === 'swiss') &&
            item.config.entrants.length <= 12
          "
          title="Crosstable"
          note="row vs column · standings order"
        >
          <div class="overflow-x-auto">
            <table class="border-collapse text-dense">
              <thead>
                <tr class="text-small text-dim">
                  <th class="px-2 py-0.5 font-medium" />
                  <th class="px-2 py-0.5" />
                  <th v-for="(_, k) in crossOrder" :key="k" class="num px-2 py-0.5 font-medium">
                    {{ k + 1 }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(i, n) in crossOrder" :key="i">
                  <td class="num px-2 py-0.5 text-right text-faint">
                    {{ n + 1 }}
                  </td>
                  <td class="px-2 py-0.5 whitespace-nowrap text-dim">
                    {{ label(item, i) }}
                  </td>
                  <td
                    v-for="j in crossOrder"
                    :key="j"
                    class="num px-2 py-0.5 text-center"
                    :class="i === j ? 'text-faint' : ''"
                  >
                    {{
                      i === j
                        ? '·'
                        : (item.state.summary.games[i]?.[j] ?? 0)
                          ? `${item.state.summary.points[i]?.[j] ?? 0}/${item.state.summary.games[i]?.[j]}`
                          : ''
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title="Schedule"
          :note="`${item.state.pairs.length} ${per === 2 ? 'pairs' : 'games'}${unissued === null ? ' · dynamic pairing' : unissued > 0 ? ` · ${unissued} remaining` : ''}`"
        >
          <div class="px-3 py-1.5 text-dense">
            <button
              class="text-dense text-dim hover:text-text"
              @click="scheduleOpen = !scheduleOpen"
            >
              {{
                scheduleOpen
                  ? `▾ Hide ${per === 2 ? 'pairs' : 'games'}`
                  : `▸ Show ${per === 2 ? 'pairs' : 'games'} (newest first)`
              }}
            </button>
            <template v-if="scheduleOpen">
              <div
                v-for="(p, k) in scheduleRows"
                :key="p.pair"
                class="num grid grid-cols-[3rem_minmax(0,1.3fr)_minmax(0,1fr)_7rem] gap-2 py-0.5"
              >
                <div
                  v-if="byRound && (k === 0 || scheduleRows[k - 1]?.round !== p.round)"
                  class="subhead col-span-4 mt-1.5"
                >
                  {{
                    item.config.format.kind === 'knockout'
                      ? sentence(roundName(p.round, bracketRounds.length))
                      : `Round ${p.round + 1}`
                  }}
                </div>
                <span class="text-faint">{{ p.pair + 1 }}</span>
                <span class="truncate"
                  >{{ label(item, p.a) }}
                  <template v-if="p.b !== BYE">
                    <span class="text-dim">–</span>
                    {{ label(item, p.b) }}</template
                  ></span
                >
                <span class="truncate text-dim" :title="p.opening">{{
                  p.b === BYE ? '' : p.opening || 'start position'
                }}</span>
                <span class="text-right text-dim">{{ pairState(p) }}</span>
              </div>
              <Pager v-model="schedulePage" :pages="schedulePages" class="mt-1.5" />
            </template>
          </div>
        </Panel>

        <Panel
          v-if="item.state.live.length > 0 && !(isWide && liveOpen)"
          title="Playing"
          :note="`${item.state.live.length} game${item.state.live.length === 1 ? '' : 's'} · click to watch`"
        >
          <template #actions>
            <button type="button" class="btn-sm" @click="openLive()">Open live</button>
          </template>
          <div class="num max-h-60 overflow-auto px-1.5 py-1 text-dense">
            <button
              v-for="g in item.state.live"
              :key="`${g.pair}.${g.game}`"
              type="button"
              class="flex w-full gap-2 rounded px-1.5 py-0.5 text-left hover:bg-hover"
              @click="openLive(`${g.pair}.${g.game}`)"
            >
              <span class="w-14 text-faint">{{ number(g) }}</span>
              <span class="flex-1 truncate"
                >{{ label(item, g.white) }} <span class="text-dim">vs</span>
                {{ label(item, g.black) }}</span
              >
              <span class="text-dim">{{ g.plies }} plies {{ g.last }}</span>
            </button>
          </div>
        </Panel>

        <Panel title="Recent games" note="newest first · click to open">
          <div class="num px-1.5 py-1 text-dense">
            <button
              v-for="g in recent"
              :key="`${g.pair}.${g.game}`"
              class="grid w-full grid-cols-[3rem_minmax(0,1.2fr)_4.5rem_minmax(0,1fr)] gap-2 rounded px-1.5 py-0.5 text-left hover:bg-hover"
              @click="openGame(g)"
            >
              <span class="text-faint">{{ number(g) }}</span>
              <span class="truncate"
                >{{ label(item, g.white) }} <span class="text-dim">vs</span>
                {{ label(item, g.black) }}</span
              >
              <span class="text-right">{{ g.result }}</span>
              <span class="truncate text-dim" :title="g.reason">{{ g.reason }}</span>
            </button>
            <div v-if="recent.length === 0" class="text-faint">none yet</div>
          </div>
        </Panel>
      </div>
    </div>
  </div>
</template>
