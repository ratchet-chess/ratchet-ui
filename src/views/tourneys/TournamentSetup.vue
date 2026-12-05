<script setup lang="ts">
/**
 * The setup of a new match or tournament: the form in sections beside a summary with Start. It
 * starts from the user's starting template, or from a tournament it clones (`?from=<id>`).
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import HelpTip from '../../components/HelpTip.vue';
import OpeningSelect from '../../components/OpeningSelect.vue';
import Segmented from '../../components/Segmented.vue';
import { resolveControl } from '../../chess/clock.ts';
import { RULES_OPTIONS, type Rules } from '../../chess/game.ts';
import { lacking960 } from '../../engine/cache.ts';
import { ratingsByEngine } from '../../engine/filter.ts';
import {
  defaultMultiElimRounds,
  mayUnpair,
  plannedGames,
  type TournamentConfig,
} from '../../match/format.ts';
import { sprtGames } from '../../match/stats.ts';
import { makeId } from '../../storage/id.ts';
import { useBooks } from '../../stores/books.ts';
import { defaultEngine, useEngines } from '../../stores/engines.ts';
import { useRatings } from '../../stores/ratings.ts';
import { useSettings, type Setup } from '../../stores/settings.ts';
import { useTournaments } from '../../stores/tournaments.ts';
import { clockText, count } from '../../ui/format.ts';
import ControlPicker from './ControlPicker.vue';
import EngineCombo from './EngineCombo.vue';
import EnginePicker from './EnginePicker.vue';
import Chess960Notice from './Chess960Notice.vue';
import NodesControlNotice from './NodesControlNotice.vue';
import PlacementLadderEditor from './PlacementLadderEditor.vue';
import RunTypeSelector from './RunTypeSelector.vue';
import { estimateText, plannedMs } from './estimate.ts';
import { groupOf, queueStartMs } from './overview.ts';
import { useServed } from './served.ts';
import { isFormatKind, type RunTypeId } from './runTypes.ts';
import {
  ADJUDICATION_OPTIONS,
  SPRT_OPTIONS,
  SPRT_PRESETS,
  buildFormat,
  buildSetup,
  defaultConcurrency,
  defaultMatchPairs,
  defaultSetupForm,
  defaultTitleOf,
  entrantsOf,
  posInt,
  setupToFormState,
  sortLadder,
  sprtBoundsValid,
  sprtPresetLabel,
  validateSetupForm,
  type DefaultFormOptions,
} from './setupForm.ts';
import { chess960Block, cloneName, formatShort, gamesBoundText } from './show.ts';

const tournaments = useTournaments();
const served = useServed();
const engines = useEngines();
const books = useBooks();
const ratings = useRatings();
const settings = useSettings();
const route = useRoute();
const router = useRouter();

const hardwareThreads = navigator.hardwareConcurrency || 2;

function defaultPair(): [string, string] {
  const first = defaultEngine(engines.list)?.id ?? '';
  const second =
    engines.list.find((e) => e.id === 'stockfish-10' && e.id !== first)?.id ??
    engines.list.filter((e) => e.id !== first).at(-1)?.id ??
    first;
  return [first, second];
}

function defaultFormOptions(): DefaultFormOptions {
  return {
    defaultPair: defaultPair(),
    defaultBook: books.downloaded.has('8moves_v3.pgn') ? '8moves_v3.pgn' : '',
    hardwareThreads,
  };
}

// ── the form's values ──────────────────────────────────────────────────────
const form = reactive(defaultSetupForm(defaultFormOptions()));

const engineIds = computed(() => engines.list.map((e) => e.id));
const engineIdSet = computed(() => new Set(engineIds.value));
const engineMap = computed(() => new Map(engines.list.map((e) => [e.id, e])));
/** the ratings of the setup's rules, for the picker's Elo and the placement ladder */
const rulesRatings = computed(() => ratings.defaultList(form.rules));
const ratingsMap = computed(() => ratingsByEngine(rulesRatings.value));
const sortedLadder = computed(() => sortLadder(form.ladder));

