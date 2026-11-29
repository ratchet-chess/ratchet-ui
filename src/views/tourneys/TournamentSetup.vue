<script setup lang="ts">
/**
 * The setup of a new match or tournament: the form in sections beside a summary with Start. It
 * starts from the user's starting template, or from a tournament it clones (`?from=<id>`).
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import OpeningSelect from '../../components/OpeningSelect.vue';
import Segmented from '../../components/Segmented.vue';
import { resolveControl } from '../../chess/clock.ts';
import { familyOf, ratingsByEngine } from '../../engine/filter.ts';
import { STANDARD_ADJUDICATION, type Adjudication } from '../../match/adjudicate.ts';
import {
  defaultMultiElimRounds,
  mayUnpair,
  plannedGames,
  type Format,
  type TournamentConfig,
} from '../../match/format.ts';
import { sprtGames } from '../../match/stats.ts';
import { makeId } from '../../storage/id.ts';
import { useBooks } from '../../stores/books.ts';
import { defaultEngine, useEngines } from '../../stores/engines.ts';
import { useRatings } from '../../stores/ratings.ts';
import { useSettings, type Setup } from '../../stores/settings.ts';
import { useTournaments } from '../../stores/tournaments.ts';
import ControlPicker from './ControlPicker.vue';
import EngineCombo from './EngineCombo.vue';
import EnginePicker from './EnginePicker.vue';
import NodesControlNotice from './NodesControlNotice.vue';
import RunTypeSelector from './RunTypeSelector.vue';
import { groupOf } from './overview.ts';
import { isFormatKind, type RunTypeId } from './runTypes.ts';
import { autoLadder, referenceEloOf, type LadderRung } from './picker.ts';
import { cloneName } from './show.ts';

const tournaments = useTournaments();
const engines = useEngines();
const books = useBooks();
const ratings = useRatings();
const settings = useSettings();
const route = useRoute();
const router = useRouter();

// ── the form's values ──────────────────────────────────────────────────────
const hardwareThreads = navigator.hardwareConcurrency || 2;
const kind = ref<Format['kind']>('match');
const name = ref('');
const tested = ref('');
const base = ref('');
/** a tournament's field, in seeding order; an engine may appear twice */
const field = ref<string[]>([]);
/** a fixed match's openings, or an SPRT's cap */
const pairs = ref(500);
const pairsEdited = ref(false);
const useSprt = ref(true);
const elo0 = ref(0);
const elo1 = ref(5);
const cycles = ref(1);
const seeds = ref(1);
const rounds = ref(5);
const matchPairs = ref(1);
const probePairs = ref(2);
const settlePairs = ref(4);
const settleOpponents = ref(4);
const ladder = ref<LadderRung[]>([]);
const ladderTouched = ref(false);
const addRungId = ref('');
const addRungElo = ref(2000);
const meLosses = ref(3);
const mePairs = ref(2);
const meMaxRounds = ref(6);
const meMaxRoundsEdited = ref(false);
const control = ref('10+0.1');
const book = ref('');
const adjudicationChoice = ref<'standard' | 'draw' | 'none'>('standard');
const paired = ref(true);
const concurrency = ref(1);
const concurrencyEdited = ref(false);
const engineIds = computed(() => engines.list.map((e) => e.id));
const engineMap = computed(() => new Map(engines.list.map((e) => [e.id, e])));
const ratingsMap = computed(() => ratingsByEngine(ratings.defaultList));
const sortedLadder = computed(() =>
  ladder.value.toSorted((a, b) => (a.elo !== b.elo ? a.elo - b.elo : a.id.localeCompare(b.id))),
);
const availableForLadder = computed(() => {
  const taken = new Set([...field.value, ...ladder.value.map((r) => r.id)]);
  return engineIds.value.filter((id) => !taken.has(id));
});

function autoFillLadder(): void {
  ladder.value = autoLadder(engines.list, ratingsMap.value, new Set(field.value));
  ladderTouched.value = false;
}
function addLadderRung(): void {
  const id = addRungId.value.trim();
  const elo = Number(addRungElo.value);
  if (!id || !engineIds.value.includes(id) || !Number.isFinite(elo)) return;
  if (ladder.value.some((r) => r.id === id)) return;
  ladder.value = [...ladder.value, { id, elo: Math.round(elo), source: 'custom' }];
  ladderTouched.value = true;
  addRungId.value = '';
}
function setRungElo(id: string, raw: string): void {
  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  ladder.value = ladder.value.map((r) =>
    r.id === id ? { ...r, elo: Math.round(n), source: 'custom' } : r,
  );
  ladderTouched.value = true;
}
function removeLadderRung(id: string): void {
  ladder.value = ladder.value.filter((r) => r.id !== id);
  ladderTouched.value = true;
}

