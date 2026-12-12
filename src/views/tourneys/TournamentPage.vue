<script setup lang="ts">
/**
 * One match's or tournament's page: its statistics, standings, setup, abnormal endings, bracket and
 * games; for a queued one, its place in the queue and its field.
 */
import { List } from '@lucide/vue';
import type { Color } from 'chessops/types';
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import Tabs from '../../components/Tabs.vue';
import { bracket } from '../../match/director.ts';
import { analyzeDrift, driftLines } from '../../match/drift.ts';
import { BYE, gameNumber, gamesPerPair, plannedGames } from '../../match/format.ts';
import { problemOf } from '../../match/referee.ts';
import { matchText, standingsText } from '../../match/report.ts';
import { pointsOf, type GameRecord, type PairRecord } from '../../match/summary.ts';
import { useGames } from '../../stores/games.ts';
import { lacking } from '../../stores/queue.ts';
import { collectionOf, useTournaments, type Item } from '../../stores/tournaments.ts';
import { clockText, count, halves, sentence, thousands, whenText } from '../../ui/format.ts';
import { clampPage, pageCount, slicePage } from '../../ui/page.ts';
import { useSplit } from '../../ui/split.ts';
import BundleExportModal from './BundleExportModal.vue';
import { useFolds } from './folds.ts';
import LiveFocusPanel from './LiveFocusPanel.vue';
import TournamentLivePane from './TournamentLivePane.vue';
import TournamentOpenings from './TournamentOpenings.vue';
import TournamentSearch from './TournamentSearch.vue';
import TournamentStandings from './TournamentStandings.vue';
import {
  endsText,
  groupOf,
  leftOf,
  problemsLine,
  queuePlace,
  queueSlots,
  slotText,
} from './overview.ts';
import { useServed } from './served.ts';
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

/** the list|detail split's measure, so this page's wide layout switches with TournamentsView's grid */
const isWide = useSplit();

/** the clock the end estimate reads, moved on every few seconds */
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
onMounted(() => {
  ticker = setInterval(() => (now.value = Date.now()), 10_000);
});
onBeforeUnmount(() => {
  clearInterval(ticker);
  clearTimeout(noticeTimer);
});

/** a knockout's bracket, round by round */
const bracketRounds = computed(() => {
  const i = props.item;
  if (i.config.format.kind !== 'knockout') return [];
  return bracket(i.config.entrants.length, i.config.format.pairs, i.state.pairs, i.state.games);
});

/** a tournament this tab may play on or delete: not done, and not played by a tab */
const idle = (i: Item) => !tournaments.running(i.config.id) && !i.elsewhere;

/** where a queued tournament stands in the queue; null once it runs */
/** a queued tournament's start and length, as the queue would play it */
const slot = computed(() => {
  if (props.item.queued === null) return null;
  const paused = tournaments.paused.length > 0;
  return (
    queueSlots(tournaments.items, now.value, tournaments.lengths, served.value, paused).get(
      props.item,
    ) ?? null
  );
});
const queued = computed(() =>
  props.item.queued !== null && statusText(props.item) === 'Queued'
    ? queuePlace(props.item, tournaments.items, tournaments.paused.length > 0)
    : null,
);

const served = useServed();
const missing = computed(() => lacking(props.item.config, served.value));
const blocked = computed(() => missing.value.engines.length > 0 || missing.value.book !== '');
function blockedTitle(verb: 'start' | 'resume'): string {
  const parts: string[] = [];
  if (missing.value.engines.length > 0) {
    parts.push(
      `missing ${missing.value.engines.length === 1 ? 'engine' : 'engines'} ${missing.value.engines.join(', ')}`,
    );
  }
  if (missing.value.book) parts.push(`missing book ${missing.value.book}`);
  return `Cannot ${verb}: ${parts.join(', ')}`;
}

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

