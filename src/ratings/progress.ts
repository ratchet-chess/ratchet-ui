/** One engine's rating as each collection it played in joins the fit, oldest first. */
import { named, rate, type Anchor, type Filter, type HeadToHead, type Source } from './list.ts';

/** the engine's rating once the collections up to one were counted */
export interface ProgressPoint {
  /** the collection whose games were added last */
  id: string;
  /** null where the engine is outside the anchor's pool, so its rating reads on no common scale */
  elo: number | null;
  error: number;
  games: number;
}

/** the most points Progress fits; each is one fit over the collections up to it */
export const MAX_POINTS = 16;

/** the collections Progress charts, and the fit of each one's point */
export interface ProgressPlan {
  /** the collections whose points the chart holds, oldest first */
  ids: string[];
  /** the k-th point's fit, over its collection and every counted one before it */
  at(k: number): ProgressPoint;
}

/**
 * The engine's rating after the counted collections it played in, `sources` taken in their order.
 * Past `max` such collections, the points spread evenly over them, the newest always among them.
 * With an anchor set, a rating reads only where the fit holds the anchor and the engine is in the
 * anchor's pool; with none, in the first pool.
 */
export function progressPlan(
  sources: readonly Source[],
  filter: Filter,
  anchor: Anchor | readonly Anchor[] | null,
  name: string,
  max = MAX_POINTS,
): ProgressPlan {
  const counted = sources.filter((s) => filter.collections.has(s.id));
  const as = named(counted, filter.names);
  const played = as.flatMap((src, k) =>
    src.games.some((g) => g.white === name || g.black === name) ? [k] : [],
  );
  const steps =
    played.length <= max
      ? played
      : [
          ...new Set(
            Array.from(
              { length: max },
              (_, i) => played[Math.round((i * (played.length - 1)) / (max - 1))] ?? 0,
            ),
          ),
        ];
  const anchored = Array.isArray(anchor) ? anchor.length > 0 : anchor !== null;
  return {
    ids: steps.map((k) => counted[k]?.id ?? ''),
    at(i) {
      const k = steps[i] ?? 0;
      const upTo = new Set(counted.slice(0, k + 1).map((s) => s.id));
      const list = rate(counted, { ...filter, collections: upTo }, anchor);
      const row = list.rows.find((r) => r.name === name);
      return {
        id: counted[k]?.id ?? '',
        elo: row?.pool === 0 && (list.anchored || !anchored) ? row.elo : null,
        error: row?.error ?? 0,
        games: row?.games ?? 0,
      };
    },
  };
}

/** one opponent's games against an engine, from the engine's side */
export function opponentsOf(records: readonly HeadToHead[], name: string): HeadToHead[] {
  return records.flatMap((m): HeadToHead[] => {
    if (m.a === name) return [m];
    if (m.b !== name) return [];
    return [
      {
        ...m,
        a: m.b,
        b: m.a,
        wins: m.losses,
        losses: m.wins,
        gap: -m.gap,
        mark: m.mark === '>' ? '<' : m.mark === '<' ? '>' : '',
        los: m.los === null ? null : 1 - m.los,
      },
    ];
  });
}
