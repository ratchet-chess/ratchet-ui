/**
 * Shared catalog of all eight Tourneys creation types (seven single-run formats plus League),
 * grouped into three top-level categories for the split `New…` menu and two-tier Setup selector.
 */
import type { Format } from '../../match/format.ts';

export type RunTypeId = Format['kind'] | 'league';
export type RunCategory = 'match' | 'tournament' | 'rating';

export interface RunTypeSpec {
  id: RunTypeId;
  category: RunCategory;
  label: string;
  short: string;
  cue: string;
}

export const RUN_TYPES: readonly RunTypeSpec[] = [
  {
    id: 'match',
    category: 'match',
    label: 'Match',
    short: '2 engines · SPRT',
    cue: 'Two engines head-to-head for a fixed pair count or an SPRT test.',
  },
  {
    id: 'roundrobin',
    category: 'tournament',
    label: 'Round robin',
    short: 'all play all',
    cue: 'Every pair of engines meets once per cycle.',
  },
  {
    id: 'gauntlet',
    category: 'tournament',
    label: 'Gauntlet',
    short: 'seeds vs field',
    cue: 'Top seeded engines each play the rest of the field.',
  },
  {
    id: 'swiss',
    category: 'tournament',
    label: 'Swiss',
    short: 'score-paired',
    cue: 'Fixed number of rounds pairing engines with similar points.',
  },
  {
    id: 'knockout',
    category: 'tournament',
    label: 'Knockout',
    short: 'bracket',
    cue: 'Single-elimination bracket; tied matches play extra pairs.',
  },
  {
    id: 'multielim',
    category: 'rating',
    label: 'Multi-elim',
    short: 'cold-start banding',
    cue: 'Pairs inside equal loss buckets and exits at k losses — ideal for cold-start Season 1 seeding.',
  },
  {
    id: 'placement',
    category: 'rating',
    label: 'Placement',
    short: 'ladder search',
    cue: 'Brackets newcomers via binary rung search, then settles against nearest rated neighbors.',
  },
  {
    id: 'league',
    category: 'rating',
    label: 'League',
    short: 'divisions & seasons',
    cue: 'Slices a field into strength-banded divisions with Elo-band opening books and season transitions.',
  },
];

export const RUN_CATEGORIES: readonly { value: RunCategory; label: string }[] = [
  { value: 'match', label: 'Match' },
  { value: 'tournament', label: 'Tournament' },
  { value: 'rating', label: 'Rating & leagues' },
];

export function isFormatKind(v: string): v is Format['kind'] {
  return (
    v === 'match' ||
    v === 'roundrobin' ||
    v === 'gauntlet' ||
    v === 'swiss' ||
    v === 'knockout' ||
    v === 'placement' ||
    v === 'multielim'
  );
}

const FALLBACK_SPEC: RunTypeSpec = {
  id: 'match',
  category: 'match',
  label: 'Match',
  short: '2 engines · SPRT',
  cue: 'Two engines head-to-head for a fixed pair count or an SPRT test.',
};

export function runTypeSpec(id: RunTypeId): RunTypeSpec {
  return RUN_TYPES.find((t) => t.id === id) ?? FALLBACK_SPEC;
}