/** Shared 4-column clickable game row used by Health and Recent games. */
function GameRow(rowProps: { game: GameRecord; reasonClass: string }) {
  const g = rowProps.game;
  return h(
    'button',
    {
      type: 'button',
      class:
        'grid w-full grid-cols-[3rem_minmax(0,1.2fr)_4.5rem_minmax(0,1fr)] gap-2 rounded px-1.5 py-0.5 text-left hover:bg-hover',
      onClick: () => openGame(g),
    },
    [
      h('span', { class: 'text-faint' }, String(number(g))),
      h('span', { class: 'truncate' }, [
        label(props.item, g.white),
        ' ',
        h('span', { class: 'text-dim' }, 'vs'),
        ' ',
        label(props.item, g.black),
      ]),
      h('span', { class: 'text-right' }, g.result),
      h('span', { class: ['truncate', rowProps.reasonClass], title: g.reason }, g.reason),
    ],
  );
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

/** which of Search, Openings and Schedule are open; each starts folded */
const folds = useFolds();
/** the main table's rows a page, which Search's pages follow */
const tableSize = ref(10);

// ── setup and health ───────────────────────────────────────────────────────
const setupRows = computed<[string, string][]>(() => {
  const i = props.item;
  const c = i.config;
  const rows: [string, string][] = [
    ['Format', formatText(c.format, c.paired)],
    ['Rules', c.rules === 'chess960' ? 'Chess960' : 'Chess'],
    ['Control', c.control],
    ['Book', c.book || (c.rules === 'chess960' ? 'Chess960 starts' : 'Standard')],
    [
      'Adjudication',
      c.adjudication ? (c.adjudication.resign ? 'Draw and resign' : 'Draw') : 'None',
    ],
    ['Concurrent', String(c.concurrency)],
    ['Games', progress(i)],
    ['Created', whenText(c.created, now.value)],
  ];
  const ends = endsText(i, Math.max(now.value, Date.now()), tournaments.lengths);
  const rest = groupOf(i) === 'stopped' ? leftOf(i, tournaments.lengths) : null;
  const left = rest ? slotText({ start: null, estimate: rest }, i, now.value) : '';
  if (ends) rows.push(['Ends', ends]);
  else if (left) rows.push(['Left', left]);
  else if (i.endedAt && statusText(i) !== 'Running')
    rows.push([i.ended === 'done' ? 'Ended' : 'Stopped', whenText(i.endedAt, now.value)]);
  return rows;
});

const HEALTH_PAGE = 10;
const healthPage = ref(0);
/** the games that ended abnormally, newest first */
const faulted = computed(() =>
  props.item.state.games
    .filter((g) => problemOf(g.reason) !== null)
    .toSorted((a, b) => number(b) - number(a)),
);
const healthPages = computed(() => pageCount(faulted.value.length, HEALTH_PAGE));
watch(healthPages, (p) => {
  healthPage.value = clampPage(healthPage.value, p);
});
const healthRows = computed(() => slicePage(faulted.value, healthPage.value, HEALTH_PAGE));
const drift = computed(() =>
  analyzeDrift(props.item.config.control, props.item.state.games, props.item.config.paired),
);
const driftWarnings = computed(() => driftLines(drift.value, (idx) => label(props.item, idx)));
const healthNote = computed(() =>
  [problemsLine(props.item.state.games), driftWarnings.value.length > 0 ? 'speed drift' : '']
    .filter(Boolean)
    .join(' · '),
);

// ── the schedule ───────────────────────────────────────────────────────────
const SCHEDULE_PAGE = 40;
const schedulePage = ref(0);
/** the issued pairs, newest first */
const issued = computed(() => props.item.state.pairs.toReversed());
const schedulePages = computed(() => pageCount(issued.value.length, SCHEDULE_PAGE));
watch(schedulePages, (p) => {
  schedulePage.value = clampPage(schedulePage.value, p);
});
const scheduleRows = computed(() => slicePage(issued.value, schedulePage.value, SCHEDULE_PAGE));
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
    <RouterLink
      to="/tournaments"
      class="mb-2 inline-block text-dense text-accent @split/main:hidden"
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
          :disabled="blocked"
          :title="blocked ? blockedTitle('start') : 'Start now, beside what runs'"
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
          :disabled="blocked"
          :title="
            blocked ? blockedTitle('resume') : 'Resume unfinished pairs, then remaining games'
          "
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
        v-if="!queued && item.config.rules !== 'chess960'"
        class="btn"
        title="Export submission bundle (.zip)"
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

    <!-- ── main workspace: B1 wide split-pane, B2 narrow tabs, or queued ── -->
    <div
      :class="
        !queued && isWide && liveOpen
          ? 'grid items-start gap-3.5 grid-cols-[minmax(320px,44%)_minmax(0,1fr)]'
          : ''
      "
    >
      <TournamentLivePane
        v-if="!queued && ((isWide && liveOpen) || (!isWide && narrowTab === 'live'))"
        :item="item"
        :layout="isWide ? 'wide' : 'narrow'"
        :active="live.active.value"
        :focused="live.focused.value"
        :selected-key="live.selectedKey.value"
        :game-no="number"
        :mode="isWide ? wideLiveMode : narrowLiveMode"
        v-model:show-details="showMosaicDetails"
        v-model:viewing-ply="viewingPly"
        v-model:orientation="focusOrientation"
        v-model:show-pv-arrows="showPvArrows"
        v-model:pinned="live.pinned.value"
        @update:mode="isWide ? (wideLiveMode = $event) : (narrowLiveMode = $event)"
        @select="live.select($event)"
        @select-card="selectMosaicCard($event)"
        @next-live="live.nextLive()"
      />

      <!-- ── Overview column ──────────────────────────────────────────── -->
      <div v-if="queued || isWide || narrowTab === 'overview'" class="min-w-0">
        <Panel v-if="queued" title="Queue">
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-1 px-3 py-2.5 text-dense">
            <dt class="text-dim">Place</dt>
            <dd class="num">{{ queued.place }} of {{ queued.of }}</dd>
            <dt class="text-dim">Starts</dt>
            <dd>
              <span v-if="slot?.start != null" class="num"
                >≈ {{ clockText(slot.start, now) }} ·
              </span>
              {{ queued.starts }}
            </dd>
            <template v-if="slot?.estimate">
              <dt class="text-dim">Duration</dt>
              <dd class="num">
                {{ slotText({ start: null, estimate: slot.estimate }, item, now) }}
              </dd>
            </template>
            <dt class="text-dim">Queued</dt>
            <dd class="num">{{ whenText(item.config.created, now) }}</dd>
          </dl>
        </Panel>

        <TournamentStandings
          :item="item"
          :bracket-rounds="bracketRounds"
          :queued="Boolean(queued)"
          v-model:size="tableSize"
        />

        <!-- ── B1 wide focused game inspector right below key stats ──── -->
        <LiveFocusPanel
          v-if="!queued && isWide && liveOpen && live.focused.value"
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

        <!-- ── shared Setup panel ─────────────────────────────────────── -->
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

        <div v-if="queued" class="text-dense text-dim">
          Standings, schedule and games appear once it starts.
        </div>

        <template v-else>
          <!-- ── health, the folding panels, playing, recent games ──────── -->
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
              <GameRow
                v-for="g in healthRows"
                :key="`${g.pair}.${g.game}`"
                :game="g"
                :reason-class="problemOf(g.reason) === 'time' ? 'text-warn' : 'text-bad'"
              />
              <Pager v-model="healthPage" :pages="healthPages" class="mt-1.5" />
            </div>
          </Panel>

          <TournamentSearch v-model:open="folds.search" :item="item" :size="tableSize" />
          <TournamentOpenings v-model:open="folds.openings" :item="item" />

          <Panel
            v-model:open="folds.schedule"
            title="Schedule"
            :note="`${item.state.pairs.length} ${per === 2 ? 'pairs' : 'games'}${unissued === null ? ' · dynamic pairing' : unissued > 0 ? ` · ${unissued} remaining` : ''} · newest first`"
          >
            <div class="px-3 py-1.5 text-dense">
              <template v-if="item.state.pairs.length > 0">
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
              <div v-else class="text-faint">none yet</div>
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
              <GameRow
                v-for="g in recent"
                :key="`${g.pair}.${g.game}`"
                :game="g"
                reason-class="text-dim"
              />
              <div v-if="recent.length === 0" class="text-faint">none yet</div>
            </div>
          </Panel>
        </template>
      </div>
    </div>
  </div>
</template>