watch(
  [kind, () => engines.list.length, () => ratings.defaultList.rows.length, field],
  () => {
    if (kind.value === 'placement' && !ladderTouched.value) {
      ladder.value = autoLadder(engines.list, ratingsMap.value, new Set(field.value));
    }
  },
  { deep: true },
);
watch([kind, () => field.value.length, meLosses], () => {
  if (kind.value === 'multielim' && !meMaxRoundsEdited.value) {
    meMaxRounds.value = defaultMultiElimRounds(field.value.length, Math.max(1, meLosses.value));
  }
});
watch(addRungId, (id) => {
  const e = engineMap.value.get(id);
  const refElo = e ? referenceEloOf(e, ratingsMap.value) : null;
  if (refElo) addRungElo.value = refElo.elo;
});

/** the bounds a match's SPRT offers; the first is the default */
const SPRT_PRESETS = [
  { label: '[0, 5]', elo0: 0, elo1: 5 },
  { label: '[0, 10]', elo0: 0, elo1: 10 },
  { label: '[-10, 0]', elo0: -10, elo1: 0 },
] as const;
const sprtPreset = computed(
  () => SPRT_PRESETS.find((p) => p.elo0 === elo0.value && p.elo1 === elo1.value)?.label ?? 'custom',
);
const customBounds = ref(false);
// the LLR's fit, as fastchess's, finds no solution past about ±200 nElo
const SPRT_LIMIT = 100;
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sprtBoundsOk = computed(
  () =>
    finiteNum(elo0.value) &&
    finiteNum(elo1.value) &&
    Math.abs(elo0.value) <= SPRT_LIMIT &&
    Math.abs(elo1.value) <= SPRT_LIMIT &&
    elo1.value > elo0.value,
);
const sprtEstimate = computed(() =>
  sprtBoundsOk.value ? sprtGames(elo0.value, elo1.value) : null,
);
const unpairable = computed(() => mayUnpair(format.value));
/** games an opening gives */
const perOpening = computed(() => (paired.value || !unpairable.value ? 2 : 1));
/**
 * a match's openings until the user sets them: with an SPRT, twice the openings it expects at a
 * bound, rounded up to a thousand, so the SPRT rather than the cap ends nearly every run
 */
const defaultPairs = () =>
  useSprt.value && sprtEstimate.value !== null
    ? Math.ceil((2 * sprtEstimate.value) / perOpening.value / 1000) * 1000
    : 500;
watch([useSprt, sprtEstimate, perOpening], () => {
  if (!pairsEdited.value) pairs.value = defaultPairs();
});

/** fastchess-gui's rule: a game per hardware thread with no clock, half the threads less one on a clock */
function defaultConcurrency(): number {
  const tc = resolveControl(control.value);
  return tc && (tc.kind === 'nodes' || tc.kind === 'depth')
    ? hardwareThreads
    : Math.max(1, Math.floor(hardwareThreads / 2) - 1);
}
watch(control, () => {
  if (!concurrencyEdited.value) concurrency.value = defaultConcurrency();
});

// ── what the form makes ────────────────────────────────────────────────────
const entrants = computed(() =>
  kind.value === 'match'
    ? [tested.value, base.value]
    : kind.value === 'placement'
      ? [...field.value, ...sortedLadder.value.map((r) => r.id)]
      : field.value,
);
const KIND_NAMES: Record<Format['kind'], string> = {
  match: 'Match',
  roundrobin: 'Round robin',
  gauntlet: 'Gauntlet',
  swiss: 'Swiss',
  knockout: 'Knockout',
  placement: 'Placement',
  multielim: 'Multi-elim',
};

