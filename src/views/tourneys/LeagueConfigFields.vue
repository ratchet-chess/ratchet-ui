<script setup lang="ts">
/**
 * Shared League configuration form sections used by `LeagueSetup` and `LeagueSettingsTab`:
 * slicing parameters, seam and season transitions, Elo-band opening books, and per-game settings.
 */
import { computed } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Segmented from '../../components/Segmented.vue';
import type { Rules } from '../../chess/game.ts';
import type { Lacks960 } from '../../engine/cache.ts';
import type { BookRule, SeamKind, TransitionKind } from '../../match/league.ts';
import { useBooks } from '../../stores/books.ts';
import { count } from '../../ui/format.ts';
import Chess960Notice from './Chess960Notice.vue';
import ControlPicker from './ControlPicker.vue';
import NodesControlNotice from './NodesControlNotice.vue';
import { ADJUDICATION_OPTIONS, RULES_OPTIONS } from './setupForm.ts';

const props = withDefaults(
  defineProps<{
    /** Entrants passed to `NodesControlNotice` when a fixed-node control is selected. */
    entrants: readonly string[];
    /** Current number of sliced divisions; shown beside Target size when positive. */
    divisionCount?: number;
    /** Renders the `Latest version per family` toggle inside the first section when true. */
    showLatestPerFamily?: boolean;
    /** Heading for the first section (before Target size and Cycles). */
    firstSectionTitle?: string;
    /** the engines a Chess960 league cannot be created with, which `Chess960Notice` shows */
    lacks960?: readonly { id: string; why: Lacks960 }[];
    /** shows the Rules as text: a created league keeps its rules */
    rulesLocked?: boolean;
  }>(),
  {
    divisionCount: 0,
    showLatestPerFamily: false,
    firstSectionTitle: 'Field and slicing',
    lacks960: () => [],
    rulesLocked: false,
  },
);

const emit = defineEmits<{
  booksEdited: [];
  concurrencyEdited: [];
}>();

const targetSize = defineModel<number>('targetSize', { required: true });
const cycles = defineModel<number>('cycles', { required: true });
const seamKind = defineModel<SeamKind>('seamKind', { required: true });
const seamCount = defineModel<number>('seamCount', { required: true });
const seamPairs = defineModel<number>('seamPairs', { required: true });
const transition = defineModel<TransitionKind>('transition', { required: true });
const movers = defineModel<number>('movers', { required: true });
const bookRules = defineModel<BookRule[]>('bookRules', { required: true });
const rules = defineModel<Rules>('rules', { required: true });
const control = defineModel<string>('control', { required: true });
const paired = defineModel<boolean>('paired', { required: true });
const latestPerFamily = defineModel<boolean>('latestPerFamily', { required: true });
const adjudication = defineModel<'standard' | 'draw' | 'none'>('adjudication', { required: true });
const concurrency = defineModel<number>('concurrency', { required: true });

const books = useBooks();
const hardwareThreads = navigator.hardwareConcurrency || 2;

const safeConcurrency = computed(() =>
  Number.isInteger(concurrency.value) && concurrency.value >= 1 ? concurrency.value : 1,
);

const SEAM_OPTIONS: { value: SeamKind; label: string }[] = [
  { value: 'playoff', label: 'Boundary playoff' },
  { value: 'overlap', label: 'Overlap' },
  { value: 'none', label: 'None' },
];
const TRANSITION_OPTIONS: { value: TransitionKind; label: string }[] = [
  { value: 'promo-rel', label: 'Promotion / relegation' },
  { value: 'reslice', label: 'Re-slice by Elo' },
];

function addBookRule(): void {
  const nonFallback = bookRules.value.filter((r) => r.minElo !== null);
  const fallback = bookRules.value.filter((r) => r.minElo === null);
  const lowest = nonFallback.reduce(
    (m, r) => (r.minElo !== null && Number.isFinite(r.minElo) ? Math.min(m, r.minElo) : m),
    2400,
  );
  bookRules.value = [
    ...nonFallback,
    { minElo: Math.max(800, lowest - 400), book: '' },
    ...fallback,
  ];
  emit('booksEdited');
}

function removeBookRule(idx: number): void {
  bookRules.value = bookRules.value.filter((_, i) => i !== idx);
  emit('booksEdited');
}

function setRuleMinElo(idx: number, raw: string): void {
  const n = raw.trim() === '' ? Number.NaN : Number(raw);
  bookRules.value = bookRules.value.map((r, i) => (i === idx ? { ...r, minElo: n } : r));
  emit('booksEdited');
}

function setRuleBook(idx: number, book: string): void {
  bookRules.value = bookRules.value.map((r, i) => (i === idx ? { ...r, book } : r));
  emit('booksEdited');
}

const section = 'border-b border-row px-3.5 py-3 last:border-b-0';
const sectionTitle = 'subhead mb-2.5';
const row = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const label = 'flex items-center justify-between gap-2 pt-1.5 text-dense text-dim';
const terse = 'text-dense text-dim';
</script>

