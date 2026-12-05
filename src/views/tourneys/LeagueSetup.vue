<script setup lang="ts">
/**
 * Setup form for a new League: choose engines (with optional Latest version per family filter),
 * target division headcount, seam link, transition mode, Elo-band opening books, and live Season 1
 * slice preview before queuing or saving as a draft.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import { resolveControl } from '../../chess/clock.ts';
import type { Rules } from '../../chess/game.ts';
import { lacking960 } from '../../engine/cache.ts';
import { familyOf, ratingsByEngine } from '../../engine/filter.ts';
import { gamesPerPair, plannedGames } from '../../match/format.ts';
import {
  bookForBand,
  defaultBookRules,
  divisionWarnings,
  fallbackFamily,
  filterLatestPerFamily,
  sliceDivisions,
  type BookRule,
  type DivisionPlan,
  type LeagueConfig,
  type LeagueEntry,
  type SeamKind,
  type TransitionKind,
} from '../../match/league.ts';
import { rate, type RatingList } from '../../ratings/list.ts';
import { isForfeitReason, type ScannedGame } from '../../ratings/scan.ts';
import { makeId } from '../../storage/id.ts';
import { useBooks } from '../../stores/books.ts';
import { useEngines } from '../../stores/engines.ts';
import { standingsNamesOf, useLeagues } from '../../stores/leagues.ts';
import { useRatings } from '../../stores/ratings.ts';
import { useTournaments } from '../../stores/tournaments.ts';
import { count, signed, spanText } from '../../ui/format.ts';
import DivisionWarnings from './DivisionWarnings.vue';
import { gameMs, plannedMs } from './estimate.ts';
import EnginePicker from './EnginePicker.vue';
import LeagueConfigFields from './LeagueConfigFields.vue';
import RunTypeSelector from './RunTypeSelector.vue';
import { referenceEloOf } from './picker.ts';
import { chess960Block } from './show.ts';
import type { RunTypeId } from './runTypes.ts';
import { choiceToAdjudication, defaultConcurrency, type AdjudicationChoice } from './setupForm.ts';

const engines = useEngines();
const books = useBooks();
const ratings = useRatings();
const tournaments = useTournaments();
const leagues = useLeagues();
const route = useRoute();
const router = useRouter();

// ── seed tournament import ──────────────────────────────────────────────────

const seedSource = ref<{
  id: string;
  name: string;
  /** the seed tournament's rules: it seeds only a league under the same rules */
  rules: Rules;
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
      forfeit: score !== 0.5 && isForfeitReason(g.reason),
      round: `${g.pair + 1}.${g.game + 1}`,
      control: item.config.control,
      rules: item.config.rules,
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
    ratings.anchorsOf(item.config.rules),
  );
  const standings = standingsNamesOf(item);
  const uniqueOrder = [...new Set([...standings, ...item.config.entrants])];
  seedSource.value = {
    id: seedId,
    name: item.config.name,
    rules: item.config.rules,
    list,
    order: uniqueOrder,
  };
  rules.value = item.config.rules;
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

// ── form state ──────────────────────────────────────────────────────────────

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
const adjudicationChoice = ref<AdjudicationChoice>('standard');
const paired = ref(true);
const concurrency = ref(defaultConcurrency(control.value, hardwareThreads));
const concurrencyEdited = ref(false);
const bookRules = ref<BookRule[]>(defaultBookRules(new Set()));
const rules = ref<Rules>('standard');
const c960 = computed(() => rules.value === 'chess960');
/** optional per-division book overrides edited in the preview */
const bookOverrides = ref(new Map<number, string>());
const saving = ref(false);
const error = ref('');

watch(control, (next) => {
  if (!concurrencyEdited.value) concurrency.value = defaultConcurrency(next, hardwareThreads);
});

// ── ratings & Season 1 slicing ──────────────────────────────────────────────