const sprtPreset = computed(() => sprtPresetLabel(form.elo0, form.elo1));
const sprtEstimate = computed(() =>
  sprtBoundsValid(form.elo0, form.elo1) ? sprtGames(form.elo0, form.elo1) : null,
);
const format = computed(() => buildFormat(form, sortedLadder.value, engineMap.value));
const unpairable = computed(() => mayUnpair(format.value));
/** games an opening gives */
const perOpening = computed(() => (form.paired || !unpairable.value ? 2 : 1));

watch([() => form.kind, () => form.field.length, () => form.meLosses], () => {
  if (form.kind === 'multielim' && !form.meMaxRoundsEdited) {
    form.meMaxRounds = defaultMultiElimRounds(form.field.length, Math.max(1, form.meLosses));
  }
});
watch([() => form.useSprt, sprtEstimate, perOpening], () => {
  if (!form.pairsEdited) {
    form.pairs = defaultMatchPairs(form.useSprt, sprtEstimate.value, perOpening.value);
  }
});
watch(
  () => form.control,
  (next) => {
    if (!form.concurrencyEdited) form.concurrency = defaultConcurrency(next, hardwareThreads);
  },
);

// ── what the form makes ────────────────────────────────────────────────────
const entrants = computed(() => entrantsOf(form, sortedLadder.value));

function onPickRunType(next: RunTypeId): void {
  if (next === 'league') {
    void router.push('/tournaments/leagues/new');
    return;
  }
  form.kind = next;
}

/** a preset's bounds, or custom ones typed in */
const sprtChoice = computed<string>({
  get: () => (form.customBounds ? 'custom' : sprtPreset.value),
  set: (v) => {
    const p = SPRT_PRESETS.find((x) => x.label === v);
    form.customBounds = !p;
    if (p) [form.elo0, form.elo1] = [p.elo0, p.elo1];
  },
});

const defaultName = computed(() => defaultTitleOf(form));
const totalGames = computed(() =>
  Math.max(0, plannedGames(format.value, entrants.value.length, form.paired)),
);
/** the rounds a Swiss needs for one engine to be alone on top */
const settling = computed(() => Math.max(1, Math.ceil(Math.log2(Math.max(2, form.field.length)))));
const meAutoRounds = computed(() =>
  defaultMultiElimRounds(form.field.length, Math.max(1, posInt(form.meLosses) ? form.meLosses : 3)),
);
const seedCount = computed(() =>
  form.kind === 'gauntlet'
    ? posInt(form.seeds)
      ? form.seeds
      : 0
    : form.kind === 'swiss' || form.kind === 'knockout'
      ? 1
      : 0,
);
/**
 * Sets the Rules. Chess960 starts from its own 960 starts until a book is chosen, and the ladder
 * fills again from the new rules' ratings.
 */
function setRules(rules: Rules): void {
  if (rules === form.rules) return;
  form.rules = rules;
  if (rules === 'chess960') form.book = '';
  form.ladder = [];
  form.ladderTouched = false;
}

/** the engines a Chess960 run cannot start with; none under standard rules */
const lacks960 = computed(() =>
  form.rules === 'chess960' ? lacking960(entrants.value, engines.inspections) : [],
);
const blocked = computed(
  () =>
    validateSetupForm(form, sortedLadder.value, engineIdSet.value) ||
    books.rulesError(form.book, form.rules) ||
    chess960Block(lacks960.value),
);
const canStart = computed(
  () => !blocked.value && entrants.value.every((e) => e) && totalGames.value > 0,
);
const setup = computed<Setup>(() => buildSetup(form, format.value, entrants.value));

// ── loading a setup: the defaults, a template, or a tournament to clone ───
function reset(): void {
  Object.assign(form, defaultSetupForm(defaultFormOptions()));
}

/** fills the form from a saved setup; an engine no longer served stays, and Start says so */
function load(s: Setup): void {
  Object.assign(form, setupToFormState(s, defaultFormOptions()));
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
    form.name = cloneName(
      cloned.config.name,
      tournaments.items.map((i) => i.config.name),
    );
  } else if (pickedTpl) {
    load(pickedTpl.setup);
    template.value = pickedTpl.name;
  } else if (typeof qKind === 'string' && isFormatKind(qKind)) {
    reset();
    form.kind = qKind;
  } else if (start) {
    load(start.setup);
    template.value = start.name;
  } else {
    reset();
  }
});

