<script setup lang="ts">
/**
 * A race's standings, as its producer posted them: its cards, each candidate's read over the base with its interval
 * on one shared axis and its gap to the drop rule, and a round robin's pairings as a crosstable.
 */
import { computed } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Panel from '../../components/Panel.vue';
import StatCard from '../../components/StatCard.vue';
import { valueText } from '../../manager/curve.ts';
import type { RaceCandidate, RaceStandings } from '../../manager/api.ts';
import { count, signed } from '../../ui/format.ts';
import RaceCurve from './RaceCurve.vue';

const props = defineProps<{
  race: RaceStandings;
  base: string;
  /** the games of every pairing */
  games?: number;
  /** the race has ended, so no candidate drops any more */
  over: boolean;
}>();

const robin = computed(() => props.race.unit === 'Elo');
/** the leader's card takes two columns, so its name shows whole */
const COLUMNS: Record<number, string> = {
  3: '@3xl:grid-cols-3',
  4: '@3xl:grid-cols-4',
  5: '@3xl:grid-cols-5',
};
/** the cards' columns at width: two for the leader's, then one each for next drop, games and the fit check */
const columns = computed(() => 3 + Number(!props.over) + Number(robin.value));
const n = computed(() => props.race.candidates.length);
const left = computed(() => props.race.candidates.filter((c) => !c.out).length);
/**
 * the top read, which the card, the row's tag and the run's chip all name; in a star race the best lower bound the
 * others are read against may be another candidate's, which the axis's dashed line marks
 */
const leader = computed(() => {
  const top = props.race.candidates[0];
  return top?.read && !top.out ? top : null;
});
/** below the width that holds every card in one row, the last card fills its row when it would sit alone */
const lastFills = computed(() => (columns.value - 2) % 2 === 1);

// ── the drop rule ──────────────────────────────────────────────────────────
const DROP_HELP = computed(() =>
  robin.value
    ? `The fit's lead of the leader over the candidate, in standard errors. A candidate drops past ${props.race.drop.at.toFixed(2)}, once every candidate left has ${count(props.race.drop.games)} games.`
    : `How far the candidate's upper bound is above the best lower bound, in nElo. A candidate drops below 0, once every candidate left has ${count(props.race.drop.games)} games.`,
);
/** how near the drop a candidate is, as the share of a bar: a round robin's gap over its threshold; a star race's margin over the most it can be, twice its own interval */
function nearness(c: RaceCandidate): number {
  if (c.gap === null || !c.read) return 0;
  const share = robin.value
    ? c.gap / props.race.drop.at
    : 1 + (c.gap - props.race.drop.at) / (2 * c.read.ci);
  return Math.min(1, Math.max(0, share));
}
/** the gap in the rule's words: `1.6 SE`, or a star race's margin `18.1` */
/** the gap as the rule's reader counts it: a round robin's lead in SE, or a star race's margin in nElo */
const gapValue = (c: RaceCandidate) =>
  c.gap === null ? '' : (robin.value ? c.gap : props.race.drop.at - c.gap).toFixed(1);
/** the candidate left nearest its drop */
const nearest = computed(() =>
  props.race.candidates
    .filter((c) => !c.out && c.gap !== null)
    .reduce<RaceCandidate | null>(
      (a, c) => (a === null || (c.gap ?? -Infinity) > (a.gap ?? -Infinity) ? c : a),
      null,
    ),
);

// ── the shared axis ────────────────────────────────────────────────────────
const axis = computed(() => {
  const reads = props.race.candidates.flatMap((c) => (c.read ? [c.read] : []));
  let lo = Math.min(0, ...reads.map((r) => r.value - r.ci));
  let hi = Math.max(0, ...reads.map((r) => r.value + r.ci));
  const pad = (hi - lo) * 0.06 || 1;
  lo -= pad;
  hi += pad;
  // a few labels, so they stay apart in a narrow column
  const step = [1, 2, 5, 10, 20, 50, 100].find((s) => (hi - lo) / s <= 4) ?? 200;
  // before a read the axis has no scale to show
  const ticks: number[] = [];
  const at = (v: number) => (100 * (v - lo)) / (hi - lo);
  if (reads.length > 0) for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  // a label that would crowd the base's is left out
  return { at, ticks: ticks.filter((t) => t === 0 || Math.abs(at(t) - at(0)) >= 18) };
});
/** a tick's label is centered on its tick, but an end one keeps inside the column */
const tickAlign = (at: number) =>
  at < 10 ? '' : at > 90 ? '-translate-x-full' : '-translate-x-1/2';