/** the seed tournament, while the league's rules are its rules */
const seed = computed(() => (seedSource.value?.rules === rules.value ? seedSource.value : null));
/** the browser's Ratings under the league's rules */
const rulesRatings = computed(() => ratings.defaultList(rules.value));
const activeRatings = computed(() => seed.value?.list ?? rulesRatings.value);
const engineMap = computed(() => new Map(engines.list.map((e) => [e.id, e])));
const defaultRatingsMap = computed(() => ratingsByEngine(rulesRatings.value));
const seedRatingsMap = computed(() => (seed.value ? ratingsByEngine(seed.value.list) : null));

/**
 * Each engine of the field with the Elo it is seeded by. A Chess960 league seeds from the Chess960
 * Ratings pool alone: metadata rates standard chess, so an engine with no Chess960 rating is unrated.
 */
const rawEntries = computed<LeagueEntry[]>(() => {
  const seen = new Set<string>();
  const out: LeagueEntry[] = [];
  const anchoredSeed = seed.value?.list.anchored === true;
  for (const id of field.value) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = engineMap.value.get(id);
    const row = anchoredSeed ? seedRatingsMap.value?.get(id)?.row : undefined;
    const elo =
      row && row.pool === 0
        ? Math.round(row.elo)
        : e
          ? (referenceEloOf(e, defaultRatingsMap.value, rules.value)?.elo ?? null)
          : null;
    out.push({
      id,
      family: e ? familyOf(e) : fallbackFamily(id),
      elo,
      version: e?.version ?? id,
    });
  }
  return out;
});

const effectiveEntries = computed(() =>
  latestPerFamily.value ? filterLatestPerFamily(rawEntries.value) : rawEntries.value,
);
const effectiveById = computed(() => new Map(effectiveEntries.value.map((e) => [e.id, e])));
const droppedByFamily = computed(() => rawEntries.value.length - effectiveEntries.value.length);
const unratedCount = computed(() => effectiveEntries.value.filter((e) => e.elo === null).length);

const posInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 1;

const basePlans = computed<DivisionPlan[]>(() => {
  const from = seed.value;
  const sliceCfg = {
    targetSize: posInt(targetSize.value) ? Math.max(2, targetSize.value) : 16,
    seam: {
      kind: seamKind.value,
      count: posInt(seamCount.value) ? seamCount.value : 2,
      pairs: posInt(seamPairs.value) ? seamPairs.value : 4,
    },
    bookRules: bookRules.value,
    rules: rules.value,
  };
  if (from && !from.list.anchored) {
    // Slice by seed standings order without feeding relative ratings into absolute Elo book bands.
    const orderIdx = new Map(from.order.map((id, idx) => [id, idx]));
    const sliceEntries: LeagueEntry[] = effectiveEntries.value.map((e) => {
      const idx = orderIdx.get(e.id);
      return idx !== undefined ? { ...e, elo: 1_000_000 - idx } : e;
    });
    return sliceDivisions(sliceEntries, sliceCfg).map((p) => {
      const elos: number[] = [];
      for (const id of p.entrants) {
        const refElo = effectiveById.value.get(id)?.elo;
        if (refElo !== null && refElo !== undefined && Number.isFinite(refElo)) elos.push(refElo);
      }
      const eloMin = elos.length > 0 ? Math.round(Math.min(...elos)) : null;
      const eloMax = elos.length > 0 ? Math.round(Math.max(...elos)) : null;
      return {
        ...p,
        eloMin,
        eloMax,
        // a Chess960 league plays its built-in starts in every division
        book: c960.value ? '' : bookForBand(eloMax, bookRules.value),
        warnings: divisionWarnings(p.entrants, effectiveById.value),
      };
    });
  }
  return sliceDivisions(effectiveEntries.value, sliceCfg);
});

watch(
  [bookRules, () => basePlans.value.length],
  () => {
    if (bookOverrides.value.size > 0) bookOverrides.value = new Map();
  },
  { deep: true },
);

const previewPlans = computed(() =>
  basePlans.value.map((p) => {
    const override = c960.value ? undefined : bookOverrides.value.get(p.index);
    return override !== undefined ? { ...p, book: override } : p;
  }),
);