watch(
  () => engines.list.length,
  () => {
    const [first, second] = defaultPair();
    form.tested ||= first;
    form.base ||= second;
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
  const title = form.name.trim() || defaultName.value;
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

// the queue hint's start time follows the clock
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;
onMounted(() => (ticker = setInterval(() => (now.value = Date.now()), 10_000)));
onBeforeUnmount(() => clearInterval(ticker));

/** where Add to queue puts the setup, and whether it starts at once */
const queueHint = computed(() => {
  const running = tournaments.items.filter((i) => groupOf(i) === 'running').length;
  const place = tournaments.queue.filter((i) => groupOf(i) === 'queued').length + 1;
  if (running > 0) {
    const at = queueStartMs(tournaments.items, now.value, tournaments.lengths, served.value);
    return at === null
      ? `#${place} in queue · starts after ${running === 1 ? 'the run ends' : `${running} runs end`}`
      : `#${place} in queue · starts ≈ ${clockText(at, now.value)}`;
  }
  return tournaments.paused.length > 0
    ? `#${place} in queue · paused`
    : 'Nothing runs: it starts now';
});

// ── the summary ────────────────────────────────────────────────────────────
const formatSummary = computed(() => formatShort(format.value));
const gamesBound = computed(() => gamesBoundText(format.value));
/** the setup's time by its game length; none under nodes or depth a move without past games */
const duration = computed(() => {
  const e = plannedMs(
    {
      format: format.value,
      entrants: entrants.value,
      paired: form.paired,
      concurrency: form.concurrency,
      control: form.control,
    },
    tournaments.lengths,
  );
  return e ? estimateText(e, format.value, resolveControl(form.control)) : '';
});

// ── looks ──────────────────────────────────────────────────────────────────
const sectionTitle = 'subhead mb-2.5';
</script>

<template>
  <div class="@container">
    <RouterLink
      to="/tournaments"
      class="mb-2 inline-block text-dense text-accent @split/main:hidden"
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
        <div class="form-section">
          <div :class="sectionTitle">Who plays</div>
          <RunTypeSelector
            class="mb-3"
            :model-value="form.kind"
            @update:model-value="onPickRunType"
          />

          <div v-if="form.kind === 'match'" class="form-row">
            <span class="form-label"
              >Engines
              <HelpTip
                >The <b>first</b> engine is tested; all statistics are from its side.</HelpTip
              ></span
            >
            <span class="flex flex-wrap items-center gap-2">
              <EngineCombo v-model="form.tested" :engines="engineIds" />
              <button
                class="btn"
                title="Swap"
                @click="[form.tested, form.base] = [form.base, form.tested]"
              >
                ⇄
              </button>
              <EngineCombo v-model="form.base" :engines="engineIds" />
            </span>
          </div>
          <div v-else class="form-row">
            <span class="form-label"
              >{{ form.kind === 'placement' ? 'Candidates' : 'Field' }}
              <HelpTip v-if="form.kind === 'placement'">
                Unrated engines to place against the rated ladder below. Any calibrated rating in an
                engine's metadata hints its first probe rung; under Chess960 none does, because
                metadata rates standard chess.
              </HelpTip>
              <HelpTip v-else-if="seedCount > 0">
                Order sets <b>seeding</b> (drag or use ↑ ↓).
                <template v-if="form.kind === 'gauntlet'">
                  The first {{ form.seeds }} play every other engine; others do not meet.
                </template>
                <template v-else> First engine is the top seed.</template>
              </HelpTip></span
            >
            <EnginePicker
              v-model="form.field"
              :engines="engines.list"
              :ratings="rulesRatings"
              :seeds="seedCount"
            />
          </div>

          <template v-if="form.kind === 'placement'">
            <div class="form-row">
              <span class="form-label"
                >Ladder
                <HelpTip>
                  Sorted rated reference engines. Phase 1 bisects rungs until the candidate splits
                  one, then Phase 2 settles against the nearest non-family rungs.
                </HelpTip></span
              >
              <PlacementLadderEditor
                v-model="form.ladder"
                v-model:touched="form.ladderTouched"
                :engines="engines.list"
                :ratings="ratingsMap"
                :rules="form.rules"
                :exclude="form.field"
              />
            </div>
            <div class="form-row">
              <span class="form-label"
                >Probe
                <HelpTip>
                  Pairs per Phase-1 rung. Scores ≥ 75% step up, ≤ 25% step down, and splits enter
                  Phase 2 immediately.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="form.probePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span class="num text-dense text-dim"
                  >pairs/rung ({{ posInt(form.probePairs) ? form.probePairs * 2 : 0 }} games)</span
                >
              </span>
            </div>
            <div class="form-row">
              <span class="form-label"
                >Settle
                <HelpTip>
                  Phase-2 opponents nearest the Phase-1 estimate (half below, half above, skipping
                  same-family engines), topped up to this many pairs without replaying Phase-1
                  probes.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="form.settleOpponents"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span class="text-dense text-dim">opponents ×</span>
                <input
                  v-model.number="form.settlePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span class="text-dense text-dim">pairs each</span>
              </span>
            </div>
          </template>

          <template v-if="form.kind === 'multielim'">
            <div class="form-row">
              <span class="form-label"
                >Losses
                <HelpTip>
                  Match losses that exit an engine into its band. Tied round matches score ½ win and
                  ½ loss so rounds never stall on tiebreaks.
                </HelpTip></span
              >
              <span class="flex items-center gap-2">
                <input
                  v-model.number="form.meLosses"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span class="text-dense text-dim">to exit</span>
              </span>
            </div>
            <div class="form-row">
              <span class="form-label">Per round</span>
              <span class="flex items-center gap-2">
                <input
                  v-model.number="form.mePairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                />
                <span class="num text-dense text-dim"
                  >pairs/match ({{ posInt(form.mePairs) ? form.mePairs * 2 : 0 }} games)</span
                >
              </span>
            </div>
            <div class="form-row">
              <span class="form-label">Max rounds</span>
              <span class="flex items-center gap-2">
                <input
                  v-model.number="form.meMaxRounds"
                  type="number"
                  min="1"
                  class="field num no-spin w-20 text-right"
                  @input="form.meMaxRoundsEdited = true"
                />
                <span class="num text-dense text-dim">{{
                  form.field.length >= 2
                    ? `auto: ${meAutoRounds} for ${form.field.length} engines`
                    : 'auto from field size'
                }}</span>
              </span>
            </div>
          </template>

          <template v-if="form.kind === 'match'">
            <div class="form-row">
              <span class="form-label"
                >SPRT
                <HelpTip>
                  Stops once the result is clear: <b>H1</b> when tested engine gains at least the
                  upper bound, <b>H0</b> at most the lower, in nElo (α = β = 0.05). Expected game
                  count assumes the true Elo sits on a bound.
                </HelpTip></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input v-model="form.useSprt" type="checkbox" class="accent-accent" />
                <template v-if="form.useSprt">
                  <Segmented v-model="sprtChoice" :options="SPRT_OPTIONS" class="num" />
                  <span v-if="form.customBounds || sprtPreset === 'custom'" class="num text-dense">
                    [<input
                      v-model.number="form.elo0"
                      type="number"
                      step="0.5"
                      class="field num no-spin w-16 text-right"
                    />,
                    <input
                      v-model.number="form.elo1"
                      type="number"
                      step="0.5"
                      class="field num no-spin w-16 text-right"
                    />]
                  </span>
                  <span v-if="sprtEstimate !== null" class="num text-dense text-dim"
                    >~{{ count(sprtEstimate) }} games</span
                  >
                </template>
              </span>
            </div>
            <div class="form-row">
              <span class="form-label"
                >{{ form.useSprt ? 'Max pairs' : form.paired ? 'Pairs' : 'Games' }}
                <HelpTip v-if="form.useSprt"
                  >Maximum pairs for the SPRT. Below the estimate, most runs stop without a
                  verdict.</HelpTip
                ></span
              >
              <span class="flex flex-wrap items-center gap-2">
                <input
                  v-model.number="form.pairs"
                  type="number"
                  min="1"
                  class="field num no-spin w-24 text-right"
                  @input="form.pairsEdited = true"
                />
                <span v-if="form.paired && posInt(form.pairs)" class="num text-dense text-dim"
                  >{{ count(form.pairs * 2) }} games</span
                >
                <span
                  v-if="
                    form.useSprt &&
                    sprtEstimate !== null &&
                    posInt(form.pairs) &&
                    form.pairs * perOpening < sprtEstimate
                  "
                  class="text-dense text-warn"
                  >below estimate</span
                >
              </span>
            </div>
          </template>
          <div v-if="form.kind === 'swiss'" class="form-row">
            <span class="form-label"
              >Rounds
              <HelpTip
                >Each round pairs engines with similar points; an odd field awards a <b>bye</b> (1
                pt). With {{ form.field.length }} engines, {{ settling }} rounds can produce a clear
                winner.</HelpTip
              ></span
            >
            <span class="flex items-center gap-2">
              <input
                v-model.number="form.rounds"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
              />
              <span class="num text-dense text-dim">{{ settling }} to settle</span>
            </span>
          </div>
          <div v-if="form.kind === 'knockout'" class="form-row">
            <span class="form-label"
              >Per match
              <HelpTip
                >Tied matches play extra pairs up to 10 total; higher seed advances if still
                tied.</HelpTip
              ></span
            >
            <span class="flex items-center gap-2">
              <input
                v-model.number="form.matchPairs"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
              />
              <span class="text-dense text-dim">pairs</span>
            </span>
          </div>
          <div v-if="form.kind === 'gauntlet'" class="form-row">
            <span class="form-label">Seeds</span>
            <input
              v-model.number="form.seeds"
              type="number"
              min="1"
              class="field num no-spin w-24 text-right"
            />
          </div>
          <div v-if="form.kind === 'roundrobin' || form.kind === 'gauntlet'" class="form-row">
            <span class="form-label">Cycles</span>
            <input
              v-model.number="form.cycles"
              type="number"
              min="1"
              class="field num no-spin w-24 text-right"
            />
          </div>
        </div>

        <!-- ── how each game is played ───────────────────────────────────── -->
        <div class="form-section">
          <div :class="sectionTitle">How each game is played</div>
          <div class="form-row">
            <span class="form-label"
              >Rules
              <HelpTip>
                <b>Chess960</b> plays each opening from one of its 960 starts, or from the book read
                as Chess960 starts. Every engine must pass the Chess960 check.
              </HelpTip></span
            >
            <div class="min-w-0">
              <Segmented
                :model-value="form.rules"
                :options="RULES_OPTIONS"
                @update:model-value="setRules"
              />
              <Chess960Notice :lacks="lacks960" action="Start" />
            </div>
          </div>
          <div class="form-row">
            <span class="form-label"
              >Time
              <HelpTip>
                <b>10+0.1</b>: 10 s + 0.1 s/move; <b>2m+1</b> in minutes. <b>40/15</b>: 40 moves in
                15 min, repeating. <b>1s/move</b>: fixed time per move. <b>200k nodes</b>,
                <b>depth 12</b>: fixed search per move (clock-independent). Saved custom controls
                have a dashed border.
              </HelpTip></span
            >
            <div class="min-w-0">
              <ControlPicker v-model="form.control" :concurrency="form.concurrency" />
              <NodesControlNotice :control="form.control" :entrants="entrants" />
            </div>
          </div>
          <div class="form-row">
            <span class="form-label">Opening</span>
            <OpeningSelect v-model="form.book" :rules="form.rules" />
          </div>
          <div v-if="unpairable" class="form-row">
            <span class="form-label"
              >Colors
              <HelpTip>
                <b>On</b>: each opening twice with colors swapped (a <b>pair</b>), canceling opening
                bias (pentanomial stats).<br />
                <b>Off</b>: one game per opening, alternating colors (trinomial stats; requires a
                balanced book).
              </HelpTip></span
            >
            <label class="flex cursor-pointer items-center gap-2 pt-1 text-dense">
              <input v-model="form.paired" type="checkbox" class="accent-accent" />
              <span :class="form.paired ? 'text-text' : 'text-dim'">{{
                form.paired ? 'Paired (swap colors)' : 'Single game per opening'
              }}</span>
            </label>
          </div>
          <div class="form-row">
            <span class="form-label"
              >Adjudication
              <HelpTip>
                <b>Draw</b>: from move 40, after 8 consecutive moves within 10 cp. <b>Resign</b>:
                after 3 moves at −600 cp or worse.
              </HelpTip></span
            >
            <Segmented v-model="form.adjudicationChoice" :options="ADJUDICATION_OPTIONS" />
          </div>
        </div>

        <!-- ── this run ──────────────────────────────────────────────────── -->
        <div class="form-section">
          <div :class="sectionTitle">This run</div>
          <div class="form-row">
            <span class="form-label">Concurrent</span>
            <span class="flex items-center gap-2">
              <input
                v-model.number="form.concurrency"
                type="number"
                min="1"
                class="field num no-spin w-24 text-right"
                @input="form.concurrencyEdited = true"
              />
              <span class="num text-dense text-dim">of {{ hardwareThreads }} threads</span>
            </span>
          </div>
          <div class="form-row">
            <span class="form-label">Name</span>
            <input v-model="form.name" :placeholder="defaultName" class="field w-full max-w-md" />
          </div>
        </div>
      </section>

      <!-- ── the summary and Start ─────────────────────────────────────── -->
      <aside class="rounded-md border border-line bg-panel p-3.5 @5xl:sticky @5xl:top-3">
        <div class="mb-2.5 text-title font-semibold break-words">
          {{ form.name.trim() || defaultName }}
        </div>
        <div class="text-dense text-dim">Games{{ gamesBound ? ` (${gamesBound})` : '' }}</div>
        <div class="num mb-2.5 text-hero font-semibold">
          {{ count(totalGames) }}
        </div>
        <dl class="mb-3.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-dense">
          <dt class="text-dim">Format</dt>
          <dd class="num">{{ formatSummary }}</dd>
          <dt class="text-dim">Engines</dt>
          <dd class="num break-words">
            {{
              form.kind === 'match'
                ? `${form.tested} vs ${form.base}`
                : form.kind === 'placement'
                  ? `${form.field.length} vs ${sortedLadder.length} rungs`
                  : `${form.field.length} selected`
            }}
          </dd>
          <dt class="text-dim">Rules</dt>
          <dd>{{ form.rules === 'chess960' ? 'Chess960' : 'Chess' }}</dd>
          <dt class="text-dim">Time</dt>
          <dd class="num">{{ form.control }}</dd>
          <dt class="text-dim">Opening</dt>
          <dd class="num break-words">
            {{ form.book || (form.rules === 'chess960' ? 'Chess960 starts' : 'Standard') }}
          </dd>
          <template v-if="unpairable">
            <dt class="text-dim">Colors</dt>
            <dd>{{ form.paired ? 'Paired (swapped)' : 'Single game each' }}</dd>
          </template>
          <dt class="text-dim">Concurrent</dt>
          <dd class="num">{{ form.concurrency }}</dd>
          <template v-if="duration">
            <dt class="flex items-center gap-1.5 text-dim">
              Duration
              <HelpTip side="left">
                Once this browser has 20 finished games under the control, a game lasts their mean.
                Until then, fastchess-gui's estimate: a clock game lasts 2 × (base + 60 ×
                increment); a fixed time a move, 120 moves; a <b>40/15</b> period, spread over its
                moves. Nodes or depth a move has an estimate only from past games. A round that
                waits for results (Swiss, knockout, multi-elim, placement) takes ⌈its games ÷
                concurrent⌉ game lengths. An SPRT shows its time at the estimated games, then at its
                cap.
              </HelpTip>
            </dt>
            <dd class="num">{{ duration }}</dd>
          </template>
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
