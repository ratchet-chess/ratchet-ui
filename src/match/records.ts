import type { Rules } from '../chess/game.ts';
import { isRec, reqNum, reqRec, reqStr, type Rec } from '../storage/json.ts';
import type { Adjudication } from './adjudicate.ts';
import type { Format, LeagueRef, Sprt, TournamentConfig } from './format.ts';
import type {
  BookRule,
  DivisionRecord,
  EntrantTag,
  LeagueConfig,
  PlayoffRecord,
  SeasonRecord,
} from './league.ts';
import type { GameRecord, PairRecord, Result } from './summary.ts';

/**
 * Reads saved OPFS JSON/JSONL records back: tournament configs, pair/game logs, and league configs
 * and season histories. Each reader validates every field and throws on an unknown shape.
 */

// ── shared helpers ──────────────────────────────────────────────────────────

function adjudicationOf(x: unknown): Adjudication | null {
  if (x === null || x === undefined) return null;
  const r = reqRec(x, 'adjudication');
  const d = r.draw === null ? null : reqRec(r.draw, 'draw');
  const s = r.resign === null ? null : reqRec(r.resign, 'resign');
  return {
    draw: d && {
      moveNumber: reqNum(d, 'moveNumber'),
      moveCount: reqNum(d, 'moveCount'),
      score: reqNum(d, 'score'),
    },
    resign: s && { moveCount: reqNum(s, 'moveCount'), score: reqNum(s, 'score') },
  };
}

// ── tournament records ──────────────────────────────────────────────────────

function sprtOf(x: unknown): Sprt | null {
  if (x === null) return null;
  const r = reqRec(x, 'sprt');
  return {
    elo0: reqNum(r, 'elo0'),
    elo1: reqNum(r, 'elo1'),
    alpha: reqNum(r, 'alpha'),
    beta: reqNum(r, 'beta'),
  };
}

function formatOf(x: unknown): Format {
  const r = reqRec(x, 'format');
  const kind = reqStr(r, 'kind');
  if (kind === 'match') return { kind, pairs: reqNum(r, 'pairs'), sprt: sprtOf(r.sprt) };
  if (kind === 'roundrobin') return { kind, cycles: reqNum(r, 'cycles') };
  if (kind === 'gauntlet') return { kind, seeds: reqNum(r, 'seeds'), cycles: reqNum(r, 'cycles') };
  if (kind === 'swiss') return { kind, rounds: reqNum(r, 'rounds') };
  if (kind === 'knockout') return { kind, pairs: reqNum(r, 'pairs') };
  if (kind === 'placement') {
    const rawRungs = r.rungElos;
    if (
      !Array.isArray(rawRungs) ||
      !rawRungs.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
    )
      throw new Error('rungElos is not a list of numbers');
    const rawHints = r.hints;
    if (
      !Array.isArray(rawHints) ||
      !rawHints.every(
        (v): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v)),
      )
    )
      throw new Error('hints is not a list of numbers or nulls');
    const rawFamilies = r.families;
    if (
      rawFamilies !== undefined &&
      (!Array.isArray(rawFamilies) || !rawFamilies.every((v): v is string => typeof v === 'string'))
    )
      throw new Error('families is not a list of strings');
    return {
      kind,
      candidates: reqNum(r, 'candidates'),
      rungElos: rawRungs,
      hints: rawHints,
      probePairs: reqNum(r, 'probePairs'),
      settlePairs: reqNum(r, 'settlePairs'),
      settleOpponents: reqNum(r, 'settleOpponents'),
      ...(rawFamilies ? { families: rawFamilies } : {}),
    };
  }
  if (kind === 'multielim') {
    return {
      kind,
      pairs: reqNum(r, 'pairs'),
      losses: reqNum(r, 'losses'),
      maxRounds: reqNum(r, 'maxRounds'),
    };
  }
  throw new Error(`the format ${kind} is not known`);
}

function leagueRefOf(x: unknown): LeagueRef | undefined {
  if (x === undefined || x === null) return undefined;
  const r = reqRec(x, 'league');
  const role = reqStr(r, 'role');
  if (role !== 'division' && role !== 'playoff' && role !== 'placement') {
    throw new Error(`league role ${role} is not known`);
  }
  const division = r.division === undefined ? undefined : reqNum(r, 'division');
  return {
    id: reqStr(r, 'id'),
    season: reqNum(r, 'season'),
    role,
    ...(division !== undefined ? { division } : {}),
  };
}

