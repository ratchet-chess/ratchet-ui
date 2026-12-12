/** How Tourneys writes a tournament for a reader: shared by the list, the setup and a tournament's page. */
import type { Lacks960 } from '../../engine/cache.ts';
import {
  knockoutGamesLeft,
  multiElimGamesLeft,
  multiElimTable,
  placementGamesLeft,
  placementStatus,
} from '../../match/director.ts';
import { gamesPerPair, plannedGames, type Format } from '../../match/format.ts';
import type { Item } from '../../stores/tournaments.ts';
import { count } from '../../ui/format.ts';

/** each entrants array's labels; a config's entrants never change */
const labelCache = new WeakMap<readonly string[], string[]>();

function labelsOf(entrants: readonly string[]): string[] {
  let cached = labelCache.get(entrants);
  if (cached) return cached;
  const totals = new Map<string, number>();
  for (const id of entrants) totals.set(id, (totals.get(id) ?? 0) + 1);
  const seen = new Map<string, number>();
  cached = entrants.map((id) => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return (totals.get(id) ?? 0) > 1 ? `${id} #${n}` : id;
  });
  labelCache.set(entrants, cached);
  return cached;
}

/** an entrant's name; an engine entered twice gets #1, #2 in field order */
export const label = (i: Item, n: number): string => labelsOf(i.config.entrants)[n] ?? '?';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** the format in full, as a tournament's page heads it */
export function formatText(f: Format, paired = true): string {
  if (f.kind === 'match') {
    const games = f.pairs * gamesPerPair(f, paired);
    return f.sprt
      ? `SPRT nElo [${f.sprt.elo0}, ${f.sprt.elo1}], up to ${count(games)} games`
      : `match of ${count(games)} games`;
  }
  if (f.kind === 'roundrobin') return `round robin, ${plural(f.cycles, 'cycle')}`;
  if (f.kind === 'swiss') return `Swiss, ${plural(f.rounds, 'round')}`;
  if (f.kind === 'knockout') return `knockout, ${plural(f.pairs, 'pair')} a match, more while tied`;
  if (f.kind === 'placement')
    return `placement, ${plural(f.candidates, 'candidate')} vs ${plural(f.rungElos.length, 'rung')}`;
  if (f.kind === 'multielim') {
    const losses = f.losses === 1 ? '1 loss' : `${f.losses} losses`;
    return `multi-elim, ${losses}, ${plural(f.pairs, 'pair')} a round, up to ${plural(f.maxRounds, 'round')}`;
  }
  return `gauntlet, ${plural(f.seeds, 'seed')}, ${plural(f.cycles, 'cycle')}`;
}

/** the format in a few words, for a line of the list */
export function formatShort(f: Format): string {
  if (f.kind === 'match') return f.sprt ? `SPRT [${f.sprt.elo0}, ${f.sprt.elo1}]` : 'match';
  if (f.kind === 'roundrobin') return f.cycles > 1 ? `round robin ×${f.cycles}` : 'round robin';
  if (f.kind === 'swiss') return `Swiss, ${plural(f.rounds, 'round')}`;
  if (f.kind === 'knockout') return 'knockout';
  if (f.kind === 'placement')
    return f.candidates > 1 ? `placement, ${f.candidates} engines` : 'placement';
  if (f.kind === 'multielim') return `multi-elim, ${f.losses}L`;
  return f.seeds > 1 ? `gauntlet, ${f.seeds} seeds` : 'gauntlet';
}

/** a knockout round's name, from the last: final, semifinals, then by number */
export const roundName = (r: number, total: number): string =>
  r === total - 1 ? 'final' : r === total - 2 ? 'semifinals' : `round ${r + 1}`;

/**
 * the games a tournament plays: all of them, the most for an SPRT, placement, or multi-elim; for a
 * knockout, the games played and the fewest still to come, which grows as tied matches play on
 */
export function planned(i: Item): number {
  const f = i.config.format;
  const { pairs, games } = i.state;
  if (f.kind === 'knockout')
    return games.length + knockoutGamesLeft(i.config.entrants.length, f.pairs, pairs, games);
  if (f.kind === 'placement')
    return games.length + placementGamesLeft(f, i.config.entrants.length, pairs, games);
  if (f.kind === 'multielim')
    return (
      games.length +
      multiElimGamesLeft(i.config.entrants.length, f.pairs, f.losses, f.maxRounds, pairs, games)
    );
  return plannedGames(f, i.config.entrants.length, i.config.paired);
}

