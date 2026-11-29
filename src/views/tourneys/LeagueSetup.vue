<script setup lang="ts">
/**
 * Setup form for a new League: choose engines (with optional Latest version per family filter),
 * target division headcount, seam link, transition mode, Elo-band opening books, and live Season 1
 * slice preview before queuing or saving as a draft.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import Segmented from '../../components/Segmented.vue';
import { resolveControl } from '../../chess/clock.ts';
import { familyOf, ratingsByEngine } from '../../engine/filter.ts';
import { STANDARD_ADJUDICATION, type Adjudication } from '../../match/adjudicate.ts';
import { gamesPerPair, plannedGames } from '../../match/format.ts';
import {
  defaultBookRules,
  filterLatestPerFamily,
  sliceDivisions,
  type BookRule,
  type LeagueConfig,
  type LeagueEntry,
  type SeamKind,
  type TransitionKind,
} from '../../match/league.ts';
import { ANCHOR_NAME, ANCHOR_RATING, rate, type RatingList } from '../../ratings/list.ts';
import { isForfeitTermination, type ScannedGame } from '../../ratings/scan.ts';
import { makeId } from '../../storage/id.ts';
import { useBooks } from '../../stores/books.ts';
import { useEngines } from '../../stores/engines.ts';
import { standingsNamesOf, useLeagues } from '../../stores/leagues.ts';
import { useRatings } from '../../stores/ratings.ts';
import { useTournaments } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';
import ControlPicker from './ControlPicker.vue';
import EnginePicker from './EnginePicker.vue';
import NodesControlNotice from './NodesControlNotice.vue';
import RunTypeSelector from './RunTypeSelector.vue';
import { referenceEloOf } from './picker.ts';
import type { RunTypeId } from './runTypes.ts';

const engines = useEngines();
const books = useBooks();
const ratings = useRatings();
const tournaments = useTournaments();
const leagues = useLeagues();
const route = useRoute();
const router = useRouter();

const seedSource = ref<{
  id: string;
  name: string;
  list: RatingList;
  order: readonly string[];
} | null>(null);
const booksEdited = ref(false);

onMounted(async () => {
  void ratings.load();
  await Promise.all([engines.load(), books.load(), leagues.load(), tournaments.load()]);
  if (!booksEdited.value) {
    bookRules.value = defaultBookRules(new Set(books.downloaded.keys()));
  }
  const seedId = typeof route.query['seedFrom'] === 'string' ? route.query['seedFrom'] : '';
  if (seedId) applySeedTournament(seedId);
});

function applySeedTournament(seedId: string): void {
  const item = tournaments.items.find((i) => i.config.id === seedId);
  if (!item) return;
  const scanned: ScannedGame[] = [];
  for (const g of item.state.games) {
    const white = item.config.entrants[g.white];
    const black = item.config.entrants[g.black];
    if (!white || !black) continue;
    const score = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    scanned.push({
      white,
      black,
      score,
      forfeit: score !== 0.5 && isForfeitTermination(g.reason),
      round: `${g.pair + 1}.${g.game + 1}`,
      control: item.config.control,
    });
  }
  const list = rate(
    [
      {
        id: seedId,
        games: scanned,
        per: gamesPerPair(item.config.format, item.config.paired),
        control: item.config.control,
        book: item.config.book,
      },
    ],
    { collections: new Set([seedId]), control: null, forfeits: true },
    { name: ANCHOR_NAME, rating: ANCHOR_RATING },
  );
  const standings = standingsNamesOf(item);
  const uniqueOrder = [...new Set([...standings, ...item.config.entrants])];
  seedSource.value = { id: seedId, name: item.config.name, list, order: uniqueOrder };
  if (field.value.length === 0) field.value = uniqueOrder;
}

function clearSeed(): void {
  seedSource.value = null;
  if (route.query['seedFrom']) {
    void router.replace({ path: '/tournaments/leagues/new' });
  }
}

function onPickRunType(next: RunTypeId): void {
  if (next === 'league') return;
  void router.push({ path: '/tournaments/new', query: { kind: next } });
}

const hardwareThreads = navigator.hardwareConcurrency || 2;
const name = ref('');
const field = ref<string[]>([]);
const latestPerFamily = ref(false);
const targetSize = ref(16);
const cycles = ref(1);
const seamKind = ref<SeamKind>('playoff');
const seamCount = ref(2);
const seamPairs = ref(4);
const transition = ref<TransitionKind>('promo-rel');
const movers = ref(2);
const control = ref('10+0.1');
const adjudicationChoice = ref<'standard' | 'draw' | 'none'>('standard');
const paired = ref(true);
const concurrency = ref(Math.max(1, Math.floor(hardwareThreads / 2) - 1));
const concurrencyEdited = ref(false);
const bookRules = ref<BookRule[]>(defaultBookRules(new Set()));
/** optional per-division book overrides edited in the preview */
const bookOverrides = ref(new Map<number, string>());
const saving = ref(false);
const error = ref('');

