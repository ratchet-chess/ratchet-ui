/**
 * Pure Tournament setup form helpers: defaults, template/config loading, adjudication mapping,
 * concurrency heuristics, format construction, and validation.
 */
import { resolveControl } from '../../chess/clock.ts';
import type { Rules } from '../../chess/game.ts';
import { familyOf } from '../../engine/filter.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import { STANDARD_ADJUDICATION, type Adjudication } from '../../match/adjudicate.ts';
import { mayUnpair, type Format } from '../../match/format.ts';
import { fallbackFamily } from '../../match/league.ts';
import { sprtGames } from '../../match/stats.ts';
import type { Setup } from '../../stores/settings.ts';
import type { LadderRung } from './picker.ts';

export type AdjudicationChoice = 'standard' | 'draw' | 'none';

/** the Rules choice of tournament and league setup */
export const RULES_OPTIONS: readonly { value: Rules; label: string }[] = [
  { value: 'standard', label: 'Chess' },
  { value: 'chess960', label: 'Chess960' },
];

export const ADJUDICATION_OPTIONS: readonly { value: AdjudicationChoice; label: string }[] = [
  { value: 'standard', label: 'Draw and resign' },
  { value: 'draw', label: 'Draw only' },
  { value: 'none', label: 'None' },
];

/** Maps a stored adjudication config to the setup form's three-way choice. */
export function adjudicationToChoice(adj: Adjudication | null): AdjudicationChoice {
  if (!adj) return 'none';
  return adj.resign ? 'standard' : 'draw';
}

/** Builds the adjudication config corresponding to a setup form choice. */
export function choiceToAdjudication(choice: AdjudicationChoice): Adjudication | null {
  if (choice === 'none') return null;
  if (choice === 'draw') return { ...STANDARD_ADJUDICATION, resign: null };
  return STANDARD_ADJUDICATION;
}

/** fastchess-gui's rule: a game per hardware thread with no clock, half the threads less one on a clock */
export function defaultConcurrency(control: string, hardwareThreads: number): number {
  const tc = resolveControl(control);
  return tc && (tc.kind === 'nodes' || tc.kind === 'depth')
    ? hardwareThreads
    : Math.max(1, Math.floor(hardwareThreads / 2) - 1);
}

/** the bounds a match's SPRT offers; the first is the default */
export const SPRT_PRESETS = [
  { label: '[0, 5]', elo0: 0, elo1: 5 },
  { label: '[0, 10]', elo0: 0, elo1: 10 },
  { label: '[-10, 0]', elo0: -10, elo1: 0 },
] as const;

export const SPRT_OPTIONS: readonly { value: string; label: string }[] = [
  ...SPRT_PRESETS.map((p) => ({ value: p.label, label: p.label })),
  { value: 'custom', label: 'Custom' },
];

// the LLR's fit, as fastchess's, finds no solution past about ±200 nElo
export const SPRT_LIMIT = 100;

export const posInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1;

export const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function sprtBoundsValid(elo0: number, elo1: number): boolean {
  return (
    finiteNum(elo0) &&
    finiteNum(elo1) &&
    Math.abs(elo0) <= SPRT_LIMIT &&
    Math.abs(elo1) <= SPRT_LIMIT &&
    elo1 > elo0
  );
}

export function sprtPresetLabel(elo0: number, elo1: number): string {
  return SPRT_PRESETS.find((p) => p.elo0 === elo0 && p.elo1 === elo1)?.label ?? 'custom';
}

/**
 * a match's openings until the user sets them: with an SPRT, twice the openings it expects at a
 * bound, rounded up to a thousand, so the SPRT rather than the cap ends nearly every run
 */
export function defaultMatchPairs(
  useSprt: boolean,
  sprtEstimate: number | null,
  perOpening: number,
): number {
  return useSprt && sprtEstimate !== null
    ? Math.ceil((2 * sprtEstimate) / perOpening / 1000) * 1000
    : 500;
}