/**
 * games played over games planned; a knockout plays at least its planned games, and a finished
 * tournament shows the games it played, as an SPRT, placement, or multi-elim may end sooner
 */
export function progress(i: Item): string {
  const n = count(i.state.games.length);
  if (i.ended === 'done') return n;
  return i.config.format.kind === 'knockout'
    ? `${n} of ${count(planned(i))} or more`
    : `${n}/${count(planned(i))}`;
}

/** `progress` in the list's few characters */
export function progressShort(i: Item): string {
  const n = count(i.state.games.length);
  if (i.ended === 'done') return n;
  return i.config.format.kind === 'knockout'
    ? `${n}/${count(planned(i))}+`
    : `${n}/${count(planned(i))}`;
}

/** whether a format's planned game count is an upper bound, a lower bound, or exact */
export function formatBound(f: Format): 'max' | 'min' | 'exact' {
  if ((f.kind === 'match' && f.sprt) || f.kind === 'placement' || f.kind === 'multielim') {
    return 'max';
  }
  return f.kind === 'knockout' ? 'min' : 'exact';
}

/** human label for a format's game-count bound, or empty when exact */
export function gamesBoundText(f: Format): string {
  const b = formatBound(f);
  return b === 'max' ? 'at most' : b === 'min' ? 'at least' : '';
}

/** the games a tournament plays, marked when it may play fewer or more */
export function plannedText(i: Item): string {
  const b = formatBound(i.config.format);
  const bound = b === 'max' ? '≤ ' : b === 'min' ? '≥ ' : '';
  return `${bound}${count(planned(i))}`;
}

export const pct = (i: Item): number =>
  i.ended === 'done' ? 100 : Math.min(100, (100 * i.state.games.length) / Math.max(1, planned(i)));

export function statusText(i: Item): string {
  if (i.elsewhere) return 'In another tab';
  if (i.queued !== null && i.state.status !== 'running' && i.state.status !== 'stopping')
    return 'Queued';
  if (i.state.status === 'running') return 'Running';
  if (i.state.status === 'stopping') return 'Stopping';
  if (i.ended === 'done') return i.state.summary.match?.verdict ?? 'Done';
  return i.ended === 'stopped' ? 'Stopped' : 'Interrupted';
}

/** the tone of a status's tag: a verdict's color, running in the accent, interrupted as a warning */
export const statusClass = (s: string): string =>
  s === 'H1'
    ? 'tone-good'
    : s === 'H0'
      ? 'tone-bad'
      : s === 'Running' || s === 'In another tab'
        ? 'tone-accent'
        : s === 'Interrupted'
          ? 'tone-warn'
          : 'tone-dim';

/**
 * a clone's name: its source's with the next free number, `X (2)`, `X (3)`; a clone of `X (2)`
 * counts from `X` too
 */
export function cloneName(source: string, taken: readonly string[]): string {
  const base = source.replace(/ \(\d+\)$/, '');
  let n = 1;
  for (const t of taken) {
    if (t === base) n = Math.max(n, 1);
    const m = t.startsWith(`${base} (`) ? /^ \((\d+)\)$/.exec(t.slice(base.length)) : null;
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${base} (${n + 1})`;
}

/** up to four names, then how many more */
export function someOf(ids: readonly string[]): string {
  const extra = ids.length - 4;
  return `${ids.slice(0, 4).join(', ')}${extra > 0 ? ` (+${count(extra)} more)` : ''}`;
}

/**
 * Why a Chess960 run cannot start, in one line: the engines whose Chess960 probe failed, or else
 * those not checked yet; empty when every engine passed.
 */
export function chess960Block(lacks: readonly { id: string; why: Lacks960 }[]): string {
  const failed = lacks.filter((x) => x.why === 'fail').map((x) => x.id);
  if (failed.length > 0) return `${someOf(failed)}: no verified Chess960 support`;
  return lacks.length > 0 ? `${someOf(lacks.map((x) => x.id))}: not checked for Chess960` : '';
}

/**
 * the entrants in the order a tournament's main table lists them: a multi-elim's or a placement's
 * own table, else the standings
 */
export function tableOrder(i: Item): number[] {
  const f = i.config.format;
  const n = i.config.entrants.length;
  if (f.kind === 'multielim') {
    return multiElimTable(n, f.pairs, f.losses, f.maxRounds, i.state.pairs, i.state.games).rows.map(
      (r) => r.entrant,
    );
  }
  if (f.kind === 'placement') {
    return placementStatus(f, n, i.state.pairs, i.state.games).map((c) => c.entrant);
  }
  return i.state.summary.standings.map((s) => s.entrant);
}
