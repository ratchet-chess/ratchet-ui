<script setup lang="ts">
/**
 * Next season tab of `LeaguePage`: preview Season N+1 transitions (promotion/relegation or
 * re-slice by Elo), add newcomers without discarding manual edits, move or retire engines, and
 * queue contiguous surviving divisions.
 */
import { computed, ref, watch } from 'vue';
import Panel from '../../components/Panel.vue';
import Segmented from '../../components/Segmented.vue';
import { plannedGames } from '../../match/format.ts';
import {
  divisionWarnings,
  fallbackFamily,
  planNextSeason,
  type DivisionPlan,
  type EntrantTag,
  type LeagueEntry,
  type TransitionKind,
} from '../../match/league.ts';
import type { RatingList } from '../../ratings/list.ts';
import { useBooks } from '../../stores/books.ts';
import { useEngines } from '../../stores/engines.ts';
import { seasonStandings, type LeagueItem } from '../../stores/leagues.ts';
import { useRatings } from '../../stores/ratings.ts';
import type { Item } from '../../stores/tournaments.ts';
import { lacking960 } from '../../engine/cache.ts';
import { count } from '../../ui/format.ts';
import Chess960Notice from './Chess960Notice.vue';
import DivisionWarnings from './DivisionWarnings.vue';
import EngineCombo from './EngineCombo.vue';

const props = defineProps<{
  league: LeagueItem;
  tournamentMap: ReadonlyMap<string, Item>;
  allEntriesMap: ReadonlyMap<string, LeagueEntry>;
  leagueRatings: RatingList;
  busy: string;
}>();

const emit = defineEmits<{
  queue: [plans: DivisionPlan[]];
}>();

const engines = useEngines();
const books = useBooks();
const ratings = useRatings();

const TRANSITION_OPTIONS: { value: TransitionKind; label: string }[] = [
  { value: 'promo-rel', label: 'Promotion / relegation' },
  { value: 'reslice', label: 'Re-slice by Elo' },
];

const TAG_LABELS: Record<EntrantTag, string> = {
  promoted: 'Promoted',
  relegated: 'Relegated',
  new: 'New',
};

const tagClass = (t: EntrantTag): string =>
  t === 'promoted' ? 'tone-good' : t === 'relegated' ? 'tone-bad' : 'tone-accent';

const c960 = computed(() => props.league.config.rules === 'chess960');
const nextTransition = ref<TransitionKind>(props.league.config.transition);
const newcomers = ref<string[]>([]);
const retired = ref<string[]>([]);
const addNewcomerId = ref('');
const manualPlans = ref<DivisionPlan[] | null>(null);

watch(
  () => props.league.seasons.length,
  () => {
    resetNextPreview();
  },
);

const nextRatingsMap = computed(() => {
  const map = new Map<string, number>();
  for (const r of props.leagueRatings.rows) {
    if (props.leagueRatings.anchored && r.pool === 0) map.set(r.name, Math.round(r.elo));
  }
  // a Chess960 league rates by its own games alone: the Ratings list is standard chess's
  if (c960.value) return map;
  for (const r of ratings.defaultList.rows) {
    if (!map.has(r.name) && ratings.defaultList.anchored && r.pool === 0) {
      map.set(r.name, Math.round(r.elo));
    }
  }
  return map;
});

const entriesForWarnings = computed(() => {
  const map = new Map<string, LeagueEntry>(props.allEntriesMap);
  for (const [id, elo] of nextRatingsMap.value) {
    const base = map.get(id);
    map.set(id, base ? { ...base, elo } : { id, family: fallbackFamily(id), elo });
  }
  return map;
});

