<script setup lang="ts">
/**
 * Variant A two-tier Setup type selector shared by `TournamentSetup` and `LeagueSetup`:
 * top row switches `Match | Tournament | Rating & leagues`; second row appears only when the
 * active category has multiple formats (`Round robin | Gauntlet | Swiss | Knockout` or
 * `Multi-elim | Placement | League`).
 */
import { computed, ref, watch } from 'vue';
import Segmented from '../../components/Segmented.vue';
import {
  RUN_CATEGORIES,
  RUN_TYPES,
  runTypeSpec,
  type RunCategory,
  type RunTypeId,
} from './runTypes.ts';

const props = defineProps<{ modelValue: RunTypeId }>();
const emit = defineEmits<{ 'update:modelValue': [value: RunTypeId] }>();

const lastTournament = ref<RunTypeId>('roundrobin');
const lastRating = ref<RunTypeId>('multielim');

watch(
  () => props.modelValue,
  (id) => {
    const spec = runTypeSpec(id);
    if (spec.category === 'tournament') lastTournament.value = id;
    else if (spec.category === 'rating') lastRating.value = id;
  },
  { immediate: true },
);

const activeSpec = computed(() => runTypeSpec(props.modelValue));

const category = computed<RunCategory>({
  get: () => activeSpec.value.category,
  set: (cat) => {
    if (cat === 'match') emit('update:modelValue', 'match');
    else if (cat === 'tournament') emit('update:modelValue', lastTournament.value);
    else emit('update:modelValue', lastRating.value);
  },
});

const subOptions = computed(() =>
  activeSpec.value.category === 'match'
    ? []
    : RUN_TYPES.filter((t) => t.category === activeSpec.value.category).map((t) => ({
        value: t.id,
        label: t.label,
      })),
);

const subModel = computed<RunTypeId>({
  get: () => props.modelValue,
  set: (id) => emit('update:modelValue', id),
});

const row = 'mb-3 grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 last:mb-0';
const label = 'pt-1.5 text-dense text-dim';
</script>

<template>
  <div>
    <div :class="row">
      <span :class="label">Type</span>
      <div class="min-w-0">
        <Segmented v-model="category" :options="RUN_CATEGORIES" />
        <p v-if="subOptions.length === 0" class="mt-1.5 text-small text-dim">
          {{ activeSpec.cue }}
        </p>
      </div>
    </div>

    <div v-if="subOptions.length > 0" :class="row">
      <span :class="label">Format</span>
      <div class="min-w-0">
        <Segmented v-model="subModel" :options="subOptions" />
        <p class="mt-1.5 text-small text-dim">{{ activeSpec.cue }}</p>
      </div>
    </div>
  </div>
</template>
