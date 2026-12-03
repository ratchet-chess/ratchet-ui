<script setup lang="ts">
/**
 * Season tab of `LeaguePage`: draft/playoff action banners, division overview cards with truncated
 * standings previews, and queued or pending boundary playoff gauntlets.
 */
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import Panel from '../../components/Panel.vue';
import ProgressBar from '../../components/ProgressBar.vue';
import { plannedGames } from '../../match/format.ts';
import {
  divisionWarnings,
  type DivisionRecord,
  type DivisionWarning,
  type EntrantTag,
  type LeagueEntry,
  type PlayoffPlan,
  type PlayoffRecord,
  type SeasonRecord,
} from '../../match/league.ts';
import type { LeagueItem, SeasonProgress } from '../../stores/leagues.ts';
import type { Item } from '../../stores/tournaments.ts';
import { count, halves } from '../../ui/format.ts';
import DivisionWarnings from './DivisionWarnings.vue';
import { pct, progressShort, statusClass, statusText } from './show.ts';

const props = defineProps<{
  league: LeagueItem;
  season: SeasonRecord | undefined;
  progress: SeasonProgress;
  tournamentMap: ReadonlyMap<string, Item>;
  allEntriesMap: ReadonlyMap<string, LeagueEntry>;
  pendingPlayoffs: readonly PlayoffPlan[];
  pendingPlayoffGames: number;
  busy: string;
}>();

/** what a division or playoff with no book plays */
const noBook = computed(() =>
  props.league.config.rules === 'chess960' ? 'Chess960 starts' : 'Standard',
);

const emit = defineEmits<{
  queueDraft: [];
  confirmPlayoffs: [];
  goNextTab: [];
}>();

const router = useRouter();

type PreviewRow =
  | {
      kind: 'row';
      rank: number;
      name: string;
      points: string;
      tag?: EntrantTag;
      seam?: 'up' | 'down';
    }
  | {
      kind: 'ellipsis';
      hidden: number;
    };

interface DivisionCard {
  div: DivisionRecord;
  tournament: Item | undefined;
  statusLabel: string;
  statusTone: string;
  warnings: DivisionWarning[];
  progressText: string;
  progressPct: number;
  progressTone: 'good' | 'accent';
  rows: PreviewRow[];
}

interface QueuedPlayoffCard {
  po: PlayoffRecord;
  tournament: Item | undefined;
  statusLabel: string;
  statusTone: string;
  progressText: string;
}

interface PendingPlayoffCard {
  po: PlayoffPlan;
  games: number;
}

const TAG_LABELS: Record<EntrantTag, string> = {
  promoted: 'Promoted',
  relegated: 'Relegated',
  new: 'New',
};

const tagClass = (t: EntrantTag): string =>
  t === 'promoted' ? 'tone-good' : t === 'relegated' ? 'tone-bad' : 'tone-accent';

function truncatePreview(rows: Extract<PreviewRow, { kind: 'row' }>[]): PreviewRow[] {
  if (rows.length <= 4) return rows;
  return [...rows.slice(0, 2), { kind: 'ellipsis', hidden: rows.length - 4 }, ...rows.slice(-2)];
}

function previewRowsFor(
  div: DivisionRecord,
  tournament: Item | undefined,
  divCount: number,
): PreviewRow[] {
  const seamCount =
    props.league.config.seam.kind === 'playoff'
      ? props.league.config.seam.count
      : props.league.config.transition === 'promo-rel'
        ? props.league.config.movers
        : 0;
  const isTop = div.index === 0;
  const isBottom = div.index === divCount - 1;

  if (tournament && tournament.state.summary.standings.length > 0) {
    const standings = tournament.state.summary.standings;
    const total = standings.length;
    const rows = standings.map((r, idx): Extract<PreviewRow, { kind: 'row' }> => {
      const name = tournament.config.entrants[r.entrant] ?? '?';
      const seam =
        seamCount > 0 && !isTop && idx < seamCount
          ? 'up'
          : seamCount > 0 && !isBottom && idx >= total - seamCount
            ? 'down'
            : undefined;
      return {
        kind: 'row',
        rank: idx + 1,
        name,
        points: `${halves(r.points)}/${r.games}`,
        tag: div.tags[name],
        seam,
      };
    });
    return truncatePreview(rows);
  }

  const rows = div.entrants.map((name, idx): Extract<PreviewRow, { kind: 'row' }> => ({
    kind: 'row',
    rank: idx + 1,
    name,
    points: '—',
    tag: div.tags[name],
  }));
  return truncatePreview(rows);
}

