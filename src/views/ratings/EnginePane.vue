<script setup lang="ts">
/** One engine of the rating list: its rating after each collection, and its results by opponent. */
import { computed, ref, watch } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Pager from '../../components/Pager.vue';
import type { HeadToHead, Row } from '../../ratings/list.ts';
import { MAX_POINTS, type ProgressPoint } from '../../ratings/progress.ts';
import { count, signed } from '../../ui/format.ts';
import { clampPage, pageCount, slicePage } from '../../ui/page.ts';

const props = defineProps<{
  name: string;
  /** its row in the list; undefined when the filters leave it out */
  row: Row | undefined;
  /** its rating on the list's scale */
  rating: string;
  /** the points fitted so far, oldest first */
  points: readonly ProgressPoint[];
  /** how many points the chart will hold once every fit is done */
  slots: number;
  /** a collection's name, by id */
  collectionName: (id: string) => string;
  opponents: readonly HeadToHead[];
}>();
const emit = defineEmits<{ close: [] }>();
const root = ref<HTMLElement | null>(null);
defineExpose({ root });

// ── the chart ───────────────────────────────────────────────────────────────
const W = 380;
const H = 140;
const PAD = { left: 40, right: 8, top: 8, bottom: 18 };
const rated = computed(() => props.points.filter((p) => p.elo !== null));
const span = computed(() => {
  const lo = Math.min(...rated.value.map((p) => (p.elo ?? 0) - p.error));
  const hi = Math.max(...rated.value.map((p) => (p.elo ?? 0) + p.error));
  const pad = Math.max(10, (hi - lo) * 0.08);
  return { lo: lo - pad, hi: hi + pad };
});
/** a gap's band; the points sit half a band in from each edge, so a band stays in the plot */
const band = computed(() => Math.min(18, (W - PAD.left - PAD.right) / Math.max(1, props.slots)));
const x = (k: number) => {
  const inner = W - PAD.left - PAD.right - band.value;
  const n = props.slots;
  return PAD.left + band.value / 2 + (n > 1 ? (k * inner) / (n - 1) : inner / 2);
};
const y = (elo: number) =>
  PAD.top + ((span.value.hi - elo) * (H - PAD.top - PAD.bottom)) / (span.value.hi - span.value.lo);
