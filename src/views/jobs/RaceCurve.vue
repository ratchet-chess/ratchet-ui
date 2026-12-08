<script setup lang="ts">
/**
 * A race's curve over its axis, as its producer fitted it: the best edge, the narrowest width, the peak beside the
 * parabola's check, and a chart of each candidate's Elo against its value with the fitted curve and its 95% band.
 */
import { computed } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Panel from '../../components/Panel.vue';
import StatCard from '../../components/StatCard.vue';
import type { RaceCurve, RaceStandings } from '../../manager/api.ts';
import {
  axisText,
  curveAt,
  curveRead,
  curveValues,
  niceTicks,
  valueText,
} from '../../manager/curve.ts';
import { signed } from '../../ui/format.ts';

const props = defineProps<{
  race: RaceStandings;
  /** the race's curve, which the page shows this panel for */
  curve: RaceCurve;
}>();

const read = computed(() => curveRead(props.race));
const parabola = computed(() => props.curve.parabola);
/** the candidates on the curve, with a read */
const points = computed(() =>
  props.race.candidates.flatMap((c) =>
    c.value === undefined || !c.read ? [] : [{ ...c, value: c.value, read: c.read }],
  ),
);

// ── the view ───────────────────────────────────────────────────────────────
/** the x range: the values, padded; a peak past an edge stays out, and an arrow names it */
const xRange = computed(() => {
  const xs = curveValues(props.race);
  const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
  const pad = (hi - lo) * 0.08 || 1;
  return { lo: lo - pad, hi: hi + pad };
});
/** the y range: the base and every interval, padded; the band may run past it at the ends, and is cut there */
const yRange = computed(() => {
  const ys = points.value.flatMap((c) => [c.read.value - c.read.ci, c.read.value + c.read.ci]);
  const [lo, hi] = [Math.min(0, ...ys), Math.max(0, ...ys)];
  const pad = (hi - lo) * 0.12 || 1;
  return { lo: lo - pad, hi: hi + pad };
});
/** a value's and an Elo's place, in percent of the plot from its left and its top */
const px = (x: number) => (100 * (x - xRange.value.lo)) / (xRange.value.hi - xRange.value.lo);
const py = (y: number) => {
  const { lo, hi } = yRange.value;
  return (100 * (hi - Math.min(hi, Math.max(lo, y)))) / (hi - lo);
};
const inX = (x: number) => x >= xRange.value.lo && x <= xRange.value.hi;

/** the fitted curve and its band, sampled across the range */
const drawn = computed(() => {
  const p = parabola.value;
  if (!p) return null;
  const { lo, hi } = xRange.value;
  const at = Array.from({ length: 121 }, (_, i) => {
    const x = lo + ((hi - lo) * i) / 120;
    return { x, ...curveAt(p, x) };
  });
  const xy = (x: number, y: number) => `${px(x).toFixed(2)},${py(y).toFixed(2)}`;
  const upper = at.map((q) => xy(q.x, q.value + q.ci));
  const lower = at.toReversed().map((q) => xy(q.x, q.value - q.ci));
  return {
    line: `M${at.map((q) => xy(q.x, q.value)).join('L')}`,
    band: `M${upper.join('L')}L${lower.join('L')}Z`,
  };
});
/** the peak's line, when it lies inside the values */
const peakAt = computed(() => {
  const v = parabola.value?.peak.value;
  return v === null || v === undefined || read.value.past || !inX(v) ? null : px(v);
});
/** the peak's 95% interval, only when it closes, cut to the range */
const peakSpan = computed(() => {
  const pk = parabola.value?.peak;
  if (!pk || pk.lo === null || pk.hi === null) return null;
  const [a, b] = [px(Math.max(pk.lo, xRange.value.lo)), px(Math.min(pk.hi, xRange.value.hi))];
  return b > a ? { left: a, width: b - a } : null;
});

const yTicks = computed(() => niceTicks(yRange.value.lo, yRange.value.hi, 5));
const xTicks = computed(() => niceTicks(xRange.value.lo, xRange.value.hi, 5));
/** an x label is centered on its tick, but an end one keeps inside the plot */
const tickAlign = (at: number) =>
  at < 6 ? '' : at > 94 ? '-translate-x-full' : '-translate-x-1/2';

