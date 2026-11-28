import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  divisionTournamentConfig,
  leagueConfigOf,
  playoffTournamentConfig,
  seasonsOf,
  type DivisionPlan,
  type DivisionRecord,
  type LeagueConfig,
  type PlayoffPlan,
  type PlayoffRecord,
  type SeasonRecord,
} from '../match/league.ts';
import { makeId } from '../storage/id.ts';
import { folders, readText, removeFolder, writeText } from '../storage/opfs.ts';
import { planned } from '../views/tourneys/show.ts';
import { useTournaments, type Item } from './tournaments.ts';

/** OPFS root folder holding one folder per League (`config.json` + `seasons.json`). */
export const LEAGUES_FOLDER = ['leagues'];

/** One persisted League with its seasons (newest last). */
export interface LeagueItem {
  config: LeagueConfig;
  seasons: SeasonRecord[];
}

export interface SeasonProgress {
  divisionsTotal: number;
  divisionsDone: number;
  playoffsTotal: number;
  playoffsDone: number;
  gamesPlayed: number;
  gamesPlanned: number;
  running: boolean;
  draft: boolean;
  /** true when all divisions finished in playoff mode and playoffs have not been queued yet */
  playoffsReady: boolean;
  /** true when all divisions (and any queued playoffs) are done */
  finished: boolean;
}

const randomSeed = () => Math.floor(Math.random() * 0xffffffff);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Extracts ordered entrant ids (strongest first) from a tournament's current standings. */
export function standingsNamesOf(item: Item): string[] {
  return item.state.summary.standings
    .map((row) => item.config.entrants[row.entrant] ?? '')
    .filter(Boolean);
}

/** Summarizes a League season's progress from its linked tournaments. */
export function seasonProgress(
  config: LeagueConfig,
  season: SeasonRecord | undefined,
  byId: ReadonlyMap<string, Item>,
): SeasonProgress {
  if (!season || season.divisions.length === 0) {
    return {
      divisionsTotal: 0,
      divisionsDone: 0,
      playoffsTotal: 0,
      playoffsDone: 0,
      gamesPlayed: 0,
      gamesPlanned: 0,
      running: false,
      draft: true,
      playoffsReady: false,
      finished: false,
    };
  }
  const draft = season.divisions.every((d) => !d.tournamentId);
  let divisionsDone = 0;
  let playoffsDone = 0;
  let gamesPlayed = 0;
  let gamesPlanned = 0;
  let running = false;
  for (const d of season.divisions) {
    const t = d.tournamentId ? byId.get(d.tournamentId) : undefined;
    if (!t) continue;
    gamesPlayed += t.state.games.length;
    gamesPlanned += planned(t);
    if (t.ended === 'done') divisionsDone++;
    if (t.state.status === 'running' || t.state.status === 'stopping' || t.elsewhere) {
      running = true;
    }
  }
  for (const p of season.playoffs) {
    const t = p.tournamentId ? byId.get(p.tournamentId) : undefined;
    if (!t) continue;
    gamesPlayed += t.state.games.length;
    gamesPlanned += planned(t);
    if (t.ended === 'done') playoffsDone++;
    if (t.state.status === 'running' || t.state.status === 'stopping' || t.elsewhere) {
      running = true;
    }
  }
  const allDivsDone = !draft && divisionsDone === season.divisions.length;
  const playoffsReady =
    allDivsDone &&
    config.seam.kind === 'playoff' &&
    season.divisions.length >= 2 &&
    season.playoffs.length === 0;
  const allPlayoffsDone = playoffsDone === season.playoffs.length;
  const finished = allDivsDone && !playoffsReady && allPlayoffsDone;
  return {
    divisionsTotal: season.divisions.length,
    divisionsDone,
    playoffsTotal: season.playoffs.length,
    playoffsDone,
    gamesPlayed,
    gamesPlanned,
    running,
    draft,
    playoffsReady,
    finished,
  };
}

/**
 * Persistent Leagues in browser OPFS (`leagues/<id>/config.json` + `seasons.json`). Each division
 * and boundary playoff runs as an independent tournament in `useTournaments`.
 */