const computedNextPlans = computed<DivisionPlan[]>(() => {
  const latest = props.league.seasons.at(-1);
  if (!latest) return [];
  const { divisions: divStandings, playoffs: poStandings } = seasonStandings(
    latest,
    props.tournamentMap,
  );
  const newcomerEntries: LeagueEntry[] = newcomers.value.map((id) => {
    const base = props.allEntriesMap.get(id);
    return (
      base ?? {
        id,
        family: fallbackFamily(id),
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
    allById: props.allEntriesMap,
    config: { ...props.league.config, transition: nextTransition.value },
  });
});

const activeNextPlans = computed(() => manualPlans.value ?? computedNextPlans.value);

const underfilledDivisions = computed(() =>
  activeNextPlans.value.filter((p) => p.entrants.length < 2),
);
const survivingDivisionCount = computed(
  () => activeNextPlans.value.length - underfilledDivisions.value.length,
);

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
    const e = nextRatingsMap.value.get(id) ?? props.allEntriesMap.get(id)?.elo;
    if (e !== null && e !== undefined && Number.isFinite(e)) elos.push(e);
  }
  plan.eloMin = elos.length > 0 ? Math.round(Math.min(...elos)) : null;
  plan.eloMax = elos.length > 0 ? Math.round(Math.max(...elos)) : null;
  plan.warnings = divisionWarnings(plan.entrants, entriesForWarnings.value);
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
  if (manualPlans.value) {
    const alreadyIn = manualPlans.value.some((d) => d.entrants.includes(id));
    const target = manualPlans.value.at(-1);
    if (!alreadyIn && target) {
      target.entrants = [...target.entrants, id];
      target.tags[id] = 'new';
      refreshPlanStats(target);
    } else if (!target) {
      manualPlans.value = null;
    }
  }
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

const panelNote = computed(() => {
  const divPart =
    underfilledDivisions.value.length > 0
      ? `${count(survivingDivisionCount.value)} of ${count(activeNextPlans.value.length)} divisions`
      : `${count(activeNextPlans.value.length)} ${activeNextPlans.value.length === 1 ? 'division' : 'divisions'}`;
  return `${divPart} · ${count(nextSeasonGames.value)} games`;
});

function eloLabel(id: string): string {
  const rated = nextRatingsMap.value.get(id);
  if (rated !== undefined) return count(rated);
  const meta = props.allEntriesMap.get(id)?.elo;
  return meta !== null && meta !== undefined ? count(meta) : '—';
}

/** the engines a Chess960 season cannot be queued with; none under standard rules */
const lacks960 = computed(() =>
  c960.value
    ? lacking960(
        activeNextPlans.value.flatMap((p) => p.entrants),
        engines.inspections,
      )
    : [],
);

function queueNext(): void {
  const valid = activeNextPlans.value
    .filter((p) => p.entrants.length >= 2)
    .map((p, k): DivisionPlan => ({
      ...p,
      index: k,
      name: `Division ${k + 1}`,
      entrants: [...p.entrants],
      tags: { ...p.tags },
      warnings: [...p.warnings],
    }));
  if (valid.length === 0 || props.busy || lacks960.value.length > 0) return;
  emit('queue', valid);
}
</script>

<template>
  <Panel :title="`Preview Season ${nextSeasonNumber}`" :note="panelNote">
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
        :disabled="Boolean(busy) || survivingDivisionCount === 0 || lacks960.length > 0"
        @click="queueNext"
      >
        {{ busy || `Queue Season ${nextSeasonNumber}` }}
      </button>
    </div>

    <div v-if="lacks960.length > 0" class="border-b border-line px-3 pb-2">
      <Chess960Notice :lacks="lacks960" :action="`Queue Season ${nextSeasonNumber}`" />
    </div>

    <div
      v-if="underfilledDivisions.length > 0"
      class="border-b border-warn-line bg-warn-bg px-3 py-1.5 text-small text-warn"
    >
      {{ count(underfilledDivisions.length) }}
      {{ underfilledDivisions.length === 1 ? 'division has' : 'divisions have' }} fewer than 2
      engines ({{ underfilledDivisions.map((d) => d.name).join(', ') }}) and will be skipped when
      queuing; remaining divisions will be renumbered sequentially.
    </div>

    <div class="grid gap-2.5 p-2.5 @4xl:grid-cols-2">
      <div
        v-for="(div, dIdx) in activeNextPlans"
        :key="div.index"
        class="rounded-md border bg-panel2 px-3 py-2"
        :class="div.entrants.length < 2 ? 'border-warn-line' : 'border-line'"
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
          <span v-if="c960" class="text-small text-dim">Chess960 starts</span>
          <select
            v-else
            :value="div.book"
            class="field-sm max-w-44"
            :aria-label="`Book for ${div.name}`"
            @change="setNextBook(dIdx, ($event.target as HTMLSelectElement).value)"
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
        </div>

        <div
          v-if="div.entrants.length < 2"
          class="mb-1.5 rounded border border-warn-line bg-warn-bg px-2 py-1 text-small text-warn"
        >
          Needs at least 2 engines — skipped when queuing.
        </div>

        <div v-if="div.warnings.length > 0" class="mb-1.5 flex flex-wrap gap-1">
          <DivisionWarnings :warnings="div.warnings" :division-name="div.name" />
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
                TAG_LABELS[div.tags[id]]
              }}</span>
            </span>
            <span class="text-dim">{{ eloLabel(id) }}</span>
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