watch(control, () => {
  if (concurrencyEdited.value) return;
  const tc = resolveControl(control.value);
  concurrency.value =
    tc && (tc.kind === 'nodes' || tc.kind === 'depth')
      ? hardwareThreads
      : Math.max(1, Math.floor(hardwareThreads / 2) - 1);
});

const SEAM_OPTIONS: { value: SeamKind; label: string }[] = [
  { value: 'playoff', label: 'Boundary playoff' },
  { value: 'overlap', label: 'Overlap' },
  { value: 'none', label: 'None' },
];
const TRANSITION_OPTIONS: { value: TransitionKind; label: string }[] = [
  { value: 'promo-rel', label: 'Promotion / relegation' },
  { value: 'reslice', label: 'Re-slice by Elo' },
];
const ADJUDICATION_OPTIONS = [
  { value: 'standard', label: 'Draw and resign' },
  { value: 'draw', label: 'Draw only' },
  { value: 'none', label: 'None' },
] as const;

const activeRatings = computed(() => seedSource.value?.list ?? ratings.defaultList);
const engineMap = computed(() => new Map(engines.list.map((e) => [e.id, e])));
const ratingsMap = computed(() => ratingsByEngine(activeRatings.value));

const rawEntries = computed<LeagueEntry[]>(() => {
  const seen = new Set<string>();
  const out: LeagueEntry[] = [];
  const seed = seedSource.value;
  for (const id of field.value) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = engineMap.value.get(id);
    let elo: number | null = null;
    if (seed) {
      const row = ratingsMap.value.get(id)?.row;
      if (row && row.pool === 0) elo = Math.round(row.elo);
    } else if (e) {
      elo = referenceEloOf(e, ratingsMap.value)?.elo ?? null;
    }
    out.push({
      id,
      family: e ? familyOf(e) : id.replace(/[-_ ]v?\d[\w.]*$/, '') || id,
      elo,
      version: e?.version ?? id,
    });
  }
  return out;
});

const effectiveEntries = computed(() =>
  latestPerFamily.value ? filterLatestPerFamily(rawEntries.value) : rawEntries.value,
);
const droppedByFamily = computed(() => rawEntries.value.length - effectiveEntries.value.length);
const unratedCount = computed(() => effectiveEntries.value.filter((e) => e.elo === null).length);

const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;

const previewPlans = computed(() => {
  const plans = sliceDivisions(effectiveEntries.value, {
    targetSize: posInt(targetSize.value) ? Math.max(2, targetSize.value) : 16,
    seam: {
      kind: seamKind.value,
      count: posInt(seamCount.value) ? seamCount.value : 2,
      pairs: posInt(seamPairs.value) ? seamPairs.value : 4,
    },
    bookRules: bookRules.value,
  });
  return plans.map((p) => {
    const override = bookOverrides.value.get(p.index);
    return override !== undefined ? { ...p, book: override } : p;
  });
});

const divisionGames = (entrants: number) =>
  plannedGames(
    { kind: 'roundrobin', cycles: posInt(cycles.value) ? cycles.value : 1 },
    entrants,
    paired.value,
  );
const totalSeasonGames = computed(() =>
  previewPlans.value.reduce((t, p) => t + divisionGames(p.entrants.length), 0),
);
const defaultName = computed(() =>
  previewPlans.value.length > 0
    ? `League (${effectiveEntries.value.length} engines)`
    : 'New league',
);
const controlOk = computed(() => resolveControl(control.value) !== null);
const canCreate = computed(
  () =>
    !saving.value &&
    previewPlans.value.length > 0 &&
    controlOk.value &&
    posInt(targetSize.value) &&
    targetSize.value >= 2 &&
    posInt(cycles.value) &&
    posInt(concurrency.value),
);

function addBookRule(): void {
  booksEdited.value = true;
  const nonFallback = bookRules.value.filter((r) => r.minElo !== null);
  const fallback = bookRules.value.filter((r) => r.minElo === null);
  const lowest = nonFallback.reduce((m, r) => Math.min(m, r.minElo ?? m), 2400);
  bookRules.value = [
    ...nonFallback,
    { minElo: Math.max(800, lowest - 400), book: '' },
    ...fallback,
  ];
}