export const useLeagues = defineStore('leagues', () => {
  const tournaments = useTournaments();
  const items = ref<LeagueItem[]>([]);
  const error = ref('');
  let loadToken = 0;

  async function saveLeague(item: LeagueItem): Promise<void> {
    const dir = [...LEAGUES_FOLDER, item.config.id];
    await writeText(dir, 'config.json', JSON.stringify(item.config, null, 1));
    await writeText(dir, 'seasons.json', JSON.stringify(item.seasons, null, 1));
  }

  async function load(): Promise<void> {
    const mine = ++loadToken;
    try {
      const ids = await folders(LEAGUES_FOLDER);
      const out: LeagueItem[] = [];
      const bad: string[] = [];
      for (const id of ids) {
        const cfgText = await readText([...LEAGUES_FOLDER, id], 'config.json');
        const seaText = await readText([...LEAGUES_FOLDER, id], 'seasons.json');
        if (mine !== loadToken) return;
        try {
          if (cfgText === null) throw new Error('missing config.json');
          const config = leagueConfigOf(cfgText);
          const seasons = seaText === null ? [] : seasonsOf(seaText);
          out.push({ config, seasons });
        } catch {
          bad.push(id);
        }
      }
      if (mine !== loadToken) return;
      items.value = out.toSorted((a, b) => b.config.created.localeCompare(a.config.created));
      error.value = bad.length > 0 ? `Some leagues could not be read: ${bad.join(', ')}` : '';
    } catch (e) {
      if (mine !== loadToken) return;
      error.value = `Leagues could not be read: ${message(e)}`;
    }
  }

  async function enqueueDivisions(
    config: LeagueConfig,
    seasonNumber: number,
    plans: readonly DivisionPlan[],
  ): Promise<DivisionRecord[]> {
    const now = new Date().toISOString();
    const records: DivisionRecord[] = [];
    for (const plan of plans) {
      const tId = makeId(`${config.name}-s${seasonNumber}-d${plan.index + 1}`);
      const tConfig = divisionTournamentConfig(config, seasonNumber, plan, tId, now, randomSeed());
      await tournaments.enqueue(tConfig);
      records.push({
        index: plan.index,
        name: plan.name,
        tournamentId: tId,
        entrants: [...plan.entrants],
        tags: { ...plan.tags },
        book: plan.book,
        eloMin: plan.eloMin,
        eloMax: plan.eloMax,
      });
    }
    return records;
  }

  /** Creates a new League with Season 1 (queued immediately or saved as a draft). */
  async function create(
    config: LeagueConfig,
    seasonOnePlans: readonly DivisionPlan[],
    queueNow: boolean,
  ): Promise<LeagueItem> {
    const now = new Date().toISOString();
    const divisions: DivisionRecord[] = queueNow
      ? await enqueueDivisions(config, 1, seasonOnePlans)
      : seasonOnePlans.map((plan) => ({
          index: plan.index,
          name: plan.name,
          tournamentId: '',
          entrants: [...plan.entrants],
          tags: { ...plan.tags },
          book: plan.book,
          eloMin: plan.eloMin,
          eloMax: plan.eloMax,
        }));
    const seasons: SeasonRecord[] =
      divisions.length > 0
        ? [{ number: 1, created: now, divisions, playoffs: [], placements: [] }]
        : [];
    const item: LeagueItem = { config, seasons };
    await saveLeague(item);
    items.value = [item, ...items.value.filter((x) => x.config.id !== config.id)];
    return item;
  }

  /** Queues a draft season's divisions in the tournament queue. */
  async function queueDraftSeason(id: string, seasonNumber: number): Promise<void> {
    const item = items.value.find((x) => x.config.id === id);
    const season = item?.seasons.find((s) => s.number === seasonNumber);
    if (!item || !season) return;
    const plans: DivisionPlan[] = season.divisions.map((d) => ({
      ...d,
      warnings: [],
    }));
    season.divisions = await enqueueDivisions(item.config, seasonNumber, plans);
    await saveLeague(item);
  }

  /** Creates and queues Season N+1 from the reviewed division plans. */
  async function queueNextSeason(
    id: string,
    plans: readonly DivisionPlan[],
  ): Promise<SeasonRecord | null> {
    const item = items.value.find((x) => x.config.id === id);
    if (!item || plans.length === 0) return null;
    const nextNumber = (item.seasons.at(-1)?.number ?? 0) + 1;
    const divisions = await enqueueDivisions(item.config, nextNumber, plans);
    const season: SeasonRecord = {
      number: nextNumber,
      created: new Date().toISOString(),
      divisions,
      playoffs: [],
      placements: [],
    };
    item.seasons = [...item.seasons, season];
    await saveLeague(item);
    return season;
  }

  /** Queues boundary playoff gauntlets for a finished season after manual user confirmation. */
  async function queuePlayoffs(
    id: string,
    seasonNumber: number,
    plans: readonly PlayoffPlan[],
  ): Promise<PlayoffRecord[]> {
    const item = items.value.find((x) => x.config.id === id);
    const season = item?.seasons.find((s) => s.number === seasonNumber);
    if (!item || !season || plans.length === 0) return [];
    const now = new Date().toISOString();
    const records: PlayoffRecord[] = [];
    for (const plan of plans) {
      const tId = makeId(
        `${item.config.name}-s${seasonNumber}-po${plan.upperDivision + 1}-${plan.lowerDivision + 1}`,
      );
      const tConfig = playoffTournamentConfig(
        item.config,
        seasonNumber,
        plan,
        tId,
        now,
        randomSeed(),
      );
      await tournaments.enqueue(tConfig);
      records.push({
        upperDivision: plan.upperDivision,
        lowerDivision: plan.lowerDivision,
        tournamentId: tId,
        upperEntrants: [...plan.upperEntrants],
        lowerEntrants: [...plan.lowerEntrants],
        book: plan.book,
      });
    }
    season.playoffs = [...season.playoffs, ...records];
    await saveLeague(item);
    return records;
  }

  /** Persists updated League configuration. */
  async function updateConfig(id: string, next: LeagueConfig): Promise<void> {
    const item = items.value.find((x) => x.config.id === id);
    if (!item) return;
    item.config = next;
    await saveLeague(item);
  }

  /** Deletes the League metadata folder while leaving its tournaments and games intact. */
  async function remove(id: string): Promise<void> {
    await removeFolder(LEAGUES_FOLDER, id);
    items.value = items.value.filter((x) => x.config.id !== id);
  }

  return {
    items,
    error,
    load,
    create,
    queueDraftSeason,
    queueNextSeason,
    queuePlayoffs,
    updateConfig,
    remove,
  };
});
