<script setup lang="ts">
/**
 * A run's standings, as its producer posted them: for a gauntlet, its rated player's result and its score against
 * each anchor; for any other run, one table of every player.
 */
import { computed } from 'vue';
import HelpTip from '../../components/HelpTip.vue';
import Panel from '../../components/Panel.vue';
import StatCard from '../../components/StatCard.vue';
import type { Standing } from '../../manager/api.ts';
import { againstAnchors, gauntletRow, scoreText } from '../../manager/show.ts';
import { count, halves, signed } from '../../ui/format.ts';

const props = defineProps<{ standings: Standing[]; points?: number[][] }>();

const rated = computed(() => gauntletRow(props.standings, props.points));
const player = computed(() => (rated.value === null ? null : props.standings[rated.value]));
const anchors = computed(() =>
  rated.value === null || props.points === undefined
    ? []
    : againstAnchors(props.standings, props.points, rated.value),
);
const games = computed(() => props.standings.reduce((n, r) => n + r.games, 0) / 2);
const eloText = (e: number | null) => (e === null ? '—' : signed(e, 0));
/** the bar's fill: the score's share of its track */
const share = (points: number, played: number) => (played > 0 ? (100 * points) / played : 0);
</script>

<template>
  <template v-if="player">
    <div class="mb-3 grid grid-cols-3 gap-2">
      <StatCard label="Games">
        {{ count(player.games) }}
        <template #sub>W {{ player.wins }} · D {{ player.draws }} · L {{ player.losses }}</template>
      </StatCard>
      <StatCard label="Score">
        {{ scoreText(player.points, player.games) }}
        <template #sub>{{ halves(player.points) }} points</template>
      </StatCard>
      <StatCard label="Elo vs field">
        <template #help>
          <HelpTip side="left"
            >The Elo difference to its opponents that the score implies, from finished games. The
            run's rating is its fit's, given when it ends.</HelpTip
          >
        </template>
        {{ eloText(player.elo) }}
      </StatCard>
    </div>
    <Panel :title="`${player.name} against each anchor`">
      <div class="overflow-x-auto">
        <table class="w-full text-left text-dense">
          <thead class="text-small text-dim">
            <tr>
              <th class="th pl-3">anchor</th>
              <th class="th text-right">games</th>
              <th class="th text-right">points</th>
              <th class="th text-right">score</th>
              <th class="th" />
              <th class="th pr-3 text-right">Elo diff</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in anchors" :key="a.name" class="border-b border-row last:border-b-0">
              <td class="max-w-60 truncate px-2 py-1 pl-3" :title="a.name">{{ a.name }}</td>
              <td class="num px-2 py-1 text-right">{{ count(a.games) }}</td>
              <td class="num px-2 py-1 text-right">{{ halves(a.points) }}</td>
              <td class="num px-2 py-1 text-right text-dim">{{ scoreText(a.points, a.games) }}</td>
              <td class="w-20 px-2 py-1">
                <span class="relative block h-1.5 w-16 rounded-full bg-track">
                  <span
                    class="absolute inset-y-0 left-0 rounded-full bg-accent"
                    :style="{ width: `${share(a.points, a.games)}%` }"
                  />
                  <span class="absolute -inset-y-0.5 left-1/2 w-px bg-line-strong" />
                </span>
              </td>
              <td class="num px-2 py-1 pr-3 text-right">{{ eloText(a.elo) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  </template>
  <Panel v-else title="Standings" :note="`${count(games)} games`">
    <div class="overflow-x-auto">
      <table class="w-full text-left text-dense">
        <thead class="text-small text-dim">
          <tr>
            <th class="th pl-3">#</th>
            <th class="th">player</th>
            <th class="th text-right">games</th>
            <th class="th text-right">W</th>
            <th class="th text-right">D</th>
            <th class="th text-right">L</th>
            <th class="th text-right">points</th>
            <th class="th text-right">score</th>
            <th class="th pr-3 text-right">Elo vs field</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, n) in standings" :key="r.name" class="border-b border-row last:border-b-0">
            <td class="num px-2 py-1 pl-3 text-faint">{{ n + 1 }}</td>
            <td class="px-2 py-1 whitespace-nowrap">
              <span class="inline-block max-w-60 truncate align-bottom" :title="r.name">{{
                r.name
              }}</span>
              <span v-if="r.anchor" class="tag ml-1.5 tone-dim">Anchor</span>
            </td>
            <td class="num px-2 py-1 text-right">{{ count(r.games) }}</td>
            <td class="num px-2 py-1 text-right">{{ r.wins }}</td>
            <td class="num px-2 py-1 text-right">{{ r.draws }}</td>
            <td class="num px-2 py-1 text-right">{{ r.losses }}</td>
            <td class="num px-2 py-1 text-right">{{ halves(r.points) }}</td>
            <td class="num px-2 py-1 text-right text-dim">{{ scoreText(r.points, r.games) }}</td>
            <td class="num px-2 py-1 pr-3 text-right">{{ eloText(r.elo) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </Panel>
</template>
