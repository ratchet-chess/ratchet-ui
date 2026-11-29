<script setup lang="ts">
/**
 * Results and standings panels for a tournament: Match cards and charts, Placement, Multi-elim, or
 * standard Standings (paginated), plus Knockout Bracket, small-field Crosstable, and queued field.
 */
import { computed, ref, watch } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import MatchCards from '../../components/MatchCards.vue';
import Pager from '../../components/Pager.vue';
import Panel from '../../components/Panel.vue';
import PentaCounts from '../../components/PentaCounts.vue';
import StatCard from '../../components/StatCard.vue';
import { multiElimTable, placementStatus, type KnockoutMatch } from '../../match/director.ts';
import { gamesPerPair } from '../../match/format.ts';
import { score, TIEBREAK_NAMES, tiebreaks } from '../../match/report.ts';
import { matchSeries } from '../../match/series.ts';
import type { Item } from '../../stores/tournaments.ts';
import { count, sentence, signed } from '../../ui/format.ts';
import { clampPage, pageCount, pageOffset, remapPage, slicePage } from '../../ui/page.ts';
import MatchChart, { type ChartPoint } from './MatchChart.vue';
import { label, roundName } from './show.ts';

const props = withDefaults(
  defineProps<{
    item: Item;
    bracketRounds: readonly (readonly KnockoutMatch[])[];
    queued?: boolean;
  }>(),
  { queued: false },
);

const TABLE_SIZES = [10, 25, 0] as const;
const TIEBREAK_HELP = {
  buchholz:
    'Buchholz: the points of the opponents met, once per game. It breaks a tie on points first in a Swiss.',
  sb: 'Sonneborn-Berger: for each opponent, the points scored against it times its points. It breaks a tie on points.',
} as const;

/** points as a reader writes them: ½ for a half */
const halves = (p: number) => `${Math.floor(p) || (p % 1 ? '' : '0')}${p % 1 ? '½' : ''}`;

// ── match statistics over pairs ────────────────────────────────────────────
const per = computed(() => gamesPerPair(props.item.config.format, props.item.config.paired));
const series = computed(() => {
  const f = props.item.config.format;
  return !props.queued && f.kind === 'match'
    ? matchSeries(props.item.state.games, f.sprt, 200, props.item.config.paired)
    : [];
});
const llrPoints = computed<ChartPoint[]>(() =>
  series.value.flatMap((p) => (p.llr === null ? [] : [{ pairs: p.pairs, value: p.llr }])),
);
const eloPoints = computed<ChartPoint[]>(() =>
  series.value.map((p) => ({
    pairs: p.pairs,
    value: p.elo.value,
    ci: p.elo.ci,
    note: `nElo ${signed(p.nelo.value)}`,
  })),
);

// ── placement, multi-elim, standings, and pagination ───────────────────────
/** per-candidate state for a placement tournament */
const placementRows = computed(() => {
  const i = props.item;
  if (props.queued || i.config.format.kind !== 'placement') return [];
  return placementStatus(i.config.format, i.config.entrants.length, i.state.pairs, i.state.games);
});

/** loss-bucket standings for a multi-elim qualifier */
const multiElim = computed(() => {
  const i = props.item;
  if (props.queued || i.config.format.kind !== 'multielim') return null;
  const f = i.config.format;
  return multiElimTable(
    i.config.entrants.length,
    f.pairs,
    f.losses,
    f.maxRounds,
    i.state.pairs,
    i.state.games,
  );
});

const standingByEntrant = computed(
  () => new Map(props.item.state.summary.standings.map((r) => [r.entrant, r])),
);

const tablePage = ref(0);
const tableSize = ref<number>(10);
const mainListCount = computed(() => {
  if (props.queued) return props.item.config.entrants.length;
  if (props.item.config.format.kind === 'placement') return placementRows.value.length;
  if (props.item.config.format.kind === 'multielim') return multiElim.value?.rows.length ?? 0;
  return props.item.state.summary.standings.length;
});
const tablePages = computed(() => pageCount(mainListCount.value, tableSize.value));
const tableOffset = computed(() =>
  pageOffset(mainListCount.value, tablePage.value, tableSize.value),
);
watch(tableSize, (next, prev) => {
  tablePage.value = remapPage(tablePage.value, prev, next);
});
watch(tablePages, (p) => {
  tablePage.value = clampPage(tablePage.value, p);
});
watch(
  () => props.queued,
  () => {
    tablePage.value = 0;
  },
);