/** the line, broken where the engine has no rating on the scale */
const path = computed(() => {
  let d = '';
  let pen = false;
  props.points.forEach((p, k) => {
    if (p.elo === null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(k).toFixed(1)},${y(p.elo).toFixed(1)}`;
    pen = true;
  });
  return d;
});
const ticks = computed(() => {
  const { lo, hi } = span.value;
  const step = [10, 20, 50, 100, 200, 500, 1000].find((s) => (hi - lo) / s <= 4) ?? 1000;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(t);
  return out;
});
const pointTitle = (p: ProgressPoint) =>
  `${props.collectionName(p.id)}: ${
    p.elo === null ? 'outside the anchor’s pool' : `${Math.round(p.elo)} ± ${Math.round(p.error)}`
  }, ${count(p.games)} games`;

// ── opponents ───────────────────────────────────────────────────────────────
const PAGE = 20;
const page = ref(0);
const pages = computed(() => pageCount(props.opponents.length, PAGE));
watch(pages, (p) => (page.value = clampPage(page.value, p)));
watch(
  () => props.name,
  () => (page.value = 0),
);
const shown = computed(() => slicePage(props.opponents, page.value, PAGE));
const score = (m: HeadToHead) => (m.games > 0 ? (100 * (m.wins + m.draws / 2)) / m.games : 0);
</script>

<template>
  <section ref="root" class="mb-3 min-w-0 scroll-mt-3 rounded-md border border-line bg-panel">
    <h2
      class="subhead flex items-center gap-2 rounded-t-md border-b border-line bg-panel2 px-3 py-1.5"
    >
      <span class="truncate text-text" :title="name">{{ name }}</span>
      <span v-if="row" class="num shrink-0 font-normal text-faint"
        >{{ rating }} · {{ count(row.games) }} games</span
      >
      <button
        class="ml-auto btn-sm px-1"
        title="Close"
        aria-label="Close engine"
        @click="emit('close')"
      >
        ✕
      </button>
    </h2>

    <div class="border-b border-line px-3 py-2">
      <div class="mb-1 flex items-center gap-1.5 text-small text-dim">
        Progress
        <HelpTip side="left"
          >Its rating after the collections it played in, oldest change first: one fit over that
          collection and every counted one before it. Past {{ MAX_POINTS }} collections, the points
          spread evenly over them. Shaded: outside the anchor's pool then, so no rating on its
          scale.</HelpTip
        >
      </div>
      <p v-if="slots === 0" class="text-dense text-dim">No collection to chart.</p>
      <p v-else-if="points.length < slots && rated.length === 0" class="text-dense text-dim">
        Loading…
      </p>
      <p v-else-if="rated.length === 0" class="text-dense text-dim">
        Never in the anchor's pool in these collections.
      </p>
      <svg
        v-else
        :viewBox="`0 0 ${W} ${H}`"
        class="block w-full max-w-[420px]"
        role="img"
        aria-label="progress"
      >
        <template v-for="(p, k) in points" :key="`b${p.id}`">
          <rect
            v-if="p.elo === null"
            :x="x(k) - band / 2"
            :y="PAD.top"
            :width="band"
            :height="H - PAD.top - PAD.bottom"
            class="fill-hover"
          >
            <title>{{ pointTitle(p) }}</title>
          </rect>
        </template>
        <template v-for="t in ticks" :key="t">
          <line
            :x1="PAD.left"
            :x2="W - PAD.right"
            :y1="y(t)"
            :y2="y(t)"
            class="stroke-row"
            stroke-width="1"
          />
          <text :x="PAD.left - 4" :y="y(t) + 3" text-anchor="end" class="num fill-faint text-label">
            {{ t }}
          </text>
        </template>
        <template v-for="(p, k) in points" :key="p.id">
          <line
            v-if="p.elo !== null"
            :x1="x(k)"
            :x2="x(k)"
            :y1="y(p.elo - p.error)"
            :y2="y(p.elo + p.error)"
            class="stroke-line-strong"
            stroke-width="1"
          />
        </template>
        <path :d="path" fill="none" class="stroke-accent" stroke-width="1.75" />
        <template v-for="(p, k) in points" :key="`c${p.id}`">
          <circle v-if="p.elo !== null" :cx="x(k)" :cy="y(p.elo)" r="2.5" class="fill-accent">
            <title>{{ pointTitle(p) }}</title>
          </circle>
        </template>
        <text :x="PAD.left" :y="H - 3" class="fill-faint text-label">oldest</text>
        <text :x="W - PAD.right" :y="H - 3" text-anchor="end" class="fill-faint text-label">
          newest
        </text>
      </svg>
    </div>

    <div class="subhead flex items-center gap-2 px-3 pt-2 pb-1">
      By opponent
      <span class="num font-normal text-faint">{{ count(opponents.length) }}</span>
    </div>
    <div class="@container overflow-x-auto">
      <table class="w-full border-collapse text-dense">
        <thead>
          <tr class="text-right text-small text-dim">
            <th class="th text-left">opponent</th>
            <th class="th">games</th>
            <th class="th hidden @lg:table-cell">W</th>
            <th class="th hidden @lg:table-cell">D</th>
            <th class="th hidden @lg:table-cell">L</th>
            <th class="th">score %</th>
            <th class="th">Elo diff</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="m in shown" :key="m.b" class="border-b border-row last:border-b-0">
            <td class="max-w-0 truncate px-2 py-1 text-left" :title="m.b">{{ m.b }}</td>
            <td
              class="num px-2 py-1 text-right"
              :title="`W ${count(m.wins)} · D ${count(m.draws)} · L ${count(m.losses)}`"
            >
              {{ count(m.games) }}
            </td>
            <td class="num hidden px-2 py-1 text-right text-good @lg:table-cell">
              {{ count(m.wins) }}
            </td>
            <td class="num hidden px-2 py-1 text-right text-dim @lg:table-cell">
              {{ count(m.draws) }}
            </td>
            <td class="num hidden px-2 py-1 text-right text-bad @lg:table-cell">
              {{ count(m.losses) }}
            </td>
            <td class="num px-2 py-1 text-right">{{ score(m).toFixed(1) }}</td>
            <td class="num px-2 py-1 text-right">{{ m.mark }}{{ signed(m.gap, 0) }}</td>
          </tr>
          <tr v-if="opponents.length === 0">
            <td colspan="7" class="px-2 py-1.5 text-dim">No games under these filters.</td>
          </tr>
        </tbody>
      </table>
    </div>
    <Pager
      v-if="pages > 1"
      v-model="page"
      :pages="pages"
      class="border-t border-line px-3 py-1.5"
    />
  </section>
</template>
