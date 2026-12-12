/** Which folding panels of a tournament's page are open, one choice for every tournament. */
import { effectScope, reactive, watch } from 'vue';
import { readStorage, removeStorage, writeStorage } from '../../stores/settings.ts';

const KEY = 'ratchet-ui.tourney-open';
const FOLDS = ['search', 'openings', 'schedule'] as const;
type Fold = (typeof FOLDS)[number];

/** the open panels a stored value names; every panel starts folded */
export function openOf(raw: string | null): Fold[] {
  try {
    const x: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(x) ? FOLDS.filter((f) => x.includes(f)) : [];
  } catch {
    return [];
  }
}

let folds: Record<Fold, boolean> | null = null;

/** each folding panel's open state, kept in browser storage across tournaments and reloads */
export function useFolds(): Record<Fold, boolean> {
  if (folds) return folds;
  const stored = openOf(readStorage(KEY));
  const state = reactive({
    search: stored.includes('search'),
    openings: stored.includes('openings'),
    schedule: stored.includes('schedule'),
  });
  // detached, so the first page to unmount does not stop the saving for every later one
  effectScope(true).run(() =>
    watch(
      () => FOLDS.filter((f) => state[f]),
      (open) => {
        if (open.length === 0) removeStorage(KEY);
        else writeStorage(KEY, JSON.stringify(open));
      },
    ),
  );
  folds = state;
  return state;
}
