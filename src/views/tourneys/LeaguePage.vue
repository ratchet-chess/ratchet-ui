<script setup lang="ts">
/**
 * Detail view of a League (`/tournaments/leagues/:leagueId`): season switcher, export/ratings
 * actions, combined League Ratings with search and pagination, and tab delegation to Season,
 * Next season, and Settings panels.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import Tabs from '../../components/Tabs.vue';
import { familyOf, ratingsByEngine } from '../../engine/filter.ts';
import { plannedGames } from '../../match/format.ts';
import {
  fallbackFamily,
  planPlayoffs,
  type DivisionPlan,
  type LeagueEntry,
} from '../../match/league.ts';
import { rate } from '../../ratings/list.ts';
import { useBooks } from '../../stores/books.ts';
import { useEngines } from '../../stores/engines.ts';
import {
  seasonProgress,
  seasonStandings,
  useLeagues,
  type LeagueItem,
} from '../../stores/leagues.ts';
import { useRatings } from '../../stores/ratings.ts';
import { collectionOf, useTournaments, type Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import { clampPage, pageCount, remapPage, slicePage } from '../../ui/page.ts';
import RatingTable from '../ratings/RatingTable.vue';
import LeagueNextSeasonTab from './LeagueNextSeasonTab.vue';
import LeagueSeasonTab from './LeagueSeasonTab.vue';
import LeagueSettingsTab from './LeagueSettingsTab.vue';
import SeasonBundleModal from './SeasonBundleModal.vue';
import { referenceEloOf } from './picker.ts';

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

// ── tabs & active season ────────────────────────────────────────────────────

type Tab = 'season' | 'ratings' | 'next' | 'settings';
const tab = ref<Tab>('season');
const seasonNum = ref(props.league.seasons.at(-1)?.number ?? 1);
watch(
  () => props.league.config.id,
  () => {
    seasonNum.value = props.league.seasons.at(-1)?.number ?? 1;
    tab.value = 'season';
    ratingsSearch.value = '';
    ratingsPage.value = 0;
    actionError.value = '';
  },
);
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

const leagueRules = computed(() => props.league.config.rules);
const ratingsMap = computed(() => ratingsByEngine(ratings.defaultList(leagueRules.value)));

/**
 * Every engine with the Elo a league places it by, from the Ratings of the league's rules. Metadata
 * rates standard chess, so a Chess960 league reads only the Chess960 pool.
 */
const allEntriesMap = computed(() => {
  const map = new Map<string, LeagueEntry>();
  for (const e of engines.list) {
    const refElo = referenceEloOf(e, ratingsMap.value, leagueRules.value);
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
            family: fallbackFamily(id),
            elo: r?.anchored && r.row.pool === 0 ? Math.round(r.row.elo) : null,
          });
        }
      }
    }
  }
  return map;
});

const leagueEntrants = computed(() => {
  const seen = new Set<string>();
  const latest = props.league.seasons.at(-1);
  if (latest) {
    for (const d of latest.divisions) {
      for (const id of d.entrants) seen.add(id);
    }
  }
  return [...seen];
});

const currentStandings = computed(() => seasonStandings(currentSeason.value, tournamentMap.value));

const pendingPlayoffs = computed(() =>
  currentSeason.value
    ? planPlayoffs(currentSeason.value, currentStandings.value.divisions, props.league.config)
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

// ── combined League Ratings ─────────────────────────────────────────────────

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
    ratings.byRules[leagueRules.value],
    { collections: leagueCollectionIds.value, control: null, forfeits: true },
    ratings.anchorsOf(leagueRules.value),
  ),
);

const RATINGS_PAGE_SIZES = [50, 100, 200, 0] as const;
const ratingsSearch = ref('');
const ratingsPage = ref(0);
const ratingsPageSize = ref(50);

const ratingsQuery = computed(() => ratingsSearch.value.trim().toLowerCase());
const filteredRatingRows = computed(() =>
  ratingsQuery.value
    ? leagueRatings.value.rows.filter((r) => r.name.toLowerCase().includes(ratingsQuery.value))
    : leagueRatings.value.rows,
);
const ratingsPages = computed(() =>
  pageCount(filteredRatingRows.value.length, ratingsPageSize.value),
);
const pagedRatingRows = computed(() =>
  slicePage(filteredRatingRows.value, ratingsPage.value, ratingsPageSize.value),
);