/** Sorts placement ladder rungs ascending by Elo, then lexicographically by engine id. */
export function sortLadder(rungs: readonly LadderRung[]): LadderRung[] {
  return rungs.toSorted((a, b) => (a.elo !== b.elo ? a.elo - b.elo : a.id.localeCompare(b.id)));
}

const KIND_NAMES: Record<Format['kind'], string> = {
  match: 'Match',
  roundrobin: 'Round robin',
  gauntlet: 'Gauntlet',
  swiss: 'Swiss',
  knockout: 'Knockout',
  placement: 'Placement',
  multielim: 'Multi-elim',
};

export interface SetupFormState {
  kind: Format['kind'];
  name: string;
  tested: string;
  base: string;
  /** a tournament's field, in seeding order; an engine may appear twice */
  field: string[];
  /** a fixed match's openings, or an SPRT's cap */
  pairs: number;
  pairsEdited: boolean;
  useSprt: boolean;
  elo0: number;
  elo1: number;
  customBounds: boolean;
  cycles: number;
  seeds: number;
  rounds: number;
  matchPairs: number;
  probePairs: number;
  settlePairs: number;
  settleOpponents: number;
  ladder: LadderRung[];
  ladderTouched: boolean;
  meLosses: number;
  mePairs: number;
  meMaxRounds: number;
  meMaxRoundsEdited: boolean;
  control: string;
  book: string;
  rules: Rules;
  adjudicationChoice: AdjudicationChoice;
  paired: boolean;
  concurrency: number;
  concurrencyEdited: boolean;
}

export interface DefaultFormOptions {
  defaultPair: [string, string];
  defaultBook: string;
  hardwareThreads: number;
}

const DEFAULT_CONTROL = '10+0.1';

/** Builds a clean default setup form state for a new match or tournament. */
export function defaultSetupForm(opts: DefaultFormOptions): SetupFormState {
  const [tested, base] = opts.defaultPair;
  const elo0 = SPRT_PRESETS[0].elo0;
  const elo1 = SPRT_PRESETS[0].elo1;
  return {
    kind: 'match',
    name: '',
    tested,
    base,
    field: [],
    pairs: defaultMatchPairs(true, sprtGames(elo0, elo1), 2),
    pairsEdited: false,
    useSprt: true,
    elo0,
    elo1,
    customBounds: false,
    cycles: 1,
    seeds: 1,
    rounds: 5,
    matchPairs: 1,
    probePairs: 2,
    settlePairs: 4,
    settleOpponents: 4,
    ladder: [],
    ladderTouched: false,
    meLosses: 3,
    mePairs: 2,
    meMaxRounds: 6,
    meMaxRoundsEdited: false,
    control: DEFAULT_CONTROL,
    book: opts.defaultBook,
    rules: 'standard',
    adjudicationChoice: 'standard',
    paired: true,
    concurrency: defaultConcurrency(DEFAULT_CONTROL, opts.hardwareThreads),
    concurrencyEdited: false,
  };
}

/** Maps a saved template or tournament setup back onto a full setup form state. */
export function setupToFormState(s: Setup, opts: DefaultFormOptions): SetupFormState {
  const form = defaultSetupForm(opts);
  const f = s.format;
  form.kind = f.kind;
  if (f.kind === 'match') {
    form.tested = s.entrants[0] ?? '';
    form.base = s.entrants[1] ?? '';
    form.useSprt = f.sprt !== null;
    if (f.sprt) {
      form.elo0 = f.sprt.elo0;
      form.elo1 = f.sprt.elo1;
    }
    form.customBounds = sprtPresetLabel(form.elo0, form.elo1) === 'custom';
    form.pairs = f.pairs;
    form.pairsEdited = true;
  } else if (f.kind === 'placement') {
    form.field = s.entrants.slice(0, f.candidates);
    form.ladder = s.entrants.slice(f.candidates).map((id, k) => ({
      id,
      elo: f.rungElos[k] ?? 0,
      source: 'custom',
    }));
    form.ladderTouched = true;
    form.probePairs = f.probePairs;
    form.settlePairs = f.settlePairs;
    form.settleOpponents = f.settleOpponents;
  } else {
    form.field = [...s.entrants];
  }
  if (f.kind === 'roundrobin' || f.kind === 'gauntlet') form.cycles = f.cycles;
  if (f.kind === 'gauntlet') form.seeds = f.seeds;
  if (f.kind === 'swiss') form.rounds = f.rounds;
  if (f.kind === 'knockout') form.matchPairs = f.pairs;
  if (f.kind === 'multielim') {
    form.meLosses = f.losses;
    form.mePairs = f.pairs;
    form.meMaxRounds = f.maxRounds;
    form.meMaxRoundsEdited = true;
  }
  form.control = s.control;
  form.book = s.book;
  form.rules = s.rules;
  form.adjudicationChoice = adjudicationToChoice(s.adjudication);
  form.paired = s.paired;
  form.concurrency = s.concurrency;
  form.concurrencyEdited = true;
  return form;
}