function onPickRunType(next: RunTypeId): void {
  if (next === 'league') {
    void router.push('/tournaments/leagues/new');
    return;
  }
  kind.value = next;
}
const ADJUDICATION_OPTIONS = [
  { value: 'standard', label: 'Draw and resign' },
  { value: 'draw', label: 'Draw only' },
  { value: 'none', label: 'None' },
] as const;
const SPRT_OPTIONS = [
  ...SPRT_PRESETS.map((p) => ({ value: p.label, label: p.label })),
  { value: 'custom', label: 'Custom' },
];
/** a preset's bounds, or custom ones typed in */
const sprtChoice = computed<string>({
  get: () => (customBounds.value ? 'custom' : sprtPreset.value),
  set: (v) => {
    const p = SPRT_PRESETS.find((x) => x.label === v);
    customBounds.value = !p;
    if (p) [elo0.value, elo1.value] = [p.elo0, p.elo1];
  },
});
const defaultName = computed(() => {
  if (kind.value === 'match') return `${tested.value} vs ${base.value}`;
  if (kind.value === 'placement')
    return field.value.length === 1
      ? `Placement of ${field.value[0]}`
      : `Placement of ${field.value.length}`;
  return `${KIND_NAMES[kind.value].replace(/^./, (c) => c.toUpperCase())} of ${field.value.length}`;
});
const hintOf = (id: string): number | null => {
  const m = engineMap.value.get(id)?.meta?.ratings?.find((r) => Number.isFinite(r.elo));
  return m ? Math.round(m.elo) : null;
};
const familyFor = (id: string): string => {
  const e = engineMap.value.get(id);
  return e ? familyOf(e) : id.replace(/[-_ ]v?\d[\w.]*$/, '') || id;
};
const format = computed<Format>(() => {
  switch (kind.value) {
    case 'match':
      return {
        kind: 'match',
        pairs: posInt(pairs.value) ? pairs.value : 0,
        sprt: useSprt.value
          ? {
              elo0: finiteNum(elo0.value) ? elo0.value : 0,
              elo1: finiteNum(elo1.value) ? elo1.value : 0,
              alpha: 0.05,
              beta: 0.05,
            }
          : null,
      };
    case 'roundrobin':
      return { kind: 'roundrobin', cycles: posInt(cycles.value) ? cycles.value : 0 };
    case 'gauntlet':
      return {
        kind: 'gauntlet',
        seeds: posInt(seeds.value) ? seeds.value : 0,
        cycles: posInt(cycles.value) ? cycles.value : 0,
      };
    case 'swiss':
      return { kind: 'swiss', rounds: posInt(rounds.value) ? rounds.value : 0 };
    case 'placement':
      return {
        kind: 'placement',
        candidates: field.value.length,
        rungElos: sortedLadder.value.map((r) => r.elo),
        hints: field.value.map(hintOf),
        probePairs: posInt(probePairs.value) ? probePairs.value : 0,
        settlePairs: posInt(settlePairs.value) ? settlePairs.value : 0,
        settleOpponents: posInt(settleOpponents.value) ? settleOpponents.value : 0,
        families: entrants.value.map(familyFor),
      };
    case 'multielim':
      return {
        kind: 'multielim',
        pairs: posInt(mePairs.value) ? mePairs.value : 0,
        losses: posInt(meLosses.value) ? meLosses.value : 0,
        maxRounds: posInt(meMaxRounds.value) ? meMaxRounds.value : 0,
      };
    default:
      return { kind: 'knockout', pairs: posInt(matchPairs.value) ? matchPairs.value : 0 };
  }
});
const totalGames = computed(() =>
  Math.max(0, plannedGames(format.value, entrants.value.length, paired.value)),
);
/** the rounds a Swiss needs for one engine to be alone on top */
const settling = computed(() => Math.max(1, Math.ceil(Math.log2(Math.max(2, field.value.length)))));
const meAutoRounds = computed(() =>
  defaultMultiElimRounds(
    field.value.length,
    Math.max(1, posInt(meLosses.value) ? meLosses.value : 3),
  ),
);
const seedCount = computed(() =>
  kind.value === 'gauntlet'
    ? posInt(seeds.value)
      ? seeds.value
      : 0
    : kind.value === 'swiss' || kind.value === 'knockout'
      ? 1
      : 0,
);
const controlOk = computed(() => resolveControl(control.value) !== null);
const canStart = computed(
  () => !blocked.value && entrants.value.every((e) => e) && totalGames.value > 0,
);

function adjudication(): Adjudication | null {
  if (adjudicationChoice.value === 'none') return null;
  if (adjudicationChoice.value === 'draw') return { ...STANDARD_ADJUDICATION, resign: null };
  return STANDARD_ADJUDICATION;
}

/** the form as a template keeps it */
const setup = computed<Setup>(() => ({
  format: format.value,
  entrants: [...entrants.value],
  control: control.value,
  book: book.value,
  adjudication: adjudication(),
  concurrency: Math.max(1, concurrency.value),
  // a Swiss and a knockout always play pairs, whatever the switch said under another format
  paired: paired.value || !unpairable.value,
}));

function defaultPair(): [string, string] {
  const first = defaultEngine(engines.list)?.id ?? '';
  const second =
    engines.list.find((e) => e.id === 'stockfish-10' && e.id !== first)?.id ??
    engines.list.filter((e) => e.id !== first).at(-1)?.id ??
    first;
  return [first, second];
}

// ── loading a setup: the defaults, a template, or a tournament to clone ───
function reset(): void {
  kind.value = 'match';
  name.value = '';
  [tested.value, base.value] = defaultPair();
  field.value = [];
  useSprt.value = true;
  [elo0.value, elo1.value] = [SPRT_PRESETS[0].elo0, SPRT_PRESETS[0].elo1];
  customBounds.value = false;
  paired.value = true;
  pairsEdited.value = false;
  pairs.value = defaultPairs();
  cycles.value = 1;
  seeds.value = 1;
  rounds.value = 5;
  matchPairs.value = 1;
  probePairs.value = 2;
  settlePairs.value = 4;
  settleOpponents.value = 4;
  ladder.value = [];
  ladderTouched.value = false;
  addRungId.value = '';
  addRungElo.value = 2000;
  meLosses.value = 3;
  mePairs.value = 2;
  meMaxRounds.value = 6;
  meMaxRoundsEdited.value = false;
  control.value = '10+0.1';
  book.value = books.downloaded.has('8moves_v3.pgn') ? '8moves_v3.pgn' : '';
  adjudicationChoice.value = 'standard';
  concurrencyEdited.value = false;
  concurrency.value = defaultConcurrency();
}