const pagedEntrants = computed(() =>
  slicePage(props.item.config.entrants, tablePage.value, tableSize.value),
);
const pagedPlacement = computed(() =>
  slicePage(placementRows.value, tablePage.value, tableSize.value),
);
const pagedMultiElim = computed(() =>
  slicePage(multiElim.value?.rows ?? [], tablePage.value, tableSize.value),
);
const pagedStandings = computed(() =>
  slicePage(props.item.state.summary.standings, tablePage.value, tableSize.value),
);

const breaks = computed(() => tiebreaks(props.item.config.format));
const showByes = computed(
  () => props.item.config.format.kind === 'swiss' || props.item.config.format.kind === 'multielim',
);
/** the crosstable's rows and columns, in standings order, so its numbers are the standings' */
const crossOrder = computed(() => props.item.state.summary.standings.map((r) => r.entrant));
</script>

<template>
  <!-- ── queued field ───────────────────────────────────────────────── -->
  <Panel v-if="queued" title="Engines" :note="count(item.config.entrants.length)">
    <template #actions>
      <Pager
        v-model="tablePage"
        v-model:size="tableSize"
        :pages="tablePages"
        :sizes="TABLE_SIZES"
        :total="mainListCount"
        jump
      />
    </template>
    <ol class="num columns-2 gap-6 px-3 py-2 text-dense @3xl:columns-3">
      <li v-for="(_, n) in pagedEntrants" :key="tableOffset + n">
        <span class="text-faint">{{ tableOffset + n + 1 }}</span>
        {{ label(item, tableOffset + n) }}
      </li>
    </ol>
  </Panel>

  <template v-else>
    <!-- ── match statistics and charts ──────────────────────────────── -->
    <template v-if="item.state.summary.match">
      <MatchCards
        :llr="
          item.state.summary.match.llr !== null && item.state.summary.match.bounds
            ? {
                value: item.state.summary.match.llr,
                lower: item.state.summary.match.bounds.lower,
                upper: item.state.summary.match.bounds.upper,
              }
            : null
        "
        :nelo="item.state.summary.match.nelo"
        :elo="item.state.summary.match.elo"
        :los="item.state.summary.match.los"
      >
        <StatCard :label="per === 2 ? 'W D L · pairs' : 'W D L'">
          <template v-if="per === 2" #help>
            <HelpTip side="left"
              >The tested engine's wins, draws and losses; under them the pairs by their score from
              its side, 0, ½, 1, 1½ and 2 points (pentanomial).</HelpTip
            >
          </template>
          <span class="text-title">{{ item.state.summary.match.wdl.map(count).join(' ') }}</span>
          <template v-if="item.state.summary.match.model === 'pentanomial'" #sub>
            <PentaCounts :counts="item.state.summary.match.ptnml" />
          </template>
        </StatCard>
      </MatchCards>
      <Panel
        v-if="eloPoints.length >= 2"
        :title="per === 2 ? 'Over pairs' : 'Over games'"
        note="hover for values"
      >
        <div class="grid gap-4 px-3 py-2.5 @3xl:grid-cols-2">
          <MatchChart
            v-if="llrPoints.length >= 2 && item.state.summary.match.bounds"
            title="LLR"
            :unit="per === 2 ? 'pairs' : 'games'"
            :points="llrPoints"
            :bounds="item.state.summary.match.bounds"
            :digits="2"
          />
          <MatchChart
            title="Elo, with its 95% interval"
            :unit="per === 2 ? 'pairs' : 'games'"
            :points="eloPoints"
          />
        </div>
      </Panel>
    </template>

    <!-- ── placement results ────────────────────────────────────────── -->
    <Panel
      v-else-if="item.config.format.kind === 'placement'"
      title="Placement"
      :note="`${placementRows.filter((c) => c.phase === 'done').length}/${placementRows.length} placed · ${item.config.format.rungElos.length} rungs`"
    >
      <template #actions>
        <Pager
          v-model="tablePage"
          v-model:size="tableSize"
          :pages="tablePages"
          :sizes="TABLE_SIZES"
          :total="mainListCount"
          jump
        />
      </template>
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-dense">
          <thead>
            <tr class="text-left text-small text-dim">
              <th class="th">candidate</th>
              <th class="th">phase</th>
              <th class="th text-right">Elo</th>
              <th class="th text-right">games</th>
              <th class="th text-right">score</th>
              <th class="th">probes</th>
              <th class="th">settling</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="c in pagedPlacement"
              :key="c.entrant"
              class="border-b border-row last:border-0"
            >
              <td class="max-w-44 truncate px-2 py-1" :title="label(item, c.entrant)">
                {{ label(item, c.entrant) }}
              </td>
              <td class="px-2 py-1 whitespace-nowrap">
                <span
                  class="tag"
                  :class="
                    c.phase === 'done'
                      ? 'tone-good'
                      : c.phase === 'settling'
                        ? 'tone-accent'
                        : 'tone-dim'
                  "
                  >{{ sentence(c.phase) }}</span
                >
              </td>
              <td class="num px-2 py-1 text-right whitespace-nowrap">
                <template v-if="c.estimate !== null">
                  {{ c.bound === 'floor' ? '>' : c.bound === 'ceiling' ? '<' : ''
                  }}{{ count(Math.round(c.estimate)) }}
                </template>
                <template v-else>—</template>
              </td>
              <td class="num px-2 py-1 text-right whitespace-nowrap">{{ c.games }}</td>
              <td class="num px-2 py-1 text-right whitespace-nowrap">
                {{ c.games > 0 ? `${((100 * c.points) / c.games).toFixed(1)}%` : '—' }}
              </td>
              <td class="num px-2 py-1 text-small text-dim">
                <template v-if="c.probes.length > 0">
                  {{
                    c.probes
                      .map((pr) => `${count(pr.rungElo)} (${halves(pr.points)}/${pr.done * 2})`)
                      .join(' → ')
                  }}
                </template>
                <template v-else>—</template>
              </td>
              <td class="num px-2 py-1 text-small text-dim">
                <template v-if="c.settling.length > 0">
                  {{
                    c.settling
                      .map((s) => `${count(s.rungElo)} ${halves(s.points)}/${s.done * 2}`)
                      .join(' · ')
                  }}
                </template>
                <template v-else>—</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>

    <!-- ── multi-elim qualifier standings ───────────────────────────── -->
    <Panel
      v-else-if="item.config.format.kind === 'multielim' && multiElim"
      title="Multi-elim"
      :note="
        multiElim.done
          ? `${multiElim.activeCount} survived · ${multiElim.rows.length - multiElim.activeCount} out`
          : `Round ${multiElim.round + 1} · ${multiElim.activeCount} active · ${multiElim.rows.length - multiElim.activeCount} out`
      "
    >
      <template #actions>
        <Pager
          v-model="tablePage"
          v-model:size="tableSize"
          :pages="tablePages"
          :sizes="TABLE_SIZES"
          :total="mainListCount"
          jump
        />
      </template>
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-dense">
          <thead>
            <tr class="text-left text-small text-dim">
              <th class="th">#</th>
              <th class="th">engine</th>
              <th class="th">status</th>
              <th class="th text-right">match W–L</th>
              <th class="th text-right">games</th>
              <th class="th text-right">points</th>
              <th class="th text-right">score</th>
              <th class="th text-right">Elo vs field</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(r, n) in pagedMultiElim"
              :key="r.entrant"
              class="border-b border-row last:border-0"
            >
              <td class="num px-2 py-1 text-faint">{{ tableOffset + n + 1 }}</td>
              <td class="max-w-52 truncate px-2 py-1" :title="label(item, r.entrant)">
                {{ label(item, r.entrant) }}
              </td>
              <td class="px-2 py-1 whitespace-nowrap">
                <span
                  class="tag"
                  :class="
                    r.status === 'survived'
                      ? 'tone-good'
                      : r.status === 'active'
                        ? 'tone-accent'
                        : 'tone-dim'
                  "
                >
                  {{
                    r.status === 'eliminated'
                      ? `Out R${(r.eliminatedRound ?? 0) + 1}`
                      : sentence(r.status)
                  }}
                </span>
              </td>
              <td class="num px-2 py-1 text-right whitespace-nowrap">
                {{ halves(r.matchWins) }}–{{ halves(r.matchLosses) }}
                <span v-if="r.byes > 0" class="text-label text-faint">({{ r.byes }}b)</span>
              </td>
              <td class="num px-2 py-1 text-right">{{ r.games }}</td>
              <td class="num px-2 py-1 text-right">{{ halves(r.gamePoints) }}</td>
              <td class="num px-2 py-1 text-right">
                {{ r.games > 0 ? `${((100 * r.gamePoints) / r.games).toFixed(1)}%` : '—' }}
              </td>
              <td class="num px-2 py-1 text-right">
                {{
                  standingByEntrant.get(r.entrant)?.elo != null
                    ? signed(standingByEntrant.get(r.entrant)!.elo!, 0)
                    : '—'
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>

    <!-- ── standings ────────────────────────────────────────────────── -->
    <Panel v-else title="Standings" :note="`${count(item.state.summary.standings.length)} engines`">
      <template #actions>
        <Pager
          v-model="tablePage"
          v-model:size="tableSize"
          :pages="tablePages"
          :sizes="TABLE_SIZES"
          :total="mainListCount"
          jump
        />
      </template>
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-dense">
          <thead>
            <tr class="text-left text-small text-dim">
              <th class="th">#</th>
              <th class="th">engine</th>
              <th class="th text-right">games</th>
              <th class="th text-right">W</th>
              <th class="th text-right">D</th>
              <th class="th text-right">L</th>
              <th class="th text-right">points</th>
              <th class="th text-right">score</th>
              <th v-if="showByes" class="th text-right">byes</th>
              <th v-for="t in breaks" :key="t" class="th text-right">
                <span class="inline-flex items-center gap-1">
                  {{ TIEBREAK_NAMES[t] }}
                  <HelpTip side="left">{{ TIEBREAK_HELP[t] }}</HelpTip>
                </span>
              </th>
              <th class="th text-right">Elo vs field</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(r, n) in pagedStandings"
              :key="r.entrant"
              class="border-b border-row last:border-0"
            >
              <td class="num px-2 py-1 text-faint">{{ tableOffset + n + 1 }}</td>
              <td class="px-2 py-1 whitespace-nowrap">{{ label(item, r.entrant) }}</td>
              <td class="num px-2 py-1 text-right">{{ r.games }}</td>
              <td class="num px-2 py-1 text-right">{{ r.wins }}</td>
              <td class="num px-2 py-1 text-right">{{ r.draws }}</td>
              <td class="num px-2 py-1 text-right">{{ r.losses }}</td>
              <td class="num px-2 py-1 text-right">{{ halves(r.points) }}</td>
              <td class="num px-2 py-1 text-right">
                {{ score(r) === null ? '—' : `${(100 * (score(r) ?? 0)).toFixed(1)}%` }}
              </td>
              <td v-if="showByes" class="num px-2 py-1 text-right">{{ r.byes }}</td>
              <td v-for="t in breaks" :key="t" class="num px-2 py-1 text-right">
                {{ Number(r[t].toFixed(2)) }}
              </td>
              <td class="num px-2 py-1 text-right">
                {{ r.elo === null ? '—' : signed(r.elo, 0) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>

    <!-- ── bracket ──────────────────────────────────────────────────── -->
    <Panel v-if="bracketRounds.length > 0" title="Bracket" note="points over finished pairs">
      <div class="grid gap-3 px-3 py-2 text-dense @3xl:grid-flow-col">
        <div v-for="(round, r) in bracketRounds" :key="r">
          <div class="subhead mb-1">
            {{ sentence(roundName(r, bracketRounds.length)) }}
          </div>
          <div
            v-for="(t, k) in round"
            :key="k"
            class="num mb-1.5 rounded border border-line bg-panel2 px-2 py-1"
          >
            <div
              v-for="(side, s) in [t.a, t.b]"
              :key="s"
              class="flex gap-2"
              :class="t.winner !== null && side === t.winner ? 'text-text' : 'text-dim'"
            >
              <span class="flex-1 truncate">{{
                side === null ? (t.by === 'bye' ? 'bye' : '…') : label(item, side)
              }}</span>
              <span v-if="t.pairs.length > 0">{{ t.points[s] }}</span>
            </div>
            <div v-if="t.by === 'seed'" class="text-small text-faint">
              tied after {{ t.done }} pairs: the higher seed goes through
            </div>
          </div>
        </div>
      </div>
    </Panel>

    <!-- ── crosstable ───────────────────────────────────────────────── -->
    <Panel
      v-if="
        (item.config.format.kind === 'roundrobin' || item.config.format.kind === 'swiss') &&
        item.config.entrants.length <= 12
      "
      title="Crosstable"
      note="row vs column · standings order"
    >
      <div class="overflow-x-auto">
        <table class="border-collapse text-dense">
          <thead>
            <tr class="text-small text-dim">
              <th class="px-2 py-0.5 font-medium" />
              <th class="px-2 py-0.5" />
              <th v-for="(_, k) in crossOrder" :key="k" class="num px-2 py-0.5 font-medium">
                {{ k + 1 }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(i, n) in crossOrder" :key="i">
              <td class="num px-2 py-0.5 text-right text-faint">
                {{ n + 1 }}
              </td>
              <td class="px-2 py-0.5 whitespace-nowrap text-dim">
                {{ label(item, i) }}
              </td>
              <td
                v-for="j in crossOrder"
                :key="j"
                class="num px-2 py-0.5 text-center"
                :class="i === j ? 'text-faint' : ''"
              >
                {{
                  i === j
                    ? '·'
                    : (item.state.summary.games[i]?.[j] ?? 0)
                      ? `${item.state.summary.points[i]?.[j] ?? 0}/${item.state.summary.games[i]?.[j]}`
                      : ''
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  </template>
</template>