function removeBookRule(idx: number): void {
  booksEdited.value = true;
  bookRules.value = bookRules.value.filter((_, i) => i !== idx);
}

function setDivisionBook(index: number, book: string): void {
  bookOverrides.value = new Map([...bookOverrides.value, [index, book]]);
}

function adjudication(): Adjudication | null {
  if (adjudicationChoice.value === 'none') return null;
  if (adjudicationChoice.value === 'draw') return { ...STANDARD_ADJUDICATION, resign: null };
  return STANDARD_ADJUDICATION;
}

async function submit(queueNow: boolean): Promise<void> {
  if (!canCreate.value) return;
  saving.value = true;
  error.value = '';
  try {
    const title = name.value.trim() || defaultName.value;
    const id = makeId(title);
    const config: LeagueConfig = {
      id,
      name: title,
      created: new Date().toISOString(),
      targetSize: Math.max(2, targetSize.value),
      cycles: Math.max(1, cycles.value),
      seam: {
        kind: seamKind.value,
        count: posInt(seamCount.value) ? seamCount.value : 2,
        pairs: posInt(seamPairs.value) ? seamPairs.value : 4,
      },
      transition: transition.value,
      movers: posInt(movers.value) ? movers.value : 2,
      latestPerFamily: latestPerFamily.value,
      control: control.value,
      bookRules: bookRules.value.map((r) => ({
        minElo: r.minElo !== null && Number.isFinite(r.minElo) ? Math.round(r.minElo) : null,
        book: r.book,
      })),
      adjudication: adjudication(),
      concurrency: Math.max(1, concurrency.value),
      paired: paired.value,
    };
    await leagues.create(config, previewPlans.value, queueNow);
    await router.push(`/tournaments/leagues/${id}`);
  } catch (e) {
    error.value = `Could not create league: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    saving.value = false;
  }
}

const section = 'border-b border-row px-3.5 py-3 last:border-b-0';
const sectionTitle = 'subhead mb-2.5';
const row = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const label = 'flex items-center justify-between gap-2 pt-1.5 text-dense text-dim';
const terse = 'text-dense text-dim';
</script>

<template>
  <div class="@container">
    <RouterLink to="/tournaments" class="mb-2 inline-block text-dense text-accent"
      >‹ Tourneys</RouterLink
    >
    <div class="grid items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_19rem]">
      <section class="min-w-0 rounded-md border border-line bg-panel">
        <div
          class="flex flex-wrap items-center gap-2 rounded-t-md border-b border-line bg-panel2 px-3.5 py-2"
        >
          <span class="subhead">New league</span>
          <span class="text-small text-dim">slice a field into strength-banded divisions</span>
        </div>

        <!-- ── field & slicing ───────────────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">Field and slicing</div>
          <RunTypeSelector class="mb-3" model-value="league" @update:model-value="onPickRunType" />
          <div
            v-if="seedSource"
            class="mb-3 flex flex-wrap items-center gap-2 rounded border border-accent-line bg-selected px-2.5 py-1.5 text-small"
          >
            <span>
              Seeded from <strong class="text-text">{{ seedSource.name }}</strong>
              <span class="num text-dim">
                ({{ count(seedSource.order.length) }} engines ·
                {{ count(seedSource.list.games) }} games)
              </span>
            </span>
            <button type="button" class="ml-auto text-accent hover:underline" @click="clearSeed">
              Use browser Ratings instead
            </button>
          </div>
          <div :class="row">
            <span :class="label">Name</span>
            <input v-model="name" :placeholder="defaultName" class="field w-full max-w-md" />
          </div>
          <div :class="row">
            <span :class="label"
              >Engines
              <HelpTip>
                Engines sorted by rating (local pool-0 Elo first, then engine metadata) and sliced
                into balanced divisions.
              </HelpTip></span
            >
            <div class="min-w-0">
              <div class="mb-1.5 flex flex-wrap items-center gap-3 text-small text-dim">
                <span class="num">
                  <b class="font-semibold text-text">{{ count(effectiveEntries.length) }}</b>
                  engines
                  <template v-if="droppedByFamily > 0">
                    ({{ count(droppedByFamily) }} older versions filtered)
                  </template>
                  <template v-if="unratedCount > 0"> · {{ count(unratedCount) }} unrated</template>
                </span>
                <span class="flex-1" />
                <label class="flex cursor-pointer items-center gap-1.5 text-dense text-text">
                  <input v-model="latestPerFamily" type="checkbox" class="accent-accent" />
                  Latest version per family
                </label>
              </div>
              <EnginePicker
                v-model="field"
                :engines="engines.list"
                :ratings="activeRatings"
                :seeds="0"
              />
            </div>
          </div>
          <div :class="row">
            <span :class="label"
              >Target size
              <HelpTip>
                Target headcount per division. Divisions stay balanced around this count rather than
                fixed Elo widths.
              </HelpTip></span
            >
            <span class="flex flex-wrap items-center gap-2">
              <input
                v-model.number="targetSize"
                type="number"
                min="2"
                class="field num no-spin w-20 text-right"
              />
              <span :class="terse">
                engines per division
                <template v-if="previewPlans.length > 0">
                  ({{ count(previewPlans.length) }}
                  {{ previewPlans.length === 1 ? 'division' : 'divisions' }})
                </template>
              </span>
            </span>
          </div>
          <div :class="row">
            <span :class="label">Cycles</span>
            <span class="flex flex-wrap items-center gap-2">
              <input
                v-model.number="cycles"
                type="number"
                min="1"
                class="field num no-spin w-20 text-right"
              />
              <span :class="terse">round robin cycles per division</span>
            </span>
          </div>
        </div>

        <!-- ── seams & seasons ───────────────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">Seams and seasons</div>
          <div :class="row">
            <span :class="label"
              >Seam link
              <HelpTip>
                How adjacent divisions connect into one rating pool. Boundary playoffs run small
                gauntlets after you confirm; Overlap duplicates bottom engines into the next
                division; None connects in Season 2+ via movers.
              </HelpTip></span
            >
            <div class="flex flex-col gap-2">
              <Segmented v-model="seamKind" :options="SEAM_OPTIONS" />
              <div v-if="seamKind !== 'none'" class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="seamCount"
                  type="number"
                  min="1"
                  class="field num no-spin w-16 text-right"
                />
                <span :class="terse">
                  {{ seamKind === 'playoff' ? 'engines per side' : 'overlapping engines' }}
                </span>
                <template v-if="seamKind === 'playoff'">
                  <input
                    v-model.number="seamPairs"
                    type="number"
                    min="1"
                    class="field num no-spin w-16 text-right"
                  />
                  <span :class="terse">pairs per playoff pairing</span>
                </template>
              </div>
            </div>
          </div>
          <div :class="row">
            <span :class="label"
              >Next season
              <HelpTip>
                Promotion/relegation moves top and bottom engines (or boundary playoff winners)
                between adjacent divisions and cascades newcomers by Elo. Re-slice rebuilds fresh
                divisions from updated Ratings Elo.
              </HelpTip></span
            >
            <div class="flex flex-col gap-2">
              <Segmented v-model="transition" :options="TRANSITION_OPTIONS" />
              <div v-if="transition === 'promo-rel'" class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="movers"
                  type="number"
                  min="1"
                  class="field num no-spin w-16 text-right"
                />
                <span :class="terse">direct movers per seam (when no playoff is played)</span>
              </div>
            </div>
          </div>
        </div>

        <!-- ── opening books by Elo band ─────────────────────────────────── -->
        <div :class="section">
          <div class="mb-2.5 flex items-center gap-2">
            <span class="subhead">Opening books by Elo band</span>
            <HelpTip>
              Stronger divisions can use sharper unbalanced books while lower bands use equal books.
              Boundary playoffs automatically pick the milder of the two adjacent books.
            </HelpTip>
            <span class="flex-1" />
            <button type="button" class="btn-sm" @click="addBookRule">+ Add band</button>
          </div>
          <div class="flex flex-col gap-2">
            <div
              v-for="(rule, idx) in bookRules"
              :key="idx"
              class="flex flex-wrap items-center gap-2 text-dense text-dim"
            >
              <template v-if="rule.minElo !== null">
                <span class="w-16 whitespace-nowrap">Top Elo ≥</span>
                <input
                  v-model.number="rule.minElo"
                  type="number"
                  class="field-sm num no-spin w-20 text-right"
                  :aria-label="`Minimum Elo for band ${idx + 1}`"
                  @input="booksEdited = true"
                />
              </template>
              <span v-else class="w-[9.5rem] whitespace-nowrap">Fallback (lower bands)</span>
              <span>→</span>
              <select
                v-model="rule.book"
                class="field-sm min-w-44"
                :aria-label="`Opening book for band ${idx + 1}`"
                @change="booksEdited = true"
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
              <button
                v-if="rule.minElo !== null"
                type="button"
                class="btn-sm"
                title="Remove band rule"
                @click="removeBookRule(idx)"
              >
                ✕
              </button>
            </div>
            <div v-if="books.usable.length === 0" class="text-small text-dim">
              No books in browser — add in
              <RouterLink to="/books" class="text-accent">Books</RouterLink>
            </div>
          </div>
        </div>

        <!-- ── game settings ─────────────────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">How each game is played</div>
          <div :class="row">
            <span :class="label">Time</span>
            <div class="min-w-0">
              <ControlPicker v-model="control" />
              <NodesControlNotice
                :control="control"
                :entrants="effectiveEntries.map((e) => e.id)"
              />
            </div>
          </div>
          <div :class="row">
            <span :class="label">Pairing</span>
            <label class="flex cursor-pointer items-center gap-1.5 pt-1 text-dense">
              <input v-model="paired" type="checkbox" class="accent-accent" />
              Paired (swap colors on each opening)
            </label>
          </div>
          <div :class="row">
            <span :class="label">Adjudication</span>
            <Segmented v-model="adjudicationChoice" :options="ADJUDICATION_OPTIONS" />
          </div>
          <div :class="row">
            <span :class="label">Concurrent</span>
            <span class="flex items-center gap-2">
              <input
                v-model.number="concurrency"
                type="number"
                min="1"
                class="field num no-spin w-20 text-right"
                @input="concurrencyEdited = true"
              />
              <span :class="terse">of {{ hardwareThreads }} threads</span>
            </span>
          </div>
        </div>
      </section>

      <!-- ── sticky Season 1 preview aside ─────────────────────────────────── -->
      <aside class="min-w-0 rounded-md border border-line bg-panel @5xl:sticky @5xl:top-3">
        <div
          class="flex items-baseline justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3 py-2"
        >
          <span class="subhead">Season 1 preview</span>
          <span class="num text-small text-dim">{{ count(totalSeasonGames) }} games</span>
        </div>
        <div class="flex flex-col gap-2.5 p-3">
          <div v-if="previewPlans.length === 0" class="text-dense text-dim">
            Select at least two engines to slice Season 1 divisions.
          </div>
          <template v-else>
            <div
              v-for="div in previewPlans"
              :key="div.index"
              class="rounded border border-line bg-panel2 px-2.5 py-2 text-small"
            >
              <div class="flex items-baseline justify-between gap-2">
                <strong class="text-dense text-text">{{ div.name }}</strong>
                <span class="num text-dim">
                  {{ count(div.entrants.length) }} ·
                  <template v-if="div.eloMin !== null && div.eloMax !== null">
                    {{ count(div.eloMin) }}–{{ count(div.eloMax) }}
                  </template>
                  <template v-else>unrated</template>
                </span>
              </div>
              <div class="mt-1.5 flex items-center gap-1.5">
                <select
                  :value="div.book"
                  class="field-sm min-w-0 flex-1"
                  :aria-label="`Opening book for ${div.name}`"
                  @change="setDivisionBook(div.index, ($event.target as HTMLSelectElement).value)"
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
                <span class="num shrink-0 text-faint"
                  >{{ count(divisionGames(div.entrants.length)) }}g</span
                >
              </div>
              <div v-if="div.warnings.length > 0" class="mt-1.5 flex flex-wrap gap-1">
                <span
                  v-for="(w, wi) in div.warnings"
                  :key="wi"
                  class="tag tone-warn"
                  :title="
                    w.kind === 'wide-span'
                      ? `Rated engines in ${div.name} span ${count(w.span)} Elo`
                      : `Multiple ${w.family} builds in ${div.name}: ${w.engines.join(', ')}`
                  "
                >
                  {{
                    w.kind === 'wide-span'
                      ? `wide span (${count(w.span)})`
                      : `same family: ${w.family}`
                  }}
                </span>
              </div>
            </div>
          </template>

          <div v-if="error" class="text-dense text-bad">{{ error }}</div>

          <button
            type="button"
            class="btn-primary w-full"
            :disabled="!canCreate"
            @click="submit(true)"
          >
            {{ saving ? 'Creating…' : `Create & queue Season 1` }}
          </button>
          <button type="button" class="btn w-full" :disabled="!canCreate" @click="submit(false)">
            Create draft (do not queue)
          </button>
        </div>
      </aside>
    </div>
  </div>
</template>