/** fills the form from a saved setup; an engine no longer served stays, and Start says so */
function load(s: Setup): void {
  reset();
  const f = s.format;
  kind.value = f.kind;
  if (f.kind === 'match') {
    [tested.value, base.value] = [s.entrants[0] ?? '', s.entrants[1] ?? ''];
    useSprt.value = f.sprt !== null;
    if (f.sprt) [elo0.value, elo1.value] = [f.sprt.elo0, f.sprt.elo1];
    customBounds.value = sprtPreset.value === 'custom';
    pairs.value = f.pairs;
    pairsEdited.value = true;
  } else if (f.kind === 'placement') {
    field.value = s.entrants.slice(0, f.candidates);
    ladder.value = s.entrants.slice(f.candidates).map((id, k) => ({
      id,
      elo: f.rungElos[k] ?? 0,
      source: 'custom',
    }));
    ladderTouched.value = true;
    probePairs.value = f.probePairs;
    settlePairs.value = f.settlePairs;
    settleOpponents.value = f.settleOpponents;
  } else field.value = [...s.entrants];
  if (f.kind === 'roundrobin' || f.kind === 'gauntlet') cycles.value = f.cycles;
  if (f.kind === 'gauntlet') seeds.value = f.seeds;
  if (f.kind === 'swiss') rounds.value = f.rounds;
  if (f.kind === 'knockout') matchPairs.value = f.pairs;
  if (f.kind === 'multielim') {
    meLosses.value = f.losses;
    mePairs.value = f.pairs;
    meMaxRounds.value = f.maxRounds;
    meMaxRoundsEdited.value = true;
  }
  control.value = s.control;
  book.value = s.book;
  adjudicationChoice.value = !s.adjudication ? 'none' : s.adjudication.resign ? 'standard' : 'draw';
  paired.value = s.paired;
  concurrency.value = s.concurrency;
  concurrencyEdited.value = true;
}

const template = ref('');
const touched = ref(false);
const submitting = ref(false);
const submitError = ref('');

onMounted(async () => {
  void ratings.load();
  await Promise.all([books.load(), engines.load(), tournaments.load()]);
  if (touched.value) return;
  const from = route.query['from'];
  const qKind = route.query['kind'];
  const qTpl = route.query['template'];
  const cloned =
    typeof from === 'string' ? tournaments.items.find((i) => i.config.id === from) : undefined;
  const pickedTpl =
    typeof qTpl === 'string' ? settings.templates.find((t) => t.name === qTpl) : undefined;
  const start = settings.templates.find((t) => t.name === settings.startTemplate);
  if (cloned) {
    load(cloned.config);
    name.value = cloneName(
      cloned.config.name,
      tournaments.items.map((i) => i.config.name),
    );
  } else if (pickedTpl) {
    load(pickedTpl.setup);
    template.value = pickedTpl.name;
  } else if (typeof qKind === 'string' && isFormatKind(qKind)) {
    reset();
    kind.value = qKind;
  } else if (start) {
    load(start.setup);
    template.value = start.name;
  } else reset();
});
watch(
  () => engines.list.length,
  () => {
    const [first, second] = defaultPair();
    tested.value ||= first;
    base.value ||= second;
  },
  { immediate: true },
);

function useTemplate(n: string): void {
  template.value = n;
  const t = settings.templates.find((x) => x.name === n);
  if (t) load(t.setup);
  else reset();
}
function saveTemplate(): void {
  const n = prompt('Save this setup as a template named', template.value || defaultName.value);
  if (!n?.trim()) return;
  if (settings.saveTemplate(n.trim(), setup.value)) template.value = n.trim();
  else alert('Invalid setup: check the form, then save again.');
}
function deleteTemplate(): void {
  if (!template.value || !confirm(`Delete the template “${template.value}”?`)) return;
  settings.removeTemplate(template.value);
  template.value = '';
}

/** the form as a new tournament, with its own id and seed */
const newConfig = (): TournamentConfig => {
  const now = new Date();
  const title = name.value.trim() || defaultName.value;
  return {
    ...setup.value,
    id: makeId(title, now),
    name: title,
    created: now.toISOString(),
    seed: Math.floor(Math.random() * 2 ** 31),
  };
};

async function startNew(): Promise<void> {
  if (submitting.value || !canStart.value) return;
  submitting.value = true;
  submitError.value = '';
  try {
    const config = newConfig();
    await tournaments.create(config);
    await router.push(`/tournaments/${config.id}`);
  } catch (e) {
    submitError.value = `Could not start: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    submitting.value = false;
  }
}

/** the form as a new tournament at the queue's end; it starts at once when nothing runs */
async function queueNew(): Promise<void> {
  if (submitting.value || !canStart.value) return;
  submitting.value = true;
  submitError.value = '';
  try {
    const config = newConfig();
    await tournaments.enqueue(config);
    await router.push(`/tournaments/${config.id}`);
  } catch (e) {
    submitError.value = `Could not add to queue: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    submitting.value = false;
  }
}

/** where Add to queue puts the setup, and whether it starts at once */
const queueHint = computed(() => {
  const running = tournaments.items.filter((i) => groupOf(i) === 'running').length;
  const place = tournaments.queue.filter((i) => groupOf(i) === 'queued').length + 1;
  if (running > 0)
    return `#${place} in queue · starts after ${running === 1 ? 'the run ends' : `${running} runs end`}`;
  return tournaments.paused.length > 0
    ? `#${place} in queue · paused`
    : 'Nothing runs: it starts now';
});