const divisionCards = computed<DivisionCard[]>(() => {
  const s = props.season;
  if (!s) return [];
  const divCount = s.divisions.length;
  return s.divisions.map((div) => {
    const tournament = div.tournamentId ? props.tournamentMap.get(div.tournamentId) : undefined;
    const statusLabel = tournament
      ? statusText(tournament)
      : div.tournamentId
        ? 'Missing'
        : 'Draft';
    return {
      div,
      tournament,
      statusLabel,
      statusTone: tournament ? statusClass(statusLabel) : 'tone-dim',
      warnings: divisionWarnings(div.entrants, props.allEntriesMap),
      progressText: tournament ? progressShort(tournament) : '',
      progressPct: tournament ? pct(tournament) : 0,
      progressTone: tournament?.ended === 'done' ? 'good' : 'accent',
      rows: previewRowsFor(div, tournament, divCount),
    };
  });
});

const queuedPlayoffs = computed<QueuedPlayoffCard[]>(() => {
  const s = props.season;
  if (!s) return [];
  return s.playoffs.map((po) => {
    const tournament = props.tournamentMap.get(po.tournamentId);
    const statusLabel = tournament ? statusText(tournament) : '';
    return {
      po,
      tournament,
      statusLabel,
      statusTone: tournament ? statusClass(statusLabel) : 'tone-dim',
      progressText: tournament ? progressShort(tournament) : '',
    };
  });
});

const pendingPlayoffCards = computed<PendingPlayoffCard[]>(() =>
  props.pendingPlayoffs.map((po) => ({
    po,
    games: plannedGames(
      {
        kind: 'gauntlet',
        seeds: po.upperEntrants.length,
        cycles: props.league.config.seam.pairs,
      },
      po.upperEntrants.length + po.lowerEntrants.length,
      true,
    ),
  })),
);

function openTournament(tournamentId: string): void {
  if (!tournamentId) return;
  void router.push(`/tournaments/${tournamentId}`);
}
</script>