/** the engines a Chess960 league cannot be created with; none under standard rules */
const lacks960 = computed(() =>
  c960.value
    ? lacking960(
        effectiveEntries.value.map((e) => e.id),
        engines.inspections,
      )
    : [],
);

function relativeSpread(entrants: readonly string[]): string | null {
  if (!seed.value || seed.value.list.anchored) return null;
  const rels: number[] = [];
  for (const id of entrants) {
    const row = seedRatingsMap.value?.get(id)?.row;
    if (row && row.pool === 0 && Number.isFinite(row.elo)) rels.push(Math.round(row.elo));
  }
  if (rels.length === 0) return null;
  return `${signed(Math.min(...rels), 0)} to ${signed(Math.max(...rels), 0)} rel`;
}

// ── validation & submit ─────────────────────────────────────────────────────

const divisionGames = (entrants: number) =>
  plannedGames(
    { kind: 'roundrobin', cycles: posInt(cycles.value) ? cycles.value : 1 },
    entrants,
    paired.value,
  );
const totalSeasonGames = computed(() =>
  previewPlans.value.reduce((t, p) => t + divisionGames(p.entrants.length), 0),
);
/** the season's time, its divisions played one after another as the queue plays them */
const seasonTime = computed(() => {
  let ms = 0;
  for (const p of previewPlans.value) {
    const e = plannedMs(
      {
        format: { kind: 'roundrobin', cycles: posInt(cycles.value) ? cycles.value : 1 },
        entrants: p.entrants,
        paired: paired.value,
        concurrency: concurrency.value,
        control: control.value,
      },
      tournaments.lengths,
    );
    if (!e) return '';
    ms += e.ms;
  }
  if (ms === 0) return '';
  const tc = resolveControl(control.value);
  return `≈ ${spanText(ms)}${tc && gameMs(tc) === null ? ' by past games' : ''}`;
});
const defaultName = computed(() =>
  previewPlans.value.length > 0
    ? `League (${effectiveEntries.value.length} engines)`
    : 'New league',
);
const validationError = computed(() => {
  if (!resolveControl(control.value)) return 'Invalid time control.';
  if (!posInt(targetSize.value) || targetSize.value < 2) {
    return 'Target size must be a whole number ≥ 2.';
  }
  if (!posInt(cycles.value)) return 'Cycles must be a whole number ≥ 1.';
  if (seamKind.value !== 'none' && !posInt(seamCount.value)) {
    return 'Seam engine count must be a whole number ≥ 1.';
  }
  if (seamKind.value === 'playoff' && !posInt(seamPairs.value)) {
    return 'Playoff pairs must be a whole number ≥ 1.';
  }
  if (transition.value === 'promo-rel' && !posInt(movers.value)) {
    return 'Direct movers must be a whole number ≥ 1.';
  }
  if (!posInt(concurrency.value)) return 'Concurrent games must be a whole number ≥ 1.';
  if (!c960.value && bookRules.value.some((r) => r.minElo !== null && !Number.isFinite(r.minElo))) {
    return 'Every Elo band threshold must be a finite number.';
  }
  if (!c960.value) {
    for (const r of bookRules.value) {
      const err = books.rulesError(r.book, rules.value);
      if (err) return err;
    }
  }
  return chess960Block(lacks960.value);
});
const canCreate = computed(
  () => !saving.value && previewPlans.value.length > 0 && !validationError.value,
);