// ── the summary ────────────────────────────────────────────────────────────
const formatSummary = computed(() => {
  const f = format.value;
  if (f.kind === 'match') return f.sprt ? `SPRT nElo [${f.sprt.elo0}, ${f.sprt.elo1}]` : `match`;
  if (f.kind === 'swiss') return `Swiss, ${f.rounds} rounds`;
  if (f.kind === 'knockout') return `knockout, ${f.pairs} pair${f.pairs > 1 ? 's' : ''} a match`;
  if (f.kind === 'gauntlet') return `gauntlet, ${f.seeds} seed${f.seeds > 1 ? 's' : ''}`;
  if (f.kind === 'placement') return `placement, ${f.candidates} vs ${f.rungElos.length} rungs`;
  if (f.kind === 'multielim')
    return `multi-elim, ${f.losses}L, ${f.pairs} pair${f.pairs > 1 ? 's' : ''}/round`;
  return `round robin${f.cycles > 1 ? ` ×${f.cycles}` : ''}`;
});
const gamesBound = computed(() =>
  (kind.value === 'match' && useSprt.value) ||
  kind.value === 'placement' ||
  kind.value === 'multielim'
    ? 'at most'
    : kind.value === 'knockout'
      ? 'at least'
      : '',
);
const blocked = computed(() => {
  if (kind.value === 'placement') {
    if (field.value.length < 1) return 'Select at least one candidate engine.';
    if (sortedLadder.value.length < 2) return 'Add at least two rated ladder rungs.';
    const candSet = new Set(field.value);
    const clash = sortedLadder.value.find((r) => candSet.has(r.id));
    if (clash) return `${clash.id} cannot be both a candidate and a ladder rung.`;
    if (sortedLadder.value.some((r) => !finiteNum(r.elo)))
      return 'Enter a finite Elo for every rung.';
  } else if (entrants.value.length < 2) {
    return 'Select at least two engines.';
  }
  const gone = entrants.value.filter((e) => e && !engineIds.value.includes(e));
  if (gone.length > 0) return `Missing engine: ${gone.join(', ')}.`;
  if (!controlOk.value) return 'Invalid time control.';
  if (!posInt(concurrency.value)) return 'Concurrent games must be a whole number ≥ 1.';
  if (kind.value === 'match') {
    if (useSprt.value) {
      if (!finiteNum(elo0.value) || !finiteNum(elo1.value)) return 'Enter both SPRT bounds.';
      if (Math.abs(elo0.value) > SPRT_LIMIT || Math.abs(elo1.value) > SPRT_LIMIT)
        return `SPRT bounds must stay within ±${SPRT_LIMIT} nElo.`;
      if (elo1.value <= elo0.value) return 'Upper bound must exceed lower bound.';
    }
    if (!posInt(pairs.value)) return 'Pairs must be a whole number ≥ 1.';
  } else if (kind.value === 'roundrobin') {
    if (!posInt(cycles.value)) return 'Cycles must be a whole number ≥ 1.';
  } else if (kind.value === 'gauntlet') {
    if (!posInt(seeds.value) || seeds.value >= field.value.length)
      return `Seeds must be a whole number from 1 to ${Math.max(1, field.value.length - 1)}.`;
    if (!posInt(cycles.value)) return 'Cycles must be a whole number ≥ 1.';
  } else if (kind.value === 'swiss') {
    if (!posInt(rounds.value)) return 'Rounds must be a whole number ≥ 1.';
  } else if (kind.value === 'placement') {
    if (!posInt(probePairs.value)) return 'Probe pairs must be a whole number ≥ 1.';
    if (!posInt(settlePairs.value)) return 'Settling pairs must be a whole number ≥ 1.';
    if (!posInt(settleOpponents.value)) return 'Settling opponents must be a whole number ≥ 1.';
  } else if (kind.value === 'multielim') {
    if (!posInt(meLosses.value)) return 'Elimination losses must be a whole number ≥ 1.';
    if (!posInt(mePairs.value)) return 'Pairs per round must be a whole number ≥ 1.';
    if (!posInt(meMaxRounds.value)) return 'Max rounds must be a whole number ≥ 1.';
  } else if (!posInt(matchPairs.value)) {
    return 'Pairs per match must be a whole number ≥ 1.';
  }
  return '';
});

// ── looks ──────────────────────────────────────────────────────────────────
const section = 'border-b border-row px-3.5 py-3 last:border-b-0';
const sectionTitle = 'subhead mb-2.5';
const row = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const label = 'flex items-center justify-between gap-2 pt-1.5 text-dense text-dim';
const terse = 'text-dense text-dim';
</script>