<template>
  <div
    v-if="progress.draft && season"
    class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-accent-line bg-selected px-3 py-2.5 text-dense"
  >
    <span class="min-w-0 flex-1">
      <b>Season {{ season.number }} is a draft.</b> Review divisions below and queue them when
      ready.
    </span>
    <button type="button" class="btn-primary" :disabled="Boolean(busy)" @click="emit('queueDraft')">
      {{ busy || `Queue Season ${season.number}` }}
    </button>
  </div>

  <div
    v-else-if="progress.playoffsReady && season"
    class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-accent-line bg-selected px-3 py-2.5 text-dense"
  >
    <span class="min-w-0 flex-1">
      <b>All {{ count(progress.divisionsTotal) }} divisions finished.</b> Review standings and
      warnings below before queuing {{ count(pendingPlayoffs.length) }} boundary playoff
      {{ pendingPlayoffs.length === 1 ? 'gauntlet' : 'gauntlets' }} ({{
        count(pendingPlayoffGames)
      }}
      games).
    </span>
    <button
      type="button"
      class="btn-primary"
      :disabled="Boolean(busy)"
      @click="emit('confirmPlayoffs')"
    >
      {{ busy || `Queue playoffs (${count(pendingPlayoffs.length)})` }}
    </button>
    <button type="button" class="btn" @click="emit('goNextTab')">Skip to next season ›</button>
  </div>

  <Panel
    v-if="season"
    title="Divisions"
    :note="`${count(season.divisions.length)} divisions · ${league.config.control} · ${count(progress.gamesPlayed)}/${count(progress.gamesPlanned)} games`"
  >
    <div class="grid gap-2.5 p-2.5 @4xl:grid-cols-2">
      <div
        v-for="card in divisionCards"
        :key="card.div.index"
        class="flex flex-col gap-1.5 rounded-md border border-line bg-panel2 px-3 py-2.5"
        :class="
          card.div.tournamentId
            ? 'cursor-pointer hover:border-line-strong focus-visible:outline-2 focus-visible:outline-accent'
            : ''
        "
        :role="card.div.tournamentId ? 'button' : undefined"
        :tabindex="card.div.tournamentId ? 0 : undefined"
        @click="openTournament(card.div.tournamentId)"
        @keydown.enter="openTournament(card.div.tournamentId)"
        @keydown.space.prevent="openTournament(card.div.tournamentId)"
      >
        <div class="flex flex-wrap items-baseline gap-1.5">
          <strong class="text-dense">{{ card.div.name }}</strong>
          <span class="tag" :class="card.statusTone">{{ card.statusLabel }}</span>
          <DivisionWarnings :warnings="card.warnings" :division-name="card.div.name" />
          <span class="flex-1" />
          <span
            v-if="card.div.eloMin !== null && card.div.eloMax !== null"
            class="num text-small text-dim"
          >
            {{ count(card.div.eloMin) }}–{{ count(card.div.eloMax) }} Elo
          </span>
        </div>

        <div class="num flex flex-wrap items-center gap-2 text-small text-dim">
          <span class="tag tone-dim">{{ card.div.book || noBook }}</span>
          <span>{{ count(card.div.entrants.length) }} engines</span>
          <span class="flex-1" />
          <span v-if="card.tournament">{{ card.progressText }} games</span>
        </div>

        <ProgressBar
          v-if="card.tournament"
          :parts="[{ share: card.progressPct, tone: card.progressTone }]"
        />

        <table class="num mt-0.5 w-full border-collapse text-small">
          <tbody>
            <template v-for="(r, ri) in card.rows" :key="r.kind === 'row' ? r.name : `gap-${ri}`">
              <tr v-if="r.kind === 'ellipsis'" class="border-b border-row">
                <td class="w-5 py-0.5 text-faint">…</td>
                <td colspan="2" class="py-0.5 text-faint">
                  {{ count(r.hidden) }} more {{ r.hidden === 1 ? 'engine' : 'engines' }}
                </td>
              </tr>
              <tr v-else class="border-b border-row last:border-0">
                <td class="w-5 py-0.5 text-faint">{{ r.rank }}</td>
                <td class="w-full max-w-0 py-0.5 pr-2">
                  <span class="flex min-w-0 items-center gap-1">
                    <span class="truncate" :title="r.name">{{ r.name }}</span>
                    <span v-if="r.tag" class="tag shrink-0" :class="tagClass(r.tag)">{{
                      TAG_LABELS[r.tag]
                    }}</span>
                    <span v-if="r.seam === 'up'" class="tag tone-good shrink-0">{{
                      league.config.seam.kind === 'playoff' ? 'Playoff ↑' : 'Up ↑'
                    }}</span>
                    <span v-else-if="r.seam === 'down'" class="tag tone-warn shrink-0">{{
                      league.config.seam.kind === 'playoff' ? 'Playoff ↓' : 'Down ↓'
                    }}</span>
                  </span>
                </td>
                <td class="py-0.5 text-right whitespace-nowrap text-dim">{{ r.points }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>
  </Panel>

  <!-- ── Boundary playoffs (queued or pending preview) ─────────────────────── -->
  <Panel
    v-if="
      season &&
      (season.playoffs.length > 0 ||
        (league.config.seam.kind === 'playoff' && pendingPlayoffs.length > 0))
    "
    title="Boundary playoffs"
    :note="
      season.playoffs.length > 0
        ? `${count(progress.playoffsDone)}/${count(season.playoffs.length)} done`
        : 'not queued yet · uses milder adjacent book'
    "
  >
    <template v-if="queuedPlayoffs.length > 0">
      <div
        v-for="item in queuedPlayoffs"
        :key="item.po.tournamentId"
        class="row px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent"
        role="button"
        tabindex="0"
        @click="openTournament(item.po.tournamentId)"
        @keydown.enter="openTournament(item.po.tournamentId)"
        @keydown.space.prevent="openTournament(item.po.tournamentId)"
      >
        <div class="flex flex-wrap items-baseline gap-2 text-dense">
          <strong>Seam D{{ item.po.upperDivision + 1 }}–D{{ item.po.lowerDivision + 1 }}:</strong>
          <span class="min-w-0 flex-1 truncate">
            {{ item.po.upperEntrants.join(', ') }} vs {{ item.po.lowerEntrants.join(', ') }}
          </span>
          <span class="tag tone-dim">{{ item.po.book || noBook }}</span>
          <span v-if="item.tournament" class="tag" :class="item.statusTone">
            {{ item.statusLabel }}
          </span>
          <span v-if="item.tournament" class="num text-small text-dim">
            {{ item.progressText }}
          </span>
        </div>
      </div>
    </template>
    <template v-else>
      <div
        v-for="item in pendingPlayoffCards"
        :key="item.po.upperDivision"
        class="border-b border-row px-3 py-2 text-dense last:border-0"
      >
        <div class="flex flex-wrap items-baseline gap-2">
          <strong>Seam D{{ item.po.upperDivision + 1 }}–D{{ item.po.lowerDivision + 1 }}:</strong>
          <span class="min-w-0 flex-1 truncate text-dim">
            {{ item.po.upperEntrants.join(', ') }} vs {{ item.po.lowerEntrants.join(', ') }}
          </span>
          <span class="tag tone-dim">{{ item.po.book || noBook }}</span>
          <span class="num text-small text-dim">{{ count(item.games) }} games</span>
        </div>
      </div>
    </template>
  </Panel>
</template>