function setDivisionBook(index: number, book: string): void {
  bookOverrides.value = new Map([...bookOverrides.value, [index, book]]);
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
      targetSize: targetSize.value,
      cycles: cycles.value,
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
        minElo: r.minElo !== null ? Math.round(r.minElo) : null,
        book: r.book,
      })),
      rules: rules.value,
      adjudication: choiceToAdjudication(adjudicationChoice.value),
      concurrency: concurrency.value,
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

        <LeagueConfigFields
          v-model:target-size="targetSize"
          v-model:cycles="cycles"
          v-model:seam-kind="seamKind"
          v-model:seam-count="seamCount"
          v-model:seam-pairs="seamPairs"
          v-model:transition="transition"
          v-model:movers="movers"
          v-model:book-rules="bookRules"
          v-model:rules="rules"
          :lacks960="lacks960"
          v-model:control="control"
          v-model:paired="paired"
          v-model:latest-per-family="latestPerFamily"
          v-model:adjudication="adjudicationChoice"
          v-model:concurrency="concurrency"
          :entrants="effectiveEntries.map((e) => e.id)"
          :division-count="previewPlans.length"
          @books-edited="booksEdited = true"
          @concurrency-edited="concurrencyEdited = true"
        >
          <template #field>
            <RunTypeSelector
              class="mb-3"
              model-value="league"
              @update:model-value="onPickRunType"
            />
            <div
              v-if="seed"
              class="mb-3 flex flex-wrap items-center gap-2 rounded border border-accent-line bg-selected px-2.5 py-1.5 text-small"
            >
              <span>
                Seeded from <strong class="text-text">{{ seed.name }}</strong>
                <span class="num text-dim">
                  ({{ count(seed.order.length) }} engines ·
                  {{ count(seed.list.games) }} games<template v-if="!seed.list.anchored">
                    · unanchored, sliced by standings</template
                  >)
                </span>
              </span>
              <button type="button" class="ml-auto text-accent hover:underline" @click="clearSeed">
                Use browser Ratings instead
              </button>
            </div>
            <div class="form-row">
              <span class="form-label">Name</span>
              <input v-model="name" :placeholder="defaultName" class="field w-full max-w-md" />
            </div>
            <div class="form-row">
              <span class="form-label"
                >Engines
                <HelpTip>
                  <template v-if="c960">
                    Engines sorted by their Chess960 Ratings Elo and sliced into balanced divisions;
                    an engine with no Chess960 rating is unrated.
                  </template>
                  <template v-else>
                    Engines sorted by rating (local pool-0 Elo first, then engine metadata) and
                    sliced into balanced divisions.
                  </template>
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
                    <template v-if="unratedCount > 0">
                      · {{ count(unratedCount) }} unrated<template v-if="c960">
                        in the Chess960 pool</template
                      ></template
                    >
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
          </template>
        </LeagueConfigFields>
      </section>

      <!-- ── sticky Season 1 preview aside ─────────────────────────────────── -->
      <aside class="min-w-0 rounded-md border border-line bg-panel @5xl:sticky @5xl:top-3">
        <div
          class="flex items-baseline justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3 py-2"
        >
          <span class="subhead">Season 1 preview</span>
          <span class="num text-small text-dim"
            >{{ count(totalSeasonGames) }} games<template v-if="seasonTime">
              · {{ seasonTime }}</template
            ></span
          >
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
                  <template v-else-if="relativeSpread(div.entrants)">
                    {{ relativeSpread(div.entrants) }}
                  </template>
                  <template v-else>unrated</template>
                </span>
              </div>
              <div class="mt-1.5 flex items-center gap-1.5">
                <span v-if="c960" class="min-w-0 flex-1 text-dim">Chess960 starts</span>
                <select
                  v-else
                  :value="div.book"
                  class="field-sm min-w-0 flex-1"
                  :aria-label="`Opening book for ${div.name}`"
                  @change="setDivisionBook(div.index, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">Standard</option>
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
                <DivisionWarnings :warnings="div.warnings" :division-name="div.name" />
              </div>
            </div>
          </template>

          <div v-if="validationError" class="text-dense text-warn">{{ validationError }}</div>
          <div v-if="error" class="text-dense text-bad">{{ error }}</div>

          <button
            type="button"
            class="btn-primary w-full"
            :disabled="!canCreate"
            @click="submit(true)"
          >
            {{ saving ? 'Creating…' : 'Create & queue Season 1' }}
          </button>
          <button type="button" class="btn w-full" :disabled="!canCreate" @click="submit(false)">
            Create draft (do not queue)
          </button>
        </div>
      </aside>
    </div>
  </div>
</template>