/** a star race's line: the best lower bound, which an upper bound must stay above */
const cut = computed(() => {
  if (robin.value || !props.race.drop.open) return null;
  const holder = props.race.candidates.find((c) => !c.out && c.gap === null && c.read);
  return holder?.read ? holder.read.value - holder.read.ci : null;
});

// ── the pairings ───────────────────────────────────────────────────────────
/** the crosstable's rows and columns: the candidates in standings order, then the base */
const order = computed(() => [...props.race.candidates.keys(), -1]);
const nameOf = (i: number) => (i < 0 ? props.base : (props.race.candidates[i]?.name ?? ''));
/** row i's pairing with column j, read as i's over j */
function cell(i: number, j: number) {
  for (const p of props.race.pairings ?? []) {
    if (p.a === i && p.b === j) return p;
    if (p.a === j && p.b === i) {
      const flip = (e?: { value: number; ci: number }) => e && { value: -e.value, ci: e.ci };
      return { ...p, own: flip(p.own), fit: flip(p.fit) };
    }
  }
  return null;
}
/** the crosstable: each row's cells, null on its own diagonal, with each cell's hover text */
const grid = computed(() =>
  order.value.map((i) => ({
    i,
    cells: order.value.map((j) => {
      const p = i === j ? null : cell(i, j);
      const title = p?.own
        ? `${nameOf(i)} over ${nameOf(j)}: own ${signed(p.own.value)} ± ${p.own.ci.toFixed(1)} Elo, ${count(p.games)} games` +
          (p.fit ? ` · fit ${signed(p.fit.value)} ± ${p.fit.ci.toFixed(1)}` : '')
        : undefined;
      return { j, p, title };
    }),
  })),
);
const gamesShort = (g: number) => (g >= 1000 ? `${(g / 1000).toFixed(1)}k` : String(g));
/** a cell's tint: its sign, stronger with its size up to 30 */
const tint = (v: number) =>
  `color-mix(in srgb, var(--color-${v >= 0 ? 'good' : 'bad'}) ${Math.min(1, Math.abs(v) / 30) * 22}%, transparent)`;
</script>