/** a saved config's rules; one saved before Chess960 was offered played standard chess */
function rulesOf(x: unknown): Rules {
  if (x === undefined || x === 'standard') return 'standard';
  if (x === 'chess960') return 'chess960';
  throw new Error(`rules ${JSON.stringify(x)} are not known`);
}

export function configOf(text: string): TournamentConfig {
  const r = reqRec(JSON.parse(text), 'config');
  const entrants = r.entrants;
  if (!Array.isArray(entrants) || !entrants.every((e) => typeof e === 'string')) {
    throw new Error('entrants is not a list of engine ids');
  }
  const league = leagueRefOf(r.league);
  return {
    id: reqStr(r, 'id'),
    name: reqStr(r, 'name'),
    created: reqStr(r, 'created'),
    format: formatOf(r.format),
    entrants,
    control: reqStr(r, 'control'),
    book: reqStr(r, 'book'),
    rules: rulesOf(r.rules),
    adjudication: adjudicationOf(r.adjudication),
    concurrency: reqNum(r, 'concurrency'),
    seed: reqNum(r, 'seed'),
    // a config saved before one game per opening was offered played pairs
    paired: r.paired === undefined ? true : r.paired === true,
    ...(league ? { league } : {}),
  };
}

const RESULTS: ReadonlySet<string> = new Set(['1-0', '0-1', '1/2-1/2']);
const isResult = (x: string): x is Result => RESULTS.has(x);

/** the records of a JSON-lines file; a line cut short by a closed tab is skipped */
function lines<T>(text: string | null, read: (r: Rec) => T): T[] {
  const out: T[] = [];
  for (const line of (text ?? '').split('\n')) {
    if (line.trim() === '') continue;
    try {
      out.push(read(reqRec(JSON.parse(line), 'line')));
    } catch {
      // a partial last line is what a tab closed mid-write leaves
    }
  }
  return out;
}

export function pairsOf(text: string | null): PairRecord[] {
  return lines(text, (r) => ({
    pair: reqNum(r, 'pair'),
    a: reqNum(r, 'a'),
    b: reqNum(r, 'b'),
    round: reqNum(r, 'round'),
    opening: reqStr(r, 'opening'),
  }));
}

function optPos(r: Rec, k: string): number | undefined {
  const v = r[k];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
}

/** a positive number kept to one decimal, as a mean is stored */
function optMean(r: Rec, k: string): number | undefined {
  const v = r[k];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : undefined;
}

/** the search means a game record may hold, each kept only when present */
const SEARCH_KEYS = ['wdepth', 'bdepth', 'wseldepth', 'bseldepth'] as const;
const MOVE_KEYS = ['wmovems', 'bmovems'] as const;

export function gamesOf(text: string | null): GameRecord[] {
  return lines(text, (r) => {
    const result = reqStr(r, 'result');
    if (!isResult(result)) throw new Error(`result ${result}`);
    const game = reqNum(r, 'game');
    const wnps = optPos(r, 'wnps');
    const bnps = optPos(r, 'bnps');
    const ms = optPos(r, 'ms');
    const search: Partial<GameRecord> = {};
    for (const k of SEARCH_KEYS) {
      const v = optMean(r, k);
      if (v !== undefined) search[k] = v;
    }
    for (const k of MOVE_KEYS) {
      const v = optPos(r, k);
      if (v !== undefined) search[k] = v;
    }
    return {
      pair: reqNum(r, 'pair'),
      game: game === 0 ? 0 : 1,
      white: reqNum(r, 'white'),
      black: reqNum(r, 'black'),
      result,
      reason: reqStr(r, 'reason'),
      plies: reqNum(r, 'plies'),
      ...(wnps !== undefined ? { wnps } : {}),
      ...(bnps !== undefined ? { bnps } : {}),
      ...(ms !== undefined ? { ms } : {}),
      ...search,
    };
  });
}

// ── league records ──────────────────────────────────────────────────────────

const isTag = (x: unknown): x is EntrantTag => x === 'promoted' || x === 'relegated' || x === 'new';