/** Resolves the ordered entrant ID list produced by the current form state. */
export function entrantsOf(form: SetupFormState, sortedLadder: readonly LadderRung[]): string[] {
  if (form.kind === 'match') return [form.tested, form.base];
  if (form.kind === 'placement') return [...form.field, ...sortedLadder.map((r) => r.id)];
  return form.field;
}

/** Computes the fallback tournament title shown when the Name field is left empty. */
export function defaultTitleOf(form: SetupFormState): string {
  if (form.kind === 'match') return `${form.tested} vs ${form.base}`;
  if (form.kind === 'placement') {
    return form.field.length === 1
      ? `Placement of ${form.field[0]}`
      : `Placement of ${form.field.length}`;
  }
  return `${KIND_NAMES[form.kind]} of ${form.field.length}`;
}

function hintOf(id: string, engineMap: ReadonlyMap<string, ServedEngine>): number | null {
  const m = engineMap.get(id)?.meta?.ratings?.find((r) => Number.isFinite(r.elo));
  return m ? Math.round(m.elo) : null;
}

function familyFor(id: string, engineMap: ReadonlyMap<string, ServedEngine>): string {
  const e = engineMap.get(id);
  return e ? familyOf(e) : fallbackFamily(id);
}

/** Builds a `Format` object from the current setup form state and sorted placement ladder. */
export function buildFormat(
  form: SetupFormState,
  sortedLadder: readonly LadderRung[],
  engineMap: ReadonlyMap<string, ServedEngine>,
): Format {
  switch (form.kind) {
    case 'match':
      return {
        kind: 'match',
        pairs: posInt(form.pairs) ? form.pairs : 0,
        sprt: form.useSprt
          ? {
              elo0: finiteNum(form.elo0) ? form.elo0 : 0,
              elo1: finiteNum(form.elo1) ? form.elo1 : 0,
              alpha: 0.05,
              beta: 0.05,
            }
          : null,
      };
    case 'roundrobin':
      return { kind: 'roundrobin', cycles: posInt(form.cycles) ? form.cycles : 0 };
    case 'gauntlet':
      return {
        kind: 'gauntlet',
        seeds: posInt(form.seeds) ? form.seeds : 0,
        cycles: posInt(form.cycles) ? form.cycles : 0,
      };
    case 'swiss':
      return { kind: 'swiss', rounds: posInt(form.rounds) ? form.rounds : 0 };
    case 'placement': {
      const entrants = entrantsOf(form, sortedLadder);
      return {
        kind: 'placement',
        candidates: form.field.length,
        rungElos: sortedLadder.map((r) => r.elo),
        hints: form.field.map((id) => hintOf(id, engineMap)),
        probePairs: posInt(form.probePairs) ? form.probePairs : 0,
        settlePairs: posInt(form.settlePairs) ? form.settlePairs : 0,
        settleOpponents: posInt(form.settleOpponents) ? form.settleOpponents : 0,
        families: entrants.map((id) => familyFor(id, engineMap)),
      };
    }
    case 'multielim':
      return {
        kind: 'multielim',
        pairs: posInt(form.mePairs) ? form.mePairs : 0,
        losses: posInt(form.meLosses) ? form.meLosses : 0,
        maxRounds: posInt(form.meMaxRounds) ? form.meMaxRounds : 0,
      };
    case 'knockout':
      return { kind: 'knockout', pairs: posInt(form.matchPairs) ? form.matchPairs : 0 };
  }
}