<template>
  <div class="mb-3 grid grid-cols-2 gap-2" :class="COLUMNS[columns]">
    <StatCard label="Leader" class="col-span-2">
      <span class="block truncate" :title="leader?.name">{{ leader?.name ?? '—' }}</span>
      <template #sub>
        <template v-if="leader?.read"
          >{{ signed(leader.read.value) }} ± {{ leader.read.ci.toFixed(1) }} {{ race.unit }} over
          the base</template
        >
        <template v-else>no read yet</template>
      </template>
    </StatCard>
    <StatCard v-if="!over" label="Next drop">
      <template #help>
        <HelpTip>{{ DROP_HELP }}</HelpTip>
      </template>
      <template v-if="race.drop.open && nearest">
        {{ gapValue(nearest) }}
        <span class="text-dense font-normal text-dim">{{
          robin ? `of ${race.drop.at.toFixed(2)} SE` : 'nElo margin'
        }}</span>
      </template>
      <template v-else>—</template>
      <template #sub>
        <span v-if="race.drop.open && nearest" class="block truncate" :title="nearest.name">{{
          nearest.name
        }}</span>
        <template v-else-if="race.drop.open">no candidate to drop</template>
        <template v-else>from {{ count(race.drop.games) }} games each</template>
      </template>
      <template #below>
        <div class="relative mt-1 h-1.5 rounded-full bg-track">
          <div
            class="absolute inset-y-0 left-0 rounded-full bg-warn"
            :style="{
              width: `${race.drop.open && nearest ? 100 * nearness(nearest) : 0}%`,
            }"
          />
        </div>
      </template>
    </StatCard>
    <StatCard label="Games" :class="{ 'col-span-2 @3xl:col-span-1': !robin && lastFills }">
      {{ games === undefined ? '—' : count(games) }}
      <template #sub>{{ left }} of {{ n }} candidates left</template>
    </StatCard>
    <StatCard v-if="robin" label="Fit check" :class="{ 'col-span-2 @3xl:col-span-1': lastFills }">
      <template #help>
        <HelpTip side="left"
          >The fit's residual: chi-square on its degrees of freedom. Near one per degree, strengths
          add along a path, as the fit assumes. Far above it, some pairing disagrees with the
          rest.</HelpTip
        >
      </template>
      {{ race.fit ? `χ² ${race.fit.chi2.toFixed(1)}` : '—' }}
      <template #sub>{{
        race.fit ? `on ${race.fit.df} degrees of freedom` : 'no fit yet'
      }}</template>
    </StatCard>
  </div>

  <RaceCurve v-if="race.curve" :race="race" :curve="race.curve" />

  <Panel
    title="Standings"
    :note="`${race.unit} over the base · ${robin ? `the round robin's fit` : 'each against the base'}`"
  >
    <div class="overflow-x-auto">
      <table class="w-full text-left text-dense">
        <thead class="text-small text-dim">
          <tr>
            <th class="th pl-3">#</th>
            <th class="th">candidate</th>
            <th v-if="race.curve" class="th text-right">{{ race.curve.axis }}</th>
            <th class="th text-right">games</th>
            <th class="th text-right">{{ race.unit }}</th>
            <th class="th w-2/5 min-w-36">
              <span class="relative block h-4">
                <span
                  v-for="t in axis.ticks"
                  :key="t"
                  class="num absolute text-faint"
                  :class="tickAlign(axis.at(t))"
                  :style="{ left: `${axis.at(t)}%` }"
                  >{{ t === 0 ? 'base' : signed(t, 0) }}</span
                >
              </span>
            </th>
            <th class="th pr-3">
              <span class="inline-flex items-center gap-1"
                >drop <HelpTip side="left">{{ DROP_HELP }}</HelpTip></span
              >
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(c, i) in race.candidates"
            :key="i"
            class="border-b border-row"
            :class="{ 'text-faint': c.out }"
          >
            <td class="num px-2 py-1 pl-3 text-faint">{{ i + 1 }}</td>
            <td class="px-2 py-1 whitespace-nowrap">
              <span
                class="inline-block max-w-40 truncate align-bottom @3xl:max-w-60"
                :class="{ 'line-through decoration-faint': c.out }"
                :title="c.name"
                >{{ c.name }}</span
              >
            </td>
            <td v-if="race.curve" class="num px-2 py-1 text-right">
              <template v-if="c.value !== undefined">{{ valueText(c.value) }}</template>
              <span v-else class="text-faint">off</span>
            </td>
            <td class="num px-2 py-1 text-right">{{ count(c.games) }}</td>
            <td class="num px-2 py-1 text-right whitespace-nowrap">
              <template v-if="c.read"
                >{{ signed(c.read.value) }}
                <span class="text-dim">± {{ c.read.ci.toFixed(1) }}</span></template
              >
              <template v-else>—</template>
            </td>
            <td class="px-2 py-1">
              <span
                v-if="c.read"
                class="relative block h-3.5"
                :title="`${signed(c.read.value)} ± ${c.read.ci.toFixed(1)} ${race.unit}`"
              >
                <span class="absolute inset-x-0 top-1.5 h-0.5 bg-track" />
                <span
                  class="absolute inset-y-0 w-px bg-line-strong"
                  :style="{ left: `${axis.at(0)}%` }"
                />
                <span
                  v-if="cut !== null"
                  class="absolute -inset-y-0.5 border-l border-dashed border-warn"
                  :style="{ left: `${axis.at(cut)}%` }"
                />
                <span
                  class="absolute top-1 h-1.5 rounded-full opacity-45"
                  :class="c.out ? 'bg-faint' : 'bg-accent'"
                  :style="{
                    left: `${axis.at(c.read.value - c.read.ci)}%`,
                    width: `${axis.at(c.read.value + c.read.ci) - axis.at(c.read.value - c.read.ci)}%`,
                  }"
                />
                <span
                  class="absolute top-0.5 h-2.5 w-0.5 -translate-x-1/2 rounded-full"
                  :class="c.out ? 'bg-faint' : 'bg-accent'"
                  :style="{ left: `${axis.at(c.read.value)}%` }"
                />
              </span>
            </td>
            <td class="num px-2 py-1 pr-3 whitespace-nowrap">
              <template v-if="c.out">{{ c.out }}</template>
              <template v-else-if="!c.read">—</template>
              <span v-else-if="i === 0" class="tag tone-accent">Leader</span>
              <template v-else-if="c.gap === null">—</template>
              <span v-else-if="!race.drop.open" class="text-faint"
                >from {{ count(race.drop.games) }} games</span
              >
              <span v-else class="inline-flex items-center gap-1.5">
                <span class="relative h-1.5 w-12 overflow-hidden rounded-full bg-track">
                  <span
                    class="absolute inset-y-0 left-0 bg-warn"
                    :style="{ width: `${100 * nearness(c)}%` }"
                  />
                </span>
                {{ gapValue(c) }}{{ robin ? ' SE' : '' }}
              </span>
            </td>
          </tr>
          <tr class="bg-panel2 text-dim">
            <td class="px-2 py-1 pl-3" />
            <td class="px-2 py-1 whitespace-nowrap">
              <span
                class="inline-block max-w-40 truncate align-bottom @3xl:max-w-60"
                :title="base"
                >{{ base }}</span
              >
              <span class="tag ml-1.5 tone-dim">Base</span>
            </td>
            <td v-if="race.curve" class="num px-2 py-1 text-right">
              {{ race.curve.base === null ? 'off' : valueText(race.curve.base) }}
            </td>
            <td class="num px-2 py-1 text-right">—</td>
            <td class="num px-2 py-1 text-right">0</td>
            <td class="px-2 py-1" />
            <td class="px-2 py-1 pr-3" />
          </tr>
        </tbody>
      </table>
    </div>
  </Panel>

  <Panel
    v-if="race.pairings && race.pairings.length > 0"
    title="Pairings"
    note="row over column · own Elo, games · hover for the fit"
  >
    <div class="overflow-x-auto px-1 py-1">
      <table class="border-collapse text-dense">
        <thead>
          <tr class="text-small text-dim">
            <th class="px-2 py-0.5" />
            <th class="px-2 py-0.5" />
            <th v-for="j in order" :key="j" class="num px-2 py-0.5 font-medium">
              {{ j < 0 ? 'base' : j + 1 }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in grid" :key="row.i">
            <td class="num px-2 py-0.5 text-right text-faint">
              {{ row.i < 0 ? '' : row.i + 1 }}
            </td>
            <td class="px-2 py-0.5 whitespace-nowrap text-dim">
              <span class="inline-block max-w-48 truncate align-bottom" :title="nameOf(row.i)">{{
                nameOf(row.i)
              }}</span>
            </td>
            <td
              v-for="c in row.cells"
              :key="c.j"
              class="num rounded px-2 py-0.5 text-center leading-tight"
              :style="c.p?.own ? { background: tint(c.p.own.value) } : {}"
              :title="c.title"
            >
              <span v-if="c.j === row.i" class="text-faint">·</span>
              <template v-else-if="c.p?.own">
                {{ signed(c.p.own.value, 0) }}
                <span class="block text-label text-faint">{{ gamesShort(c.p.games) }}</span>
              </template>
              <span v-else class="text-small text-faint">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </Panel>
</template>
