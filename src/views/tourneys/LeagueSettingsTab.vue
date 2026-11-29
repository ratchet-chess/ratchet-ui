<script setup lang="ts">
/**
 * Settings tab of `LeaguePage`: edits persistent `LeagueConfig` fields via shared
 * `LeagueConfigFields`, validates every numeric field and time control before persisting, and
 * clears its confirmation timer on unmount.
 */
import { computed, onUnmounted, ref, watch } from 'vue';
import Panel from '../../components/Panel.vue';
import { resolveControl } from '../../chess/clock.ts';
import { STANDARD_ADJUDICATION, type Adjudication } from '../../match/adjudicate.ts';
import type { BookRule, LeagueConfig, SeamKind, TransitionKind } from '../../match/league.ts';
import { useLeagues, type LeagueItem } from '../../stores/leagues.ts';
import LeagueConfigFields from './LeagueConfigFields.vue';

const props = defineProps<{
  league: LeagueItem;
  entrants: readonly string[];
}>();

const leagues = useLeagues();

type AdjChoice = 'standard' | 'draw' | 'none';

function adjChoiceOf(adj: Adjudication | null): AdjChoice {
  return adj === null ? 'none' : adj.resign === null ? 'draw' : 'standard';
}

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
const editAdj = ref<AdjChoice>(adjChoiceOf(props.league.config.adjudication));
const editBookRules = ref<BookRule[]>(props.league.config.bookRules.map((r) => ({ ...r })));

const saving = ref(false);
const savedNote = ref('');
const saveError = ref('');
let savedTimer: ReturnType<typeof setTimeout> | undefined;

onUnmounted(() => {
  clearTimeout(savedTimer);
});

watch(
  () => props.league.config.id,
  () => {
    const c = props.league.config;
    editName.value = c.name;
    editTargetSize.value = c.targetSize;
    editCycles.value = c.cycles;
    editSeamKind.value = c.seam.kind;
    editSeamCount.value = c.seam.count;
    editSeamPairs.value = c.seam.pairs;
    editTransition.value = c.transition;
    editMovers.value = c.movers;
    editLatest.value = c.latestPerFamily;
    editControl.value = c.control;
    editPaired.value = c.paired;
    editConcurrency.value = c.concurrency;
    editAdj.value = adjChoiceOf(c.adjudication);
    editBookRules.value = c.bookRules.map((r) => ({ ...r }));
    saveError.value = '';
    savedNote.value = '';
  },
);

const posInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 1;

const validationError = computed(() => {
  if (!resolveControl(editControl.value)) return 'Invalid time control.';
  if (!posInt(editTargetSize.value) || editTargetSize.value < 2) {
    return 'Target size must be a whole number ≥ 2.';
  }
  if (!posInt(editCycles.value)) return 'Cycles must be a whole number ≥ 1.';
  if (editSeamKind.value !== 'none' && !posInt(editSeamCount.value)) {
    return 'Seam engine count must be a whole number ≥ 1.';
  }
  if (editSeamKind.value === 'playoff' && !posInt(editSeamPairs.value)) {
    return 'Playoff pairs must be a whole number ≥ 1.';
  }
  if (editTransition.value === 'promo-rel' && !posInt(editMovers.value)) {
    return 'Direct movers must be a whole number ≥ 1.';
  }
  if (!posInt(editConcurrency.value)) return 'Concurrent games must be a whole number ≥ 1.';
  if (editBookRules.value.some((r) => r.minElo !== null && !Number.isFinite(r.minElo))) {
    return 'Every Elo band threshold must be a finite number.';
  }
  return '';
});

async function saveSettings(): Promise<void> {
  saveError.value = '';
  savedNote.value = '';
  if (validationError.value) return;
  if (saving.value) return;
  saving.value = true;
  try {
    const adj: Adjudication | null =
      editAdj.value === 'none'
        ? null
        : editAdj.value === 'draw'
          ? { ...STANDARD_ADJUDICATION, resign: null }
          : STANDARD_ADJUDICATION;
    const next: LeagueConfig = {
      ...props.league.config,
      name: editName.value.trim() || props.league.config.name,
      targetSize: editTargetSize.value,
      cycles: editCycles.value,
      seam: {
        kind: editSeamKind.value,
        count: posInt(editSeamCount.value) ? editSeamCount.value : props.league.config.seam.count,
        pairs: posInt(editSeamPairs.value) ? editSeamPairs.value : props.league.config.seam.pairs,
      },
      transition: editTransition.value,
      movers: posInt(editMovers.value) ? editMovers.value : props.league.config.movers,
      latestPerFamily: editLatest.value,
      control: editControl.value,
      bookRules: editBookRules.value.map((r) => ({
        minElo: r.minElo !== null ? Math.round(r.minElo) : null,
        book: r.book,
      })),
      adjudication: adj,
      concurrency: editConcurrency.value,
      paired: editPaired.value,
    };
    await leagues.updateConfig(props.league.config.id, next);
    savedNote.value = 'Saved';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => (savedNote.value = ''), 3000);
  } catch (e) {
    saveError.value = `Could not save settings: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    saving.value = false;
  }
}

const formRow = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const formLabel = 'pt-1.5 text-dense text-dim';
</script>

<template>
  <Panel title="League settings" note="applies to future seasons and playoffs">
    <LeagueConfigFields
      v-model:target-size="editTargetSize"
      v-model:cycles="editCycles"
      v-model:seam-kind="editSeamKind"
      v-model:seam-count="editSeamCount"
      v-model:seam-pairs="editSeamPairs"
      v-model:transition="editTransition"
      v-model:movers="editMovers"
      v-model:book-rules="editBookRules"
      v-model:control="editControl"
      v-model:paired="editPaired"
      v-model:latest-per-family="editLatest"
      v-model:adjudication="editAdj"
      v-model:concurrency="editConcurrency"
      :entrants="entrants"
      show-latest-per-family
      first-section-title="Divisions and slicing"
    >
      <template #field>
        <div :class="formRow">
          <span :class="formLabel">Name</span>
          <input v-model="editName" class="field w-full max-w-md" />
        </div>
      </template>
    </LeagueConfigFields>

    <div class="flex flex-wrap items-center gap-3 border-t border-row px-3.5 py-3">
      <button type="button" class="btn-primary" :disabled="saving" @click="saveSettings">
        {{ saving ? 'Saving…' : 'Save settings' }}
      </button>
      <span v-if="validationError || saveError" class="text-dense text-bad">
        {{ validationError || saveError }}
      </span>
      <span v-else-if="savedNote" class="text-dense text-good">{{ savedNote }}</span>
    </div>
  </Panel>
</template>
