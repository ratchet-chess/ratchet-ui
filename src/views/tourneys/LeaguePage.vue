<script setup lang="ts">
/**
 * Detail view of a League (`/tournaments/leagues/:leagueId`): Season divisions and manual boundary
 * playoff confirmation, combined League Ratings, editable Next Season preview, and League settings.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Panel from '../../components/Panel.vue';
import ProgressBar from '../../components/ProgressBar.vue';
import Segmented from '../../components/Segmented.vue';
import Tabs from '../../components/Tabs.vue';
import { resolveControl } from '../../chess/clock.ts';
import { familyOf, ratingsByEngine } from '../../engine/filter.ts';
import { STANDARD_ADJUDICATION, type Adjudication } from '../../match/adjudicate.ts';
import { plannedGames } from '../../match/format.ts';
import {
  divisionWarnings,
  planNextSeason,
  planPlayoffs,
  type BookRule,
  type DivisionPlan,
  type LeagueConfig,
  type LeagueEntry,
  type SeamKind,
  type TransitionKind,
} from '../../match/league.ts';
import { rate } from '../../ratings/list.ts';
import { useBooks } from '../../stores/books.ts';
import { useEngines } from '../../stores/engines.ts';
import {
  seasonProgress,
  standingsNamesOf,
  useLeagues,
  type LeagueItem,
} from '../../stores/leagues.ts';
import { useRatings } from '../../stores/ratings.ts';
import { collectionOf, useTournaments, type Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import RatingTable from '../ratings/RatingTable.vue';
import ControlPicker from './ControlPicker.vue';
import EngineCombo from './EngineCombo.vue';
import SeasonBundleModal from './SeasonBundleModal.vue';
import { referenceEloOf } from './picker.ts';
import { pct, progressShort, statusClass, statusText } from './show.ts';

const props = defineProps<{ league: LeagueItem }>();

const leagues = useLeagues();
const tournaments = useTournaments();
const engines = useEngines();
const books = useBooks();
const ratings = useRatings();
const router = useRouter();

onMounted(() => {
  void engines.load();
  void books.load();
  void ratings.load();
});

type Tab = 'season' | 'ratings' | 'next' | 'settings';
const tab = ref<Tab>('season');
const seasonNum = ref(props.league.seasons.at(-1)?.number ?? 1);
watch(
  () => props.league.seasons.length,
  () => {
    const latest = props.league.seasons.at(-1)?.number;
    if (latest !== undefined) seasonNum.value = latest;
  },
);

const currentSeason = computed(
  () =>
    props.league.seasons.find((s) => s.number === seasonNum.value) ?? props.league.seasons.at(-1),
);
const tournamentMap = computed(
  () => new Map<string, Item>(tournaments.items.map((i) => [i.config.id, i])),
);
const progress = computed(() =>
  seasonProgress(props.league.config, currentSeason.value, tournamentMap.value),
);

const engineMap = computed(() => new Map(engines.list.map((e) => [e.id, e])));
const ratingsMap = computed(() => ratingsByEngine(ratings.defaultList));

const allEntriesMap = computed(() => {
  const map = new Map<string, LeagueEntry>();
  for (const e of engines.list) {
    const refElo = referenceEloOf(e, ratingsMap.value);
    map.set(e.id, {
      id: e.id,
      family: familyOf(e),
      elo: refElo ? refElo.elo : null,
      version: e.version ?? e.id,
    });
  }
  for (const s of props.league.seasons) {
    for (const d of s.divisions) {
      for (const id of d.entrants) {
        if (!map.has(id)) {
          const r = ratingsMap.value.get(id);
          map.set(id, {
            id,
            family: id.replace(/[-_ ]v?\d[\w.]*$/, '') || id,
            elo: r?.anchored && r.row.pool === 0 ? Math.round(r.row.elo) : null,
          });
        }
      }
    }
  }
  return map;
});

const standingsByDiv = computed(() => {
  const map = new Map<number, readonly string[]>();
  const s = currentSeason.value;
  if (!s) return map;
  for (const d of s.divisions) {
    const t = d.tournamentId ? tournamentMap.value.get(d.tournamentId) : undefined;
    if (t && t.state.summary.standings.length > 0) map.set(d.index, standingsNamesOf(t));
  }
  return map;
});

const playoffStandingsByUpper = computed(() => {
  const map = new Map<number, readonly string[]>();
  const s = currentSeason.value;
  if (!s) return map;
  for (const p of s.playoffs) {
    const t = p.tournamentId ? tournamentMap.value.get(p.tournamentId) : undefined;
    if (t && t.state.summary.standings.length > 0) {
      map.set(p.upperDivision, standingsNamesOf(t));
    }
  }
  return map;
});

const pendingPlayoffs = computed(() =>
  currentSeason.value
    ? planPlayoffs(currentSeason.value, standingsByDiv.value, props.league.config)
    : [],
);
const pendingPlayoffGames = computed(() =>
  pendingPlayoffs.value.reduce(
    (sum, p) =>
      sum +
      plannedGames(
        { kind: 'gauntlet', seeds: p.upperEntrants.length, cycles: props.league.config.seam.pairs },
        p.upperEntrants.length + p.lowerEntrants.length,
        true,
      ),
    0,
  ),
);

// ── combined League Ratings ────────────────────────────────────────────────
const leagueCollectionIds = computed(() => {
  const ids = new Set<string>();
  for (const s of props.league.seasons) {
    for (const d of s.divisions) if (d.tournamentId) ids.add(collectionOf(d.tournamentId));
    for (const p of s.playoffs) if (p.tournamentId) ids.add(collectionOf(p.tournamentId));
    for (const pl of s.placements) ids.add(collectionOf(pl));
  }
  return ids;
});

const leagueRatings = computed(() =>
  rate(
    ratings.collections,
    { collections: leagueCollectionIds.value, control: null, forfeits: true },
    ratings.activeAnchors,
  ),
);

function openInRatings(): void {
  const allIds = ratings.collections.map((c) => c.id);
  const pickedIds = allIds.filter((id) => leagueCollectionIds.value.has(id));
  const restIds = allIds.filter((id) => !leagueCollectionIds.value.has(id));
  ratings.choose(restIds, false);
  ratings.choose(pickedIds, true);
  void router.push('/ratings');
}

// ── actions ────────────────────────────────────────────────────────────────
const busy = ref('');
const actionError = ref('');

async function queueDraft(): Promise<void> {
  const s = currentSeason.value;
  if (!s || busy.value) return;
  busy.value = 'Queueing season…';
  actionError.value = '';
  try {
    await leagues.queueDraftSeason(props.league.config.id, s.number);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = '';
  }
}

async function confirmPlayoffs(): Promise<void> {
  const s = currentSeason.value;
  if (!s || pendingPlayoffs.value.length === 0 || busy.value) return;
  busy.value = 'Queueing playoffs…';
  actionError.value = '';
  try {
    await leagues.queuePlayoffs(props.league.config.id, s.number, pendingPlayoffs.value);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = '';
  }
}

async function deleteLeague(): Promise<void> {
  if (
    !confirm(
      `Delete league “${props.league.config.name}”? Its played tournaments and games stay intact.`,
    )
  )
    return;
  await leagues.remove(props.league.config.id);
  await router.push('/tournaments');
}

// ── standings preview helper for Division cards ────────────────────────────
interface PreviewRow {
  rank: number;
  name: string;
  points: string;
  tag?: 'promoted' | 'relegated' | 'new';
  seam?: 'up' | 'down';
}

function divisionPreviewRows(divIndex: number): PreviewRow[] {
  const s = currentSeason.value;
  const div = s?.divisions.find((d) => d.index === divIndex);
  if (!div) return [];
  const t = div.tournamentId ? tournamentMap.value.get(div.tournamentId) : undefined;
  const seamCount =
    props.league.config.seam.kind === 'playoff'
      ? props.league.config.seam.count
      : props.league.config.transition === 'promo-rel'
        ? props.league.config.movers
        : 0;
  const isTop = divIndex === 0;
  const isBottom = divIndex === (s?.divisions.length ?? 1) - 1;

  if (t && t.state.summary.standings.length > 0) {
    const rows = t.state.summary.standings.map((r, idx): PreviewRow => {
      const name = t.config.entrants[r.entrant] ?? '?';
      const total = t.state.summary.standings.length;
      const seam =
        seamCount > 0 && !isTop && idx < seamCount
          ? 'up'
          : seamCount > 0 && !isBottom && idx >= total - seamCount
            ? 'down'
            : undefined;
      return {
        rank: idx + 1,
        name,
        points: `${halves(r.points)}/${r.games}`,
        tag: div.tags[name],
        seam,
      };
    });
    if (rows.length <= 4) return rows;
    return [...rows.slice(0, 2), ...rows.slice(-2)];
  }
  const rows = div.entrants.map((name, idx): PreviewRow => ({
    rank: idx + 1,
    name,
    points: '—',
    tag: div.tags[name],
  }));
  return rows.length <= 4 ? rows : [...rows.slice(0, 2), ...rows.slice(-2)];
}

// ── Next Season preview & manual tweaks ────────────────────────────────────
const nextTransition = ref<TransitionKind>(props.league.config.transition);
const newcomers = ref<string[]>([]);
const retired = ref<string[]>([]);
const addNewcomerId = ref('');
const manualPlans = ref<DivisionPlan[] | null>(null);

const nextRatingsMap = computed(() => {
  const map = new Map<string, number>();
  for (const r of leagueRatings.value.rows) {
    if (leagueRatings.value.anchored && r.pool === 0) map.set(r.name, Math.round(r.elo));
  }
  for (const r of ratings.defaultList.rows) {
    if (!map.has(r.name) && ratings.defaultList.anchored && r.pool === 0) {
      map.set(r.name, Math.round(r.elo));
    }
  }
  return map;
});

const computedNextPlans = computed<DivisionPlan[]>(() => {
  const latest = props.league.seasons.at(-1);
  if (!latest) return [];
  const divStandings = new Map<number, readonly string[]>();
  for (const d of latest.divisions) {
    const t = d.tournamentId ? tournamentMap.value.get(d.tournamentId) : undefined;
    if (t && t.state.summary.standings.length > 0) divStandings.set(d.index, standingsNamesOf(t));
  }
  const poStandings = new Map<number, readonly string[]>();
  for (const p of latest.playoffs) {
    const t = p.tournamentId ? tournamentMap.value.get(p.tournamentId) : undefined;
    if (t && t.state.summary.standings.length > 0) {
      poStandings.set(p.upperDivision, standingsNamesOf(t));
    }
  }
  const newcomerEntries: LeagueEntry[] = newcomers.value.map((id) => {
    const base = allEntriesMap.value.get(id);
    return (
      base ?? {
        id,
        family: id.replace(/[-_ ]v?\d[\w.]*$/, '') || id,
        elo: nextRatingsMap.value.get(id) ?? null,
      }
    );
  });
  return planNextSeason({
    prevSeason: latest,
    standingsByDivision: divStandings,
    playoffStandings: poStandings,
    ratingsById: nextRatingsMap.value,
    newcomers: newcomerEntries,
    retired: new Set(retired.value),
    allById: allEntriesMap.value,
    config: { ...props.league.config, transition: nextTransition.value },
  });
});

const activeNextPlans = computed(() => manualPlans.value ?? computedNextPlans.value);

const availableNewcomers = computed(() => {
  const inPlans = new Set(activeNextPlans.value.flatMap((d) => d.entrants));
  return engines.list.map((e) => e.id).filter((id) => !inPlans.has(id));
});

function ensureManualPlans(): DivisionPlan[] {
  if (!manualPlans.value) {
    manualPlans.value = computedNextPlans.value.map((d) => ({
      ...d,
      entrants: [...d.entrants],
      tags: { ...d.tags },
      warnings: [...d.warnings],
    }));
  }
  return manualPlans.value;
}

function refreshPlanStats(plan: DivisionPlan): void {
  const elos: number[] = [];
  for (const id of plan.entrants) {
    const e = nextRatingsMap.value.get(id) ?? allEntriesMap.value.get(id)?.elo;
    if (e !== null && e !== undefined && Number.isFinite(e)) elos.push(e);
  }
  plan.eloMin = elos.length > 0 ? Math.round(Math.min(...elos)) : null;
  plan.eloMax = elos.length > 0 ? Math.round(Math.max(...elos)) : null;
  plan.warnings = divisionWarnings(plan.entrants, allEntriesMap.value);
}

function moveEngine(fromDiv: number, toDiv: number, id: string): void {
  const plans = ensureManualPlans();
  const src = plans[fromDiv];
  const dst = plans[toDiv];
  if (!src || !dst || dst.entrants.includes(id)) return;
  src.entrants = src.entrants.filter((x) => x !== id);
  const tag = src.tags[id];
  delete src.tags[id];
  if (toDiv < fromDiv) dst.entrants.push(id);
  else dst.entrants.unshift(id);
  if (tag) dst.tags[id] = tag;
  refreshPlanStats(src);
  refreshPlanStats(dst);
}

function removeFromNext(divIdx: number, id: string): void {
  const plans = ensureManualPlans();
  const src = plans[divIdx];
  if (!src) return;
  src.entrants = src.entrants.filter((x) => x !== id);
  delete src.tags[id];
  refreshPlanStats(src);
  if (!retired.value.includes(id)) retired.value = [...retired.value, id];
}

function setNextBook(divIdx: number, book: string): void {
  const plans = ensureManualPlans();
  const p = plans[divIdx];
  if (p) p.book = book;
}

function addNewcomer(): void {
  const id = addNewcomerId.value.trim();
  if (!id) return;
  newcomers.value = [...newcomers.value.filter((x) => x !== id), id];
  retired.value = retired.value.filter((x) => x !== id);
  manualPlans.value = null;
  addNewcomerId.value = '';
}

function resetNextPreview(): void {
  manualPlans.value = null;
  newcomers.value = [];
  retired.value = [];
  nextTransition.value = props.league.config.transition;
}

watch(nextTransition, () => {
  manualPlans.value = null;
});

const nextSeasonNumber = computed(() => (props.league.seasons.at(-1)?.number ?? 0) + 1);
const nextSeasonGames = computed(() =>
  activeNextPlans.value.reduce(
    (sum, p) =>
      sum +
      plannedGames(
        { kind: 'roundrobin', cycles: props.league.config.cycles },
        p.entrants.length,
        props.league.config.paired,
      ),
    0,
  ),
);

async function queueNext(): Promise<void> {
  const valid = activeNextPlans.value.filter((p) => p.entrants.length >= 2);
  if (valid.length === 0 || busy.value) return;
  busy.value = `Queueing Season ${nextSeasonNumber.value}…`;
  actionError.value = '';
  try {
    const created = await leagues.queueNextSeason(props.league.config.id, valid);
    if (created) {
      resetNextPreview();
      seasonNum.value = created.number;
      tab.value = 'season';
    }
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = '';
  }
}

// ── Settings tab ───────────────────────────────────────────────────────────
const editName = ref(props.league.config.name);
const editTargetSize = ref(props.league.config.targetSize);
const editCycles = ref(props.league.config.cycles);
const editSeamKind = ref<SeamKind>(props.league.config.seam.kind);
const editSeamCount = ref(props.league.config.seam.count);
const editSeamPairs = ref(props.league.config.seam.pairs);
const editTransition = ref<TransitionKind>(props.league.config.transition);
const editMovers = ref(props.league.config.movers);
const editLatest = ref(props.league.config.latestPerFamily);
const editControl = ref(props.league.config.control);
const editPaired = ref(props.league.config.paired);
const editConcurrency = ref(props.league.config.concurrency);
const editAdj = ref<'standard' | 'draw' | 'none'>(
  props.league.config.adjudication === null
    ? 'none'
    : props.league.config.adjudication.resign === null
      ? 'draw'
      : 'standard',
);
const editBookRules = ref<BookRule[]>(props.league.config.bookRules.map((r) => ({ ...r })));
const savedNote = ref('');

const SEAM_OPTIONS: { value: SeamKind; label: string }[] = [
  { value: 'playoff', label: 'Boundary playoff' },
  { value: 'overlap', label: 'Overlap' },
  { value: 'none', label: 'None' },
];
const TRANSITION_OPTIONS: { value: TransitionKind; label: string }[] = [
  { value: 'promo-rel', label: 'Promotion / relegation' },
  { value: 'reslice', label: 'Re-slice by Elo' },
];
const ADJ_OPTIONS = [
  { value: 'standard', label: 'Draw and resign' },
  { value: 'draw', label: 'Draw only' },
  { value: 'none', label: 'None' },
] as const;

async function saveSettings(): Promise<void> {
  if (!resolveControl(editControl.value)) return;
  const adj: Adjudication | null =
    editAdj.value === 'none'
      ? null
      : editAdj.value === 'draw'
        ? { ...STANDARD_ADJUDICATION, resign: null }
        : STANDARD_ADJUDICATION;
  const next: LeagueConfig = {
    ...props.league.config,
    name: editName.value.trim() || props.league.config.name,
    targetSize: Math.max(2, Math.round(editTargetSize.value)),
    cycles: Math.max(1, Math.round(editCycles.value)),
    seam: {
      kind: editSeamKind.value,
      count: Math.max(1, Math.round(editSeamCount.value)),
      pairs: Math.max(1, Math.round(editSeamPairs.value)),
    },
    transition: editTransition.value,
    movers: Math.max(1, Math.round(editMovers.value)),
    latestPerFamily: editLatest.value,
    control: editControl.value,
    bookRules: editBookRules.value.map((r) => ({
      minElo: r.minElo !== null && Number.isFinite(r.minElo) ? Math.round(r.minElo) : null,
      book: r.book,
    })),
    adjudication: adj,
    concurrency: Math.max(1, Math.round(editConcurrency.value)),
    paired: editPaired.value,
  };
  await leagues.updateConfig(props.league.config.id, next);
  savedNote.value = 'Saved';
  setTimeout(() => (savedNote.value = ''), 3000);
}

const halves = (x: number) =>
  Number.isInteger(x) ? String(x) : x === 0.5 ? '½' : `${Math.floor(x)}½`;

function tagClass(t: 'promoted' | 'relegated' | 'new'): string {
  return t === 'promoted' ? 'tone-good' : t === 'relegated' ? 'tone-bad' : 'tone-accent';
}

const seasonBundleOpen = ref(false);
const seasonBundleItems = computed<Item[]>(() => {
  const s = currentSeason.value;
  if (!s) return [];
  const ids = [
    ...s.divisions.map((d) => d.tournamentId),
    ...s.playoffs.map((p) => p.tournamentId),
  ].filter(Boolean);
  const out: Item[] = [];
  for (const id of ids) {
    const it = tournamentMap.value.get(id);
    if (it && it.state.games.length > 0) out.push(it);
  }
  return out;
});

const tabs = computed(() => [
  {
    key: 'season' as const,
    name: `Season ${currentSeason.value?.number ?? 1}`,
    count: currentSeason.value?.divisions.length ?? 0,
  },
  { key: 'ratings' as const, name: 'Ratings', count: leagueRatings.value.rows.length },
  { key: 'next' as const, name: 'Next season' },
  { key: 'settings' as const, name: 'Settings' },
]);

const formRow = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const formLabel = 'pt-1.5 text-dense text-dim';
</script>

<template>
  <div class="@container">
    <RouterLink to="/tournaments" class="mb-2 inline-block text-dense text-accent"
      >‹ Tourneys</RouterLink
    >

    <!-- ── header ────────────────────────────────────────────────────────── -->
    <div class="mb-2.5 flex flex-wrap items-baseline gap-2">
      <h2 class="text-title font-semibold">{{ league.config.name }}</h2>
      <span class="tag tone-accent">Season {{ currentSeason?.number ?? 1 }}</span>
      <select
        v-if="league.seasons.length > 1"
        v-model.number="seasonNum"
        class="field-sm"
        aria-label="Select season"
      >
        <option v-for="s in league.seasons.toReversed()" :key="s.number" :value="s.number">
          Season {{ s.number }}{{ s.number === league.seasons.at(-1)?.number ? ' (current)' : '' }}
        </option>
      </select>
      <span class="flex-1" />
      <button
        type="button"
        class="btn"
        :disabled="seasonBundleItems.length === 0"
        title="Export all division and playoff bundles for this season as one zip pack"
        @click="seasonBundleOpen = true"
      >
        Export season bundles
      </button>
      <button type="button" class="btn" @click="openInRatings">Open in Ratings</button>
      <button type="button" class="btn" @click="deleteLeague">Delete</button>
    </div>

    <SeasonBundleModal
      v-if="seasonBundleOpen && currentSeason"
      :league-id="league.config.id"
      :league-name="league.config.name"
      :season="currentSeason"
      :items="seasonBundleItems"
      @close="seasonBundleOpen = false"
    />

    <div v-if="actionError" class="mb-2.5 text-dense text-bad">{{ actionError }}</div>

    <Tabs v-model="tab" :tabs="tabs" />

    <!-- ══ TAB 1: Season ════════════════════════════════════════════════════ -->
    <template v-if="tab === 'season'">
      <div
        v-if="progress.draft && currentSeason"
        class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-accent-line bg-selected px-3 py-2.5 text-dense"
      >
        <span class="min-w-0 flex-1">
          <b>Season {{ currentSeason.number }} is a draft.</b> Review divisions below and queue them
          when ready.
        </span>
        <button type="button" class="btn-primary" :disabled="Boolean(busy)" @click="queueDraft">
          {{ busy || `Queue Season ${currentSeason.number}` }}
        </button>
      </div>

      <div
        v-else-if="progress.playoffsReady && currentSeason"
        class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-accent-line bg-selected px-3 py-2.5 text-dense"
      >
        <span class="min-w-0 flex-1">
          <b>All {{ count(progress.divisionsTotal) }} divisions finished.</b> Review standings and
          warnings below before queuing {{ count(pendingPlayoffs.length) }} boundary playoff
          {{ pendingPlayoffs.length === 1 ? 'gauntlet' : 'gauntlets' }} ({{
            count(pendingPlayoffGames)
          }}
          games).
        </span>
        <button
          type="button"
          class="btn-primary"
          :disabled="Boolean(busy)"
          @click="confirmPlayoffs"
        >
          {{ busy || `Queue playoffs (${count(pendingPlayoffs.length)})` }}
        </button>
        <button type="button" class="btn" @click="tab = 'next'">Skip to Next season ›</button>
      </div>

      <Panel
        v-if="currentSeason"
        title="Divisions"
        :note="`${count(currentSeason.divisions.length)} divisions · ${league.config.control} · ${count(progress.gamesPlayed)}/${count(progress.gamesPlanned)} games`"
      >
        <div class="grid gap-2.5 p-2.5 @4xl:grid-cols-2">
          <div
            v-for="div in currentSeason.divisions"
            :key="div.index"
            class="flex flex-col gap-1.5 rounded-md border border-line bg-panel2 px-3 py-2.5"
            :class="div.tournamentId ? 'cursor-pointer hover:border-line-strong' : ''"
            @click="div.tournamentId && router.push(`/tournaments/${div.tournamentId}`)"
          >
            <div class="flex flex-wrap items-baseline gap-1.5">
              <strong class="text-dense">{{ div.name }}</strong>
              <span
                class="tag"
                :class="
                  div.tournamentId && tournamentMap.get(div.tournamentId)
                    ? statusClass(statusText(tournamentMap.get(div.tournamentId)!))
                    : 'tone-dim'
                "
              >
                {{
                  div.tournamentId && tournamentMap.get(div.tournamentId)
                    ? statusText(tournamentMap.get(div.tournamentId)!)
                    : div.tournamentId
                      ? 'Missing'
                      : 'Draft'
                }}
              </span>
              <span
                v-for="(w, wi) in divisionWarnings(div.entrants, allEntriesMap)"
                :key="wi"
                class="tag tone-warn"
              >
                {{
                  w.kind === 'wide-span'
                    ? `wide span (${count(w.span)})`
                    : `same family: ${w.family}`
                }}
              </span>
              <span class="flex-1" />
              <span
                v-if="div.eloMin !== null && div.eloMax !== null"
                class="num text-small text-dim"
              >
                {{ count(div.eloMin) }}–{{ count(div.eloMax) }} Elo
              </span>
            </div>

            <div class="num flex flex-wrap items-center gap-2 text-small text-dim">
              <span class="tag tone-dim">{{ div.book || 'Start position' }}</span>
              <span>{{ count(div.entrants.length) }} engines</span>
              <span class="flex-1" />
              <span v-if="div.tournamentId && tournamentMap.get(div.tournamentId)">
                {{ progressShort(tournamentMap.get(div.tournamentId)!) }} games
              </span>
            </div>

            <ProgressBar
              v-if="div.tournamentId && tournamentMap.get(div.tournamentId)"
              :parts="[
                {
                  share: pct(tournamentMap.get(div.tournamentId)!),
                  tone: tournamentMap.get(div.tournamentId)?.ended === 'done' ? 'good' : 'accent',
                },
              ]"
            />

            <table class="num mt-0.5 w-full border-collapse text-small">
              <tbody>
                <tr
                  v-for="r in divisionPreviewRows(div.index)"
                  :key="r.name"
                  class="border-b border-row last:border-0"
                >
                  <td class="w-5 py-0.5 text-faint">{{ r.rank }}</td>
                  <td class="w-full max-w-0 py-0.5 pr-2">
                    <span class="flex min-w-0 items-center gap-1">
                      <span class="truncate" :title="r.name">{{ r.name }}</span>
                      <span v-if="r.tag" class="tag shrink-0" :class="tagClass(r.tag)">{{
                        r.tag
                      }}</span>
                      <span v-if="r.seam === 'up'" class="tag tone-good shrink-0">{{
                        league.config.seam.kind === 'playoff' ? 'playoff ↑' : 'up ↑'
                      }}</span>
                      <span v-else-if="r.seam === 'down'" class="tag tone-warn shrink-0">{{
                        league.config.seam.kind === 'playoff' ? 'playoff' : 'down ↓'
                      }}</span>
                    </span>
                  </td>
                  <td class="py-0.5 text-right whitespace-nowrap text-dim">{{ r.points }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Panel>

      <!-- ── Boundary playoffs (queued or pending preview) ───────────────── -->
      <Panel
        v-if="
          currentSeason &&
          (currentSeason.playoffs.length > 0 ||
            (league.config.seam.kind === 'playoff' && pendingPlayoffs.length > 0))
        "
        title="Boundary playoffs"
        :note="
          currentSeason.playoffs.length > 0
            ? `${count(progress.playoffsDone)}/${count(currentSeason.playoffs.length)} done`
            : 'not queued yet · uses milder adjacent book'
        "
      >
        <template v-if="currentSeason.playoffs.length > 0">
          <div
            v-for="po in currentSeason.playoffs"
            :key="po.tournamentId"
            class="row px-3 py-2"
            @click="router.push(`/tournaments/${po.tournamentId}`)"
          >
            <div class="flex flex-wrap items-baseline gap-2 text-dense">
              <strong>Seam D{{ po.upperDivision + 1 }}–D{{ po.lowerDivision + 1 }}:</strong>
              <span class="min-w-0 flex-1 truncate">
                {{ po.upperEntrants.join(', ') }} vs {{ po.lowerEntrants.join(', ') }}
              </span>
              <span class="tag tone-dim">{{ po.book || 'Start position' }}</span>
              <span
                v-if="tournamentMap.get(po.tournamentId)"
                class="tag"
                :class="statusClass(statusText(tournamentMap.get(po.tournamentId)!))"
              >
                {{ statusText(tournamentMap.get(po.tournamentId)!) }}
              </span>
              <span v-if="tournamentMap.get(po.tournamentId)" class="num text-small text-dim">
                {{ progressShort(tournamentMap.get(po.tournamentId)!) }}
              </span>
            </div>
          </div>
        </template>
        <template v-else>
          <div
            v-for="po in pendingPlayoffs"
            :key="po.upperDivision"
            class="border-b border-row px-3 py-2 text-dense last:border-0"
          >
            <div class="flex flex-wrap items-baseline gap-2">
              <strong>Seam D{{ po.upperDivision + 1 }}–D{{ po.lowerDivision + 1 }}:</strong>
              <span class="min-w-0 flex-1 truncate text-dim">
                {{ po.upperEntrants.join(', ') }} vs {{ po.lowerEntrants.join(', ') }}
              </span>
              <span class="tag tone-dim">{{ po.book || 'Start position' }}</span>
              <span class="num text-small text-dim">
                {{
                  count(
                    plannedGames(
                      {
                        kind: 'gauntlet',
                        seeds: po.upperEntrants.length,
                        cycles: league.config.seam.pairs,
                      },
                      po.upperEntrants.length + po.lowerEntrants.length,
                      true,
                    ),
                  )
                }}
                games
              </span>
            </div>
          </div>
        </template>
      </Panel>
    </template>

    <!-- ══ TAB 2: Ratings ═══════════════════════════════════════════════════ -->
    <template v-else-if="tab === 'ratings'">
      <Panel
        title="League ratings"
        :note="`${count(leagueRatings.rows.length)} engines · ${count(leagueRatings.games)} games across ${count(league.seasons.length)} ${league.seasons.length === 1 ? 'season' : 'seasons'}`"
      >
        <RatingTable
          v-if="leagueRatings.rows.length > 0"
          :list="leagueRatings"
          :rows="leagueRatings.rows"
        />
        <div v-else class="px-3 py-4 text-dense text-dim">
          No finished games in this league yet.
        </div>
      </Panel>
    </template>

    <!-- ══ TAB 3: Next Season preview ═══════════════════════════════════════ -->
    <template v-else-if="tab === 'next'">
      <Panel
        :title="`Preview Season ${nextSeasonNumber}`"
        :note="`${count(activeNextPlans.length)} divisions · ${count(nextSeasonGames)} games`"
      >
        <div
          class="flex flex-wrap items-center gap-2 border-b border-line bg-panel2 px-3 py-2 text-dense"
        >
          <Segmented v-model="nextTransition" :options="TRANSITION_OPTIONS" size="sm" />
          <span class="flex-1" />
          <EngineCombo
            v-model="addNewcomerId"
            :engines="availableNewcomers"
            placeholder="Add newcomer…"
          />
          <button type="button" class="btn-sm" :disabled="!addNewcomerId" @click="addNewcomer">
            + Add
          </button>
          <button type="button" class="btn-sm" @click="resetNextPreview">Reset preview</button>
          <button
            type="button"
            class="btn-primary py-1"
            :disabled="Boolean(busy) || activeNextPlans.every((p) => p.entrants.length < 2)"
            @click="queueNext"
          >
            {{ busy || `Queue Season ${nextSeasonNumber}` }}
          </button>
        </div>

        <div class="grid gap-2.5 p-2.5 @4xl:grid-cols-2">
          <div
            v-for="(div, dIdx) in activeNextPlans"
            :key="div.index"
            class="rounded-md border border-line bg-panel2 px-3 py-2"
          >
            <div class="mb-1.5 flex flex-wrap items-center gap-2">
              <strong class="text-dense">{{ div.name }}</strong>
              <span class="num text-small text-dim">
                {{ count(div.entrants.length) }}
                <template v-if="div.eloMin !== null && div.eloMax !== null">
                  · {{ count(div.eloMin) }}–{{ count(div.eloMax) }}
                </template>
              </span>
              <span class="flex-1" />
              <select
                :value="div.book"
                class="field-sm max-w-44"
                :aria-label="`Book for ${div.name}`"
                @change="setNextBook(dIdx, ($event.target as HTMLSelectElement).value)"
              >
                <option value="">Start position</option>
                <option
                  v-if="div.book && !books.usable.some((b) => b.id === div.book)"
                  :value="div.book"
                >
                  {{ div.book }}
                </option>
                <option v-for="b in books.usable" :key="b.id" :value="b.id">{{ b.id }}</option>
              </select>
            </div>

            <div v-if="div.warnings.length > 0" class="mb-1.5 flex flex-wrap gap-1">
              <span v-for="(w, wi) in div.warnings" :key="wi" class="tag tone-warn">
                {{
                  w.kind === 'wide-span'
                    ? `wide span (${count(w.span)})`
                    : `same family: ${w.family}`
                }}
              </span>
            </div>

            <div class="max-h-72 overflow-auto">
              <div
                v-for="(id, idx) in div.entrants"
                :key="id"
                class="num grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-1.5 border-b border-row py-1 text-small last:border-0"
              >
                <span class="text-faint">{{ idx + 1 }}</span>
                <span class="flex min-w-0 items-center gap-1">
                  <span class="truncate" :title="id">{{ id }}</span>
                  <span v-if="div.tags[id]" class="tag" :class="tagClass(div.tags[id])">{{
                    div.tags[id]
                  }}</span>
                </span>
                <span class="text-dim">
                  {{
                    nextRatingsMap.get(id) !== undefined
                      ? count(nextRatingsMap.get(id)!)
                      : allEntriesMap.get(id)?.elo != null
                        ? count(allEntriesMap.get(id)!.elo!)
                        : '—'
                  }}
                </span>
                <span class="flex shrink-0 gap-0.5">
                  <button
                    type="button"
                    class="btn-sm px-1"
                    title="Move up one division"
                    :disabled="dIdx === 0"
                    @click="moveEngine(dIdx, dIdx - 1, id)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="btn-sm px-1"
                    title="Move down one division"
                    :disabled="dIdx === activeNextPlans.length - 1"
                    @click="moveEngine(dIdx, dIdx + 1, id)"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    class="btn-sm px-1"
                    title="Retire engine from next season"
                    @click="removeFromNext(dIdx, id)"
                  >
                    ✕
                  </button>
                </span>
              </div>
            </div>
          </div>
        </div>
      </Panel>
    </template>

    <!-- ══ TAB 4: Settings ══════════════════════════════════════════════════ -->
    <template v-else>
      <Panel title="League settings" note="applies to future seasons and playoffs">
        <div class="p-3.5">
          <div :class="formRow">
            <span :class="formLabel">Name</span>
            <input v-model="editName" class="field max-w-md" />
          </div>
          <div :class="formRow">
            <span :class="formLabel">Target size</span>
            <span class="flex items-center gap-2">
              <input
                v-model.number="editTargetSize"
                type="number"
                min="2"
                class="field num no-spin w-20 text-right"
              />
              <span class="text-dense text-dim">engines per division</span>
            </span>
          </div>
          <div :class="formRow">
            <span :class="formLabel">Cycles</span>
            <input
              v-model.number="editCycles"
              type="number"
              min="1"
              class="field num no-spin w-20 text-right"
            />
          </div>
          <div :class="formRow">
            <span :class="formLabel">Seam link</span>
            <div class="flex flex-col gap-2">
              <Segmented v-model="editSeamKind" :options="SEAM_OPTIONS" />
              <div v-if="editSeamKind !== 'none'" class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="editSeamCount"
                  type="number"
                  min="1"
                  class="field num no-spin w-16 text-right"
                />
                <span class="text-dense text-dim">engines</span>
                <template v-if="editSeamKind === 'playoff'">
                  <input
                    v-model.number="editSeamPairs"
                    type="number"
                    min="1"
                    class="field num no-spin w-16 text-right"
                  />
                  <span class="text-dense text-dim">pairs/pairing</span>
                </template>
              </div>
            </div>
          </div>
          <div :class="formRow">
            <span :class="formLabel">Next season</span>
            <div class="flex flex-col gap-2">
              <Segmented v-model="editTransition" :options="TRANSITION_OPTIONS" />
              <div v-if="editTransition === 'promo-rel'" class="flex items-center gap-2">
                <input
                  v-model.number="editMovers"
                  type="number"
                  min="1"
                  class="field num no-spin w-16 text-right"
                />
                <span class="text-dense text-dim">direct movers</span>
              </div>
            </div>
          </div>
          <div :class="formRow">
            <span :class="formLabel">Book rules</span>
            <div class="flex flex-col gap-2">
              <div
                v-for="(rule, idx) in editBookRules"
                :key="idx"
                class="flex flex-wrap items-center gap-2 text-dense text-dim"
              >
                <template v-if="rule.minElo !== null">
                  <span>Top Elo ≥</span>
                  <input
                    v-model.number="rule.minElo"
                    type="number"
                    class="field-sm num no-spin w-20 text-right"
                  />
                </template>
                <span v-else>Fallback</span>
                <span>→</span>
                <select
                  v-model="rule.book"
                  class="field-sm min-w-44"
                  aria-label="Band opening book"
                >
                  <option value="">Start position</option>
                  <option
                    v-if="rule.book && !books.usable.some((b) => b.id === rule.book)"
                    :value="rule.book"
                  >
                    {{ rule.book }}
                  </option>
                  <option v-for="b in books.usable" :key="b.id" :value="b.id">{{ b.id }}</option>
                </select>
              </div>
            </div>
          </div>
          <div :class="formRow">
            <span :class="formLabel">Time</span>
            <ControlPicker v-model="editControl" />
          </div>
          <div :class="formRow">
            <span :class="formLabel">Adjudication</span>
            <Segmented v-model="editAdj" :options="ADJ_OPTIONS" />
          </div>
          <div :class="formRow">
            <span :class="formLabel">Concurrent</span>
            <input
              v-model.number="editConcurrency"
              type="number"
              min="1"
              class="field num no-spin w-20 text-right"
            />
          </div>
          <div class="mt-3 flex items-center gap-3">
            <button type="button" class="btn-primary" @click="saveSettings">Save settings</button>
            <span v-if="savedNote" class="text-dense text-good">{{ savedNote }}</span>
          </div>
        </div>
      </Panel>
    </template>
  </div>
</template>