<template>
  <div class="@container">
    <RouterLink to="/tournaments" class="mb-2 inline-block text-dense text-accent wide:hidden"
      >‹ Tourneys</RouterLink
    >
    <div class="grid items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_17rem]">
      <section
        class="min-w-0 rounded-md border border-line bg-panel"
        @input="touched = true"
        @change="touched = true"
      >
        <!-- ── templates ─────────────────────────────────────────────────── -->
        <div
          class="flex flex-wrap items-center gap-2 rounded-t-md border-b border-line bg-panel2 px-3.5 py-2"
        >
          <span class="subhead">New</span>
          <span class="flex-1" />
          <select
            :value="template"
            class="field-sm max-w-56"
            title="Start from a saved setup"
            @change="useTemplate(($event.target as HTMLSelectElement).value)"
          >
            <option value="">No template</option>
            <option v-for="t in settings.templates" :key="t.name" :value="t.name">
              {{ t.name }}{{ t.name === settings.startTemplate ? ' ★' : '' }}
            </option>
          </select>
          <button class="btn" @click="saveTemplate">Save as template…</button>
          <template v-if="template">
            <button
              class="btn"
              :title="
                settings.startTemplate === template
                  ? 'Default template for New (click to clear)'
                  : 'Use as default template for New'
              "
              @click="settings.startTemplate = settings.startTemplate === template ? '' : template"
            >
              {{ settings.startTemplate === template ? '★' : '☆' }}
            </button>
            <button class="btn" title="Delete this template" @click="deleteTemplate">✕</button>
          </template>
        </div>

        <!-- ── who plays ─────────────────────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">Who plays</div>
          <RunTypeSelector class="mb-3" :model-value="kind" @update:model-value="onPickRunType" />

          <div v-if="kind === 'match'" :class="row">
            <span :class="label"
              >Engines
              <HelpTip
                >The <b>first</b> engine is tested; all statistics are from its side.</HelpTip
              ></span
            >
            <span class="flex flex-wrap items-center gap-2">
              <EngineCombo v-model="tested" :engines="engineIds" />
              <button class="btn" title="Swap" @click="[tested, base] = [base, tested]">⇄</button>
              <EngineCombo v-model="base" :engines="engineIds" />
            </span>
          </div>
          <div v-else :class="row">
            <span :class="label"
              >{{ kind === 'placement' ? 'Candidates' : 'Field' }}
              <HelpTip v-if="kind === 'placement'">
                Unrated engines to place against the rated ladder below. Any calibrated rating in an
                engine's metadata hints its first probe rung.
              </HelpTip>
              <HelpTip v-else-if="seedCount > 0">
                Order sets <b>seeding</b> (drag or use ↑ ↓).
                <template v-if="kind === 'gauntlet'">
                  The first {{ seeds }} play every other engine; others do not meet.
                </template>
                <template v-else> First engine is the top seed.</template>
              </HelpTip></span
            >
            <EnginePicker
              v-model="field"
              :engines="engines.list"
              :ratings="ratings.defaultList"
              :seeds="seedCount"
            />
          </div>

          <template v-if="kind === 'placement'">
            <div :class="row">
              <span :class="label"
                >Ladder
                <HelpTip>
                  Sorted rated reference engines. Phase 1 bisects rungs until the candidate splits
                  one, then Phase 2 settles against the nearest non-family rungs.
                </HelpTip></span
              >
              <div class="min-w-0 rounded-md border border-line bg-panel2">
                <div class="flex flex-wrap items-center gap-1.5 border-b border-row px-2 py-1.5">
                  <span class="num text-dense text-dim"
                    ><b class="font-semibold text-text">{{ sortedLadder.length }}</b> rungs</span
                  >
                  <span class="flex-1" />
                  <button
                    type="button"
                    class="btn-sm"
                    title="Select up to 12 evenly spaced rated engines from Ratings or metadata"
                    @click="autoFillLadder"
                  >
                    Auto-fill
                  </button>
                  <button
                    type="button"
                    class="btn-sm"
                    :disabled="sortedLadder.length === 0"
                    @click="
                      ladder = [];
                      ladderTouched = true;
                    "
                  >
                    Clear
                  </button>
                </div>
                <div class="max-h-44 overflow-auto">
                  <div
                    v-for="r in sortedLadder"
                    :key="r.id"
                    class="num grid grid-cols-[minmax(0,1fr)_5rem_auto_1.5rem] items-center gap-1.5 border-b border-row px-2 py-1 text-dense last:border-b-0"
                  >
                    <span class="truncate" :title="r.id">{{ r.id }}</span>
                    <input
                      :value="r.elo"
                      type="number"
                      class="field-sm num no-spin w-full text-right"
                      :aria-label="`Elo for ${r.id}`"
                      @change="setRungElo(r.id, ($event.target as HTMLInputElement).value)"
                    />
                    <span class="text-label text-faint">{{ r.source }}</span>
                    <button
                      type="button"
                      class="px-0.5 text-dense text-faint hover:text-text"
                      title="Remove rung"
                      @click="removeLadderRung(r.id)"
                    >
                      ✕
                    </button>
                  </div>
                  <div v-if="sortedLadder.length === 0" class="px-2 py-2.5 text-dense text-faint">
                    No rated engines found yet. Add at least two rungs below with estimated Elos.
                  </div>
                </div>
                <div
                  class="flex flex-wrap items-center gap-1.5 border-t border-row bg-panel px-2 py-1.5"
                >
                  <EngineCombo
                    v-model="addRungId"
                    :engines="availableForLadder"
                    placeholder="Pick rung engine…"
                  />
                  <input
                    v-model.number="addRungElo"
                    type="number"
                    placeholder="Elo"
                    aria-label="New rung Elo"
                    class="field-sm num no-spin w-20 text-right"
                  />
                  <button
                    type="button"
                    class="btn-sm"
                    :disabled="!addRungId || !finiteNum(addRungElo)"
                    @click="addLadderRung"
                  >
                    Add rung
                  </button>
                </div>
              </div>
            </div>
            <div :class="row">
              <span :class="label"
                >Probe
                <HelpTip>
                  Pairs per Phase-1 rung. Scores ≥ 75% step up, ≤ 25% step down, and splits enter
                  Phase 2 immediately.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="probePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span :class="terse"
                  >pairs/rung ({{ posInt(probePairs) ? probePairs * 2 : 0 }} games)</span
                >
              </span>
            </div>
            <div :class="row">
              <span :class="label"
                >Settle
                <HelpTip>
                  Phase-2 opponents nearest the Phase-1 estimate (half below, half above, skipping
                  same-family engines), topped up to this many pairs without replaying Phase-1
                  probes.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="settleOpponents"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span :class="terse">opponents ×</span>
                <input
                  v-model.number="settlePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span :class="terse">pairs each</span>
              </span>
            </div>
          </template>

          <template v-if="kind === 'multielim'">
            <div :class="row">
              <span :class="label"
                >Losses
                <HelpTip>
                  Match losses that exit an engine into its band. Tied round matches score ½ win and
                  ½ loss so rounds never stall on tiebreaks.
                </HelpTip></span
              >
              <span class="flex items-center gap-2">
                <input
                  v-model.number="meLosses"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span :class="terse">to exit</span>
              </span>
            </div>
            <div :class="row">
              <span :class="label">Per round</span>
              <span class="flex items-center gap-2">
                <input
                  v-model.number="mePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span :class="terse"
                  >pairs/match ({{ posInt(mePairs) ? mePairs * 2 : 0 }} games)</span
                >
              </span>
            </div>
            <div :class="row">
              <span :class="label">Max rounds</span>
              <span class="flex items-center gap-2">
                <input
                  v-model.number="meMaxRounds"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                  @input="meMaxRoundsEdited = true"
                />
                <span :class="terse">{{
                  field.length >= 2
                    ? `auto: ${meAutoRounds} for ${field.length} engines`
                    : 'auto from field size'
                }}</span>
              </span>
            </div>
          </template>

          <template v-if="kind === 'match'">
            <div :class="row">
              <span :class="label"
                >SPRT
                <HelpTip>
                  Stops once the result is clear: <b>H1</b> when tested engine gains at least the
                  upper bound, <b>H0</b> at most the lower, in nElo (α = β = 0.05). Expected game
                  count assumes the true Elo sits on a bound.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input v-model="useSprt" type="checkbox" class="accent-accent" />
                <template v-if="useSprt">
                  <Segmented v-model="sprtChoice" :options="SPRT_OPTIONS" class="num" />
                  <span v-if="customBounds || sprtPreset === 'custom'" class="num text-dense">
                    [<input
                      v-model.number="elo0"
                      type="number"
                      step="0.5"
                      class="field num no-spin w-16 text-right"
                    />,
                    <input
                      v-model.number="elo1"
                      type="number"
                      step="0.5"
                      class="field num no-spin w-16 text-right"
                    />]
                  </span>
                  <span v-if="sprtEstimate !== null" class="num" :class="terse"
                    >~{{ sprtEstimate.toLocaleString('en-US') }} games</span
                  >
                </template>
              </span>
            </div>
            <div :class="row">
              <span :class="label"
                >{{ useSprt ? 'Max pairs' : paired ? 'Pairs' : 'Games' }}
                <HelpTip v-if="useSprt"
                  >Maximum pairs for the SPRT. Below the estimate, most runs stop without a
                  verdict.</HelpTip
                ></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="pairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-24 text-right"
                  @input="pairsEdited = true"
                />
                <span v-if="paired && posInt(pairs)" class="num" :class="terse"
                  >{{ (pairs * 2).toLocaleString('en-US') }} games</span
                >
                <span
                  v-if="
                    useSprt &&
                    sprtEstimate !== null &&
                    posInt(pairs) &&
                    pairs * perOpening < sprtEstimate
                  "
                  class="text-dense text-warn"
                  >below estimate</span
                >
              </span>
            </div>
          </template>
          <div v-if="kind === 'swiss'" :class="row">
            <span :class="label"
              >Rounds
              <HelpTip
                >Each round pairs engines with similar points; an odd field awards a <b>bye</b> (1
                pt). With {{ field.length }} engines, {{ settling }} rounds can produce a clear
                winner.</HelpTip
              ></span
            >
            <span class="flex items-center gap-2">
              <input
                v-model.number="rounds"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
              />
              <span :class="terse">{{ settling }} to settle</span>
            </span>
          </div>
          <div v-if="kind === 'knockout'" :class="row">
            <span :class="label"
              >Per match
              <HelpTip
                >Tied matches play extra pairs up to 10 total; higher seed advances if still
                tied.</HelpTip
              ></span
            >
            <span class="flex items-center gap-2">
              <input
                v-model.number="matchPairs"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
              />
              <span :class="terse">pairs</span>
            </span>
          </div>
          <div v-if="kind === 'gauntlet'" :class="row">
            <span :class="label">Seeds</span>
            <input
              v-model.number="seeds"
              type="number"
              min="1"
              class="field num no-spin w-24 text-right"
            />
          </div>
          <div v-if="kind === 'roundrobin' || kind === 'gauntlet'" :class="row">
            <span :class="label">Cycles</span>
            <input
              v-model.number="cycles"
              type="number"
              min="1"
              class="field num no-spin w-24 text-right"
            />
          </div>
        </div>

        <!-- ── how each game is played ───────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">How each game is played</div>
          <div :class="row">
            <span :class="label"
              >Time
              <HelpTip>
                <b>10+0.1</b>: 10 s + 0.1 s/move; <b>2m+1</b> in minutes. <b>40/15</b>: 40 moves in
                15 min, repeating. <b>1s/move</b>: fixed time per move. <b>200k nodes</b>,
                <b>depth 12</b>: fixed search per move (clock-independent). Saved custom controls
                have a dashed border.
              </HelpTip></span
            >
            <div class="min-w-0">
              <ControlPicker v-model="control" :concurrency="concurrency" />
              <NodesControlNotice :control="control" :entrants="entrants" />
            </div>
          </div>
          <div :class="row">
            <span :class="label">Opening</span>
            <OpeningSelect v-model="book" />
          </div>
          <div v-if="unpairable" :class="row">
            <span :class="label"
              >Colors
              <HelpTip>
                <b>On</b>: each opening twice with colors swapped (a <b>pair</b>), canceling opening
                bias (pentanomial stats).<br />
                <b>Off</b>: one game per opening, alternating colors (trinomial stats; requires a
                balanced book).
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
                <b>Draw</b>: from move 40, after 8 consecutive moves within 10 cp. <b>Resign</b>:
                after 3 moves at −600 cp or worse.
              </HelpTip></span
            >
            <Segmented v-model="adjudicationChoice" :options="ADJUDICATION_OPTIONS" />
          </div>
        </div>

        <!-- ── this run ──────────────────────────────────────────────────── -->
        <div :class="section">
          <div :class="sectionTitle">This run</div>
          <div :class="row">
            <span :class="label">Concurrent</span>
            <span class="flex items-center gap-2">
              <input
                v-model.number="concurrency"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
                @input="concurrencyEdited = true"
              />
              <span class="num" :class="terse">of {{ hardwareThreads }} threads</span>
            </span>
          </div>
          <div :class="row">
            <span :class="label">Name</span>
            <input v-model="name" :placeholder="defaultName" class="field w-full max-w-md" />
          </div>
        </div>
      </section>

      <!-- ── the summary and Start ─────────────────────────────────────── -->
      <aside class="rounded-md border border-line bg-panel p-3.5 @5xl:sticky @5xl:top-3">
        <div class="mb-2.5 text-title font-semibold break-words">
          {{ name.trim() || defaultName }}
        </div>
        <div :class="terse">Games{{ gamesBound ? ` (${gamesBound})` : '' }}</div>
        <div class="num mb-2.5 text-hero font-semibold">
          {{ totalGames.toLocaleString('en-US') }}
        </div>
        <dl class="mb-3.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-dense">
          <dt class="text-dim">Format</dt>
          <dd>{{ formatSummary }}</dd>
          <dt class="text-dim">Engines</dt>
          <dd class="num break-words">
            {{
              kind === 'match'
                ? `${tested} vs ${base}`
                : kind === 'placement'
                  ? `${field.length} vs ${sortedLadder.length} rungs`
                  : `${field.length} selected`
            }}
          </dd>
          <dt class="text-dim">Time</dt>
          <dd class="num">{{ control }}</dd>
          <dt class="text-dim">Opening</dt>
          <dd class="num break-words">{{ book || 'Start position' }}</dd>
          <template v-if="unpairable">
            <dt class="text-dim">Colors</dt>
            <dd>{{ paired ? 'Paired (swapped)' : 'Single game each' }}</dd>
          </template>
          <dt class="text-dim">Concurrent</dt>
          <dd class="num">{{ concurrency }}</dd>
        </dl>
        <button
          class="btn-primary w-full py-2.5"
          :disabled="submitting || !canStart"
          @click="startNew"
        >
          {{ submitting ? 'Starting…' : 'Start' }}
        </button>
        <button
          class="btn-secondary mt-1.5 w-full py-2.5"
          :disabled="submitting || !canStart"
          @click="queueNew"
        >
          Add to queue
        </button>
        <div v-if="!blocked && !submitError" class="mt-1.5 text-small text-dim">
          {{ queueHint }}
        </div>
        <div v-if="blocked" class="mt-2 text-dense text-warn">{{ blocked }}</div>
        <div v-if="submitError" class="mt-2 text-dense text-bad">{{ submitError }}</div>
      </aside>
    </div>
  </div>
</template>