watch(ratingsQuery, () => {
  ratingsPage.value = 0;
});
watch(ratingsPageSize, (next, prev) => {
  ratingsPage.value = remapPage(ratingsPage.value, prev, next);
});
watch(ratingsPages, (total) => {
  ratingsPage.value = clampPage(ratingsPage.value, total);
});

function openInRatings(): void {
  const allIds = ratings.collections.map((c) => c.id);
  const pickedIds = allIds.filter((id) => leagueCollectionIds.value.has(id));
  const restIds = allIds.filter((id) => !leagueCollectionIds.value.has(id));
  ratings.choose(restIds, false);
  ratings.choose(pickedIds, true);
  ratings.rules = leagueRules.value;
  void router.push('/ratings');
}

// ── actions ─────────────────────────────────────────────────────────────────

const busy = ref('');
const actionError = ref('');

async function queueDraft(): Promise<void> {
  const s = currentSeason.value;
  if (!s || busy.value) return;
  busy.value = 'Queuing season…';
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
  busy.value = 'Queuing playoffs…';
  actionError.value = '';
  try {
    await leagues.queuePlayoffs(props.league.config.id, s.number, pendingPlayoffs.value);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = '';
  }
}

async function queueNext(plans: DivisionPlan[]): Promise<void> {
  if (plans.length === 0 || busy.value) return;
  const nextNumber = (props.league.seasons.at(-1)?.number ?? 0) + 1;
  busy.value = `Queuing Season ${nextNumber}…`;
  actionError.value = '';
  try {
    const created = await leagues.queueNextSeason(props.league.config.id, plans);
    if (created) {
      seasonNum.value = created.number;
      tab.value = 'season';
    }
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
  ) {
    return;
  }
  actionError.value = '';
  try {
    await leagues.remove(props.league.config.id);
    await router.push('/tournaments');
  } catch (e) {
    actionError.value = `Could not delete league: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ── season bundle export & tab headers ──────────────────────────────────────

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
        v-if="league.config.rules !== 'chess960'"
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

    <LeagueSeasonTab
      v-if="tab === 'season'"
      :league="league"
      :season="currentSeason"
      :progress="progress"
      :tournament-map="tournamentMap"
      :all-entries-map="allEntriesMap"
      :pending-playoffs="pendingPlayoffs"
      :pending-playoff-games="pendingPlayoffGames"
      :busy="busy"
      @queue-draft="queueDraft"
      @confirm-playoffs="confirmPlayoffs"
      @go-next-tab="tab = 'next'"
    />

    <template v-else-if="tab === 'ratings'">
      <Panel
        title="League ratings"
        :note="`${count(leagueRatings.rows.length)} engines · ${count(leagueRatings.games)} games across ${count(league.seasons.length)} ${league.seasons.length === 1 ? 'season' : 'seasons'}`"
      >
        <template #actions>
          <input
            v-if="leagueRatings.rows.length > 0"
            v-model="ratingsSearch"
            type="search"
            placeholder="Search engines"
            aria-label="Search league ratings"
            class="field-sm w-44"
          />
        </template>
        <template v-if="leagueRatings.rows.length > 0">
          <RatingTable
            v-if="pagedRatingRows.length > 0"
            :list="leagueRatings"
            :rows="pagedRatingRows"
          />
          <div v-else class="px-3 py-4 text-dense text-dim">
            No engines match “{{ ratingsSearch.trim() }}”.
          </div>
          <div
            v-if="ratingsQuery || ratingsPages > 1 || filteredRatingRows.length > 50"
            class="flex flex-wrap items-center gap-3 border-t border-line px-2.5 py-1.5 text-small text-dim"
          >
            <span v-if="ratingsQuery" class="num">
              {{ count(filteredRatingRows.length) }} match “{{ ratingsSearch.trim() }}”
            </span>
            <span class="flex-1" />
            <Pager
              v-model="ratingsPage"
              v-model:size="ratingsPageSize"
              :pages="ratingsPages"
              :sizes="RATINGS_PAGE_SIZES"
              :total="filteredRatingRows.length"
              jump
            />
          </div>
        </template>
        <div v-else class="px-3 py-4 text-dense text-dim">
          No finished games in this league yet.
        </div>
      </Panel>
    </template>

    <LeagueNextSeasonTab
      v-else-if="tab === 'next'"
      :league="league"
      :tournament-map="tournamentMap"
      :all-entries-map="allEntriesMap"
      :league-ratings="leagueRatings"
      :busy="busy"
      @queue="queueNext"
    />

    <LeagueSettingsTab v-else :league="league" :entrants="leagueEntrants" />
  </div>
</template>