<template>
  <!-- ── field & slicing ─────────────────────────────────────────────────── -->
  <div :class="section">
    <div :class="sectionTitle">{{ props.firstSectionTitle }}</div>
    <slot name="field" />
    <div v-if="props.showLatestPerFamily" :class="row">
      <span :class="label"
        >Family filter
        <HelpTip>
          When slicing or re-slicing, keep only the latest version of each engine family.
        </HelpTip></span
      >
      <label class="flex cursor-pointer items-center gap-2 pt-1 text-dense">
        <input v-model="latestPerFamily" type="checkbox" class="accent-accent" />
        <span :class="latestPerFamily ? 'text-text' : 'text-dim'">Latest version per family</span>
      </label>
    </div>
    <div :class="row">
      <span :class="label"
        >Target size
        <HelpTip>
          Target headcount per division. Divisions stay balanced around this count rather than fixed
          Elo widths.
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
          <template v-if="props.divisionCount > 0">
            (<span class="num">{{ count(props.divisionCount) }}</span>
            {{ props.divisionCount === 1 ? 'division' : 'divisions' }})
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

  <!-- ── seams & seasons ─────────────────────────────────────────────────── -->
  <div :class="section">
    <div :class="sectionTitle">Seams and seasons</div>
    <div :class="row">
      <span :class="label"
        >Seam link
        <HelpTip>
          How adjacent divisions connect into one rating pool. Boundary playoffs run small gauntlets
          after you confirm; Overlap duplicates bottom engines into the next division; None connects
          in Season 2+ via movers.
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
          Promotion/relegation moves top and bottom engines (or boundary playoff winners) between
          adjacent divisions and cascades newcomers by Elo. Re-slice rebuilds fresh divisions from
          updated Ratings Elo.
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

  <!-- ── opening books by Elo band ───────────────────────────────────────── -->
  <div :class="section">
    <template v-if="rules === 'chess960'">
      <div class="subhead mb-2.5">Opening books by Elo band</div>
      <div class="text-dense text-dim">
        Every division plays the Chess960 starts (0–959); book bands apply to Chess only.
      </div>
    </template>
    <template v-else>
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
              :value="Number.isFinite(rule.minElo) ? rule.minElo : ''"
              type="number"
              class="field-sm num no-spin w-20 text-right"
              :aria-label="`Minimum Elo for band ${idx + 1}`"
              @input="setRuleMinElo(idx, ($event.target as HTMLInputElement).value)"
            />
          </template>
          <span v-else class="w-[9.5rem] whitespace-nowrap">Fallback (lower bands)</span>
          <span>→</span>
          <select
            :value="rule.book"
            class="field-sm min-w-44"
            :aria-label="`Opening book for band ${idx + 1}`"
            @change="setRuleBook(idx, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">Standard</option>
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
    </template>
  </div>

  <!-- ── game settings ───────────────────────────────────────────────────── -->
  <div :class="section">
    <div :class="sectionTitle">How each game is played</div>
    <div :class="row">
      <span :class="label"
        >Rules
        <HelpTip>
          A <b>Chess960</b> league seeds from the Chess960 Ratings pool and plays the 960 starts.
          Every engine must pass the Chess960 check.
        </HelpTip></span
      >
      <div class="min-w-0">
        <div v-if="rulesLocked" class="pt-1.5 text-dense">
          {{ rules === 'chess960' ? 'Chess960' : 'Chess' }}
        </div>
        <Segmented v-else v-model="rules" :options="RULES_OPTIONS" />
        <Chess960Notice :lacks="props.lacks960" action="Create" />
      </div>
    </div>
    <div :class="row">
      <span :class="label">Time</span>
      <div class="min-w-0">
        <ControlPicker v-model="control" :concurrency="safeConcurrency" />
        <NodesControlNotice :control="control" :entrants="props.entrants" />
      </div>
    </div>
    <div :class="row">
      <span :class="label"
        >Colors
        <HelpTip>
          <b>On</b>: each opening twice with colors swapped (a <b>pair</b>), canceling opening bias
          (pentanomial stats).<br />
          <b>Off</b>: one game per opening, alternating colors (trinomial stats; requires a balanced
          book).
        </HelpTip></span
      >
      <label class="flex cursor-pointer items-center gap-2 pt-1 text-dense">
        <input v-model="paired" type="checkbox" class="accent-accent" />
        <span :class="paired ? 'text-text' : 'text-dim'">{{
          paired ? 'Paired (swap colors)' : 'Single game per opening'
        }}</span>
      </label>
    </div>
    <div :class="row">
      <span :class="label"
        >Adjudication
        <HelpTip>
          <b>Draw</b>: from move 40, after 8 consecutive moves within 10 cp. <b>Resign</b>: after 3
          moves at −600 cp or worse.
        </HelpTip></span
      >
      <Segmented v-model="adjudication" :options="ADJUDICATION_OPTIONS" />
    </div>
    <div :class="row">
      <span :class="label">Concurrent</span>
      <span class="flex items-center gap-2">
        <input
          v-model.number="concurrency"
          type="number"
          min="1"
          class="field num no-spin w-20 text-right"
          @input="emit('concurrencyEdited')"
        />
        <span class="num" :class="terse">of {{ hardwareThreads }} threads</span>
      </span>
    </div>
  </div>
</template>