/** Converts the form state into a persistable `Setup` payload for templates and new runs. */
export function buildSetup(
  form: SetupFormState,
  format: Format,
  entrants: readonly string[],
): Setup {
  return {
    format,
    entrants: [...entrants],
    control: form.control,
    book: form.book,
    rules: form.rules,
    adjudication: choiceToAdjudication(form.adjudicationChoice),
    concurrency: Math.max(1, form.concurrency),
    // a Swiss and a knockout always play pairs, whatever the switch said under another format
    paired: form.paired || !mayUnpair(format),
  };
}

/** Returns the first blocking validation message for the setup form, or empty string if valid. */
export function validateSetupForm(
  form: SetupFormState,
  sortedLadder: readonly LadderRung[],
  engineIds: ReadonlySet<string>,
): string {
  const entrants = entrantsOf(form, sortedLadder);
  if (form.kind === 'placement') {
    if (form.field.length < 1) return 'Select at least one candidate engine.';
    if (sortedLadder.length < 2) return 'Add at least two rated ladder rungs.';
    const candSet = new Set(form.field);
    const clash = sortedLadder.find((r) => candSet.has(r.id));
    if (clash) return `${clash.id} cannot be both a candidate and a ladder rung.`;
    if (sortedLadder.some((r) => !finiteNum(r.elo))) return 'Enter a finite Elo for every rung.';
  } else if (entrants.length < 2) {
    return 'Select at least two engines.';
  }
  const gone = entrants.filter((e) => e.length > 0 && !engineIds.has(e));
  if (gone.length > 0) return `Missing engine: ${gone.join(', ')}.`;
  if (resolveControl(form.control) === null) return 'Invalid time control.';
  if (!posInt(form.concurrency)) return 'Concurrent games must be a whole number ≥ 1.';
  if (form.kind === 'match') {
    if (form.useSprt) {
      if (!finiteNum(form.elo0) || !finiteNum(form.elo1)) return 'Enter both SPRT bounds.';
      if (Math.abs(form.elo0) > SPRT_LIMIT || Math.abs(form.elo1) > SPRT_LIMIT) {
        return `SPRT bounds must stay within ±${SPRT_LIMIT} nElo.`;
      }
      if (form.elo1 <= form.elo0) return 'Upper bound must exceed lower bound.';
    }
    if (!posInt(form.pairs)) return 'Pairs must be a whole number ≥ 1.';
  } else if (form.kind === 'roundrobin') {
    if (!posInt(form.cycles)) return 'Cycles must be a whole number ≥ 1.';
  } else if (form.kind === 'gauntlet') {
    if (!posInt(form.seeds) || form.seeds >= form.field.length) {
      return `Seeds must be a whole number from 1 to ${Math.max(1, form.field.length - 1)}.`;
    }
    if (!posInt(form.cycles)) return 'Cycles must be a whole number ≥ 1.';
  } else if (form.kind === 'swiss') {
    if (!posInt(form.rounds)) return 'Rounds must be a whole number ≥ 1.';
  } else if (form.kind === 'placement') {
    if (!posInt(form.probePairs)) return 'Probe pairs must be a whole number ≥ 1.';
    if (!posInt(form.settlePairs)) return 'Settling pairs must be a whole number ≥ 1.';
    if (!posInt(form.settleOpponents)) return 'Settling opponents must be a whole number ≥ 1.';
  } else if (form.kind === 'multielim') {
    if (!posInt(form.meLosses)) return 'Elimination losses must be a whole number ≥ 1.';
    if (!posInt(form.mePairs)) return 'Pairs per round must be a whole number ≥ 1.';
    if (!posInt(form.meMaxRounds)) return 'Max rounds must be a whole number ≥ 1.';
  } else if (!posInt(form.matchPairs)) {
    return 'Pairs per match must be a whole number ≥ 1.';
  }
  return '';
}