/** what the chart cannot show: a base off the curve, and the candidates off it */
const offNote = computed(() => {
  const off = props.race.candidates.flatMap((c) =>
    c.value === undefined && c.read
      ? [`${c.name} ${signed(c.read.value)} ± ${c.read.ci.toFixed(1)}`]
      : [],
  );
  return [
    props.curve.base === null ? 'base off the curve, so the curve has its own level' : '',
    off.length ? `off the curve: ${off.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
});
</script>

<template>
  <Panel title="Curve" :note="`${curve.axis} · Elo over the base · 95% intervals and band`">
    <div class="grid grid-cols-2 gap-2 px-3 pt-2.5 @3xl:grid-cols-4">
      <StatCard label="Best">
        <template #help>
          <HelpTip
            >Where the fitted curve is highest within the values. At an edge, the next race adds a
            value past it.</HelpTip
          >
        </template>
        {{ read.best.value }}
        <template #sub>{{ read.best.sub }}</template>
      </StatCard>
      <StatCard label="Width">
        <template #help>
          <HelpTip
            >How far from a peak the curve falls 1 Elo: the lower bound of its 95% interval. The
            bounds and the step of a later tune scale from it.</HelpTip
          >
        </template>
        {{ read.width.value }}
        <template #sub>{{ read.width.sub }}</template>
      </StatCard>
      <StatCard label="Peak">
        <template #help>
          <HelpTip side="left"
            >The fitted curve's top, with its 95% interval. Read it beside the parabola check: a
            strained parabola misplaces it.</HelpTip
          >
        </template>
        <span class="block truncate">{{ read.peak.value }}</span>
        <template #sub>{{ read.peak.sub }}</template>
      </StatCard>
      <StatCard label="Parabola check">
        <template #help>
          <HelpTip side="left"
            >The parabola's residual: chi-square on its degrees of freedom, and the chance of one as
            large if the curve were a parabola. Below 0.1 it is strained. With no degree of freedom
            left, nothing checks it.</HelpTip
          >
        </template>
        <span :class="{ 'text-warn': read.check.strained }">{{ read.check.value }}</span>
        <template #sub>{{ read.check.sub }}</template>
      </StatCard>
    </div>

    <figure v-if="points.length > 0" class="px-3 pt-3 pb-2">
      <div class="flex gap-1.5">
        <div class="num relative w-10 shrink-0 text-right text-label text-faint">
          <span
            v-for="t in yTicks"
            :key="t"
            class="absolute right-0 -translate-y-1/2"
            :style="{ top: `${py(t)}%` }"
            >{{ t === 0 ? 'base' : signed(t, 0) }}</span
          >
        </div>
        <div class="relative h-56 min-w-0 flex-1 @3xl:h-64">
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            class="absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <line
              v-for="t in yTicks"
              :key="t"
              x1="0"
              x2="100"
              :y1="py(t)"
              :y2="py(t)"
              :class="t === 0 ? 'stroke-line-strong' : 'stroke-row'"
              vector-effect="non-scaling-stroke"
            />
            <rect
              v-if="peakSpan"
              :x="peakSpan.left"
              :width="peakSpan.width"
              y="0"
              height="100"
              class="fill-good opacity-10"
            />
            <template v-if="drawn">
              <path :d="drawn.band" class="fill-accent opacity-15" />
              <path
                :d="drawn.line"
                class="fill-none stroke-accent"
                stroke-width="1.75"
                stroke-linejoin="round"
                vector-effect="non-scaling-stroke"
              />
            </template>
            <line
              v-if="peakAt !== null"
              :x1="peakAt"
              :x2="peakAt"
              y1="0"
              y2="100"
              class="stroke-good"
              stroke-dasharray="3 3"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <span
            v-if="peakAt !== null"
            class="absolute top-0 ml-1 text-label text-good"
            :style="{ left: `${peakAt}%` }"
            >peak</span
          >
          <span
            v-if="read.past"
            class="absolute top-0 text-label text-good"
            :class="read.past === 'high' ? 'right-0' : 'left-0'"
            >{{ read.past === 'high' ? 'peak past this edge →' : '← peak past this edge' }}</span
          >
          <span
            v-if="curve.base !== null && inX(curve.base)"
            class="absolute size-2 -translate-1/2 border-[1.5px] border-dim bg-panel"
            :style="{ left: `${px(curve.base)}%`, top: `${py(0)}%` }"
            :title="`base at ${valueText(curve.base)}`"
          />
          <div
            v-for="(c, i) in points"
            :key="i"
            class="group absolute w-4 -translate-x-1/2"
            :style="{
              left: `${px(c.value)}%`,
              top: `${py(c.read.value + c.read.ci)}%`,
              height: `${py(c.read.value - c.read.ci) - py(c.read.value + c.read.ci)}%`,
            }"
            :title="`${c.name} · ${curve.axis} ${valueText(c.value)}: ${signed(c.read.value)} ± ${c.read.ci.toFixed(1)} Elo${c.out ? ` · ${c.out}` : ''}`"
          >
            <span
              class="absolute inset-y-0 left-1/2 w-px"
              :class="c.out ? 'bg-faint' : 'bg-dim group-hover:bg-text'"
            />
            <span
              class="absolute top-0 left-1/4 h-px w-1/2"
              :class="c.out ? 'bg-faint' : 'bg-dim'"
            />
            <span
              class="absolute bottom-0 left-1/4 h-px w-1/2"
              :class="c.out ? 'bg-faint' : 'bg-dim'"
            />
          </div>
          <span
            v-for="(c, i) in points"
            :key="`dot-${i}`"
            class="pointer-events-none absolute size-2 -translate-1/2 rounded-full"
            :class="c.out ? 'bg-faint' : 'bg-text'"
            :style="{ left: `${px(c.value)}%`, top: `${py(c.read.value)}%` }"
          />
        </div>
      </div>
      <div class="num relative mt-1 ml-11.5 h-4 text-label text-faint">
        <span
          v-for="t in xTicks"
          :key="t"
          class="absolute"
          :class="tickAlign(px(t))"
          :style="{ left: `${px(t)}%` }"
          >{{ axisText(t) }}</span
        >
      </div>
      <figcaption class="text-right text-label text-dim">{{ curve.axis }}</figcaption>
    </figure>
    <p v-if="offNote" class="num px-3 pb-2 text-small text-dim">{{ offNote }}</p>
  </Panel>
</template>