/** Reads `leagues/<id>/config.json`, validating every required field. */
export function leagueConfigOf(text: string): LeagueConfig {
  const r = reqRec(JSON.parse(text), 'league config');
  const seamRec = reqRec(r.seam, 'seam');
  const seamKind = reqStr(seamRec, 'kind');
  if (seamKind !== 'playoff' && seamKind !== 'overlap' && seamKind !== 'none') {
    throw new Error(`seam kind ${seamKind} is not known`);
  }
  const transition = reqStr(r, 'transition');
  if (transition !== 'promo-rel' && transition !== 'reslice') {
    throw new Error(`transition ${transition} is not known`);
  }
  const rawRules = r.bookRules;
  if (!Array.isArray(rawRules)) throw new Error('bookRules is not a list');
  const bookRules: BookRule[] = rawRules.map((item) => {
    const b = reqRec(item, 'bookRule');
    const minElo = b.minElo === null ? null : reqNum(b, 'minElo');
    return { minElo, book: reqStr(b, 'book') };
  });
  return {
    id: reqStr(r, 'id'),
    name: reqStr(r, 'name'),
    created: reqStr(r, 'created'),
    targetSize: reqNum(r, 'targetSize'),
    cycles: reqNum(r, 'cycles'),
    seam: {
      kind: seamKind,
      count: reqNum(seamRec, 'count'),
      pairs: reqNum(seamRec, 'pairs'),
    },
    transition,
    movers: reqNum(r, 'movers'),
    latestPerFamily: r.latestPerFamily === true,
    control: reqStr(r, 'control'),
    bookRules,
    rules: rulesOf(r.rules),
    adjudication: adjudicationOf(r.adjudication),
    concurrency: reqNum(r, 'concurrency'),
    paired: r.paired !== false,
  };
}

/** Reads `leagues/<id>/seasons.json`, validating every season, division, and playoff entry. */
export function seasonsOf(text: string): SeasonRecord[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('seasons is not a list');
  return parsed.map((raw) => {
    const s = reqRec(raw, 'season');
    const rawDivs = s.divisions;
    if (!Array.isArray(rawDivs)) throw new Error('divisions is not a list');
    const divisions: DivisionRecord[] = rawDivs.map((dRaw) => {
      const d = reqRec(dRaw, 'division');
      const entrants = d.entrants;
      if (!Array.isArray(entrants) || !entrants.every((e): e is string => typeof e === 'string')) {
        throw new Error('division entrants is not a list of strings');
      }
      const tags: Record<string, EntrantTag> = {};
      if (isRec(d.tags)) {
        for (const [k, v] of Object.entries(d.tags)) {
          if (isTag(v)) tags[k] = v;
        }
      }
      return {
        index: reqNum(d, 'index'),
        name: reqStr(d, 'name'),
        tournamentId: reqStr(d, 'tournamentId'),
        entrants,
        tags,
        book: reqStr(d, 'book'),
        eloMin: d.eloMin === null || d.eloMin === undefined ? null : reqNum(d, 'eloMin'),
        eloMax: d.eloMax === null || d.eloMax === undefined ? null : reqNum(d, 'eloMax'),
      };
    });

    const rawPlayoffs = s.playoffs ?? [];
    if (!Array.isArray(rawPlayoffs)) throw new Error('playoffs is not a list');
    const playoffs: PlayoffRecord[] = rawPlayoffs.map((pRaw) => {
      const p = reqRec(pRaw, 'playoff');
      const upperEntrants = p.upperEntrants;
      const lowerEntrants = p.lowerEntrants;
      if (
        !Array.isArray(upperEntrants) ||
        !upperEntrants.every((e): e is string => typeof e === 'string') ||
        !Array.isArray(lowerEntrants) ||
        !lowerEntrants.every((e): e is string => typeof e === 'string')
      ) {
        throw new Error('playoff entrants must be lists of strings');
      }
      return {
        upperDivision: reqNum(p, 'upperDivision'),
        lowerDivision: reqNum(p, 'lowerDivision'),
        tournamentId: reqStr(p, 'tournamentId'),
        upperEntrants,
        lowerEntrants,
        book: reqStr(p, 'book'),
      };
    });

    const rawPlacements = s.placements ?? [];
    if (
      !Array.isArray(rawPlacements) ||
      !rawPlacements.every((x): x is string => typeof x === 'string')
    ) {
      throw new Error('placements is not a list of strings');
    }

    return {
      number: reqNum(s, 'number'),
      created: reqStr(s, 'created'),
      divisions,
      playoffs,
      placements: rawPlacements,
    };
  });
}
