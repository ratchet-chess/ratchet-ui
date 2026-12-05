import { defineStore } from 'pinia';
import { computed, ref, shallowRef, type ComputedRef } from 'vue';
import type { Rules } from '../chess/game.ts';
import { gamesPerPair } from '../match/format.ts';
import { configOf } from '../match/records.ts';
import {
  ofRules,
  rate,
  resolveNames,
  type Anchor,
  type RatingList,
  type Source,
} from '../ratings/list.ts';
import { scanHeaders, type ScannedGame } from '../ratings/scan.ts';
import { readText } from '../storage/opfs.ts';
import { useGames, type Collection } from './games.ts';
import { useSettings } from './settings.ts';
import { collectionOf, TOURNAMENTS } from './tournaments.ts';

/** One collection as the Ratings page lists it, with the games it counts. */
export interface RatedCollection extends Source {
  collection: Collection;
}

/**
 * The Games library as Ratings reads it. Each collection's games are scanned once, by their tags
 * alone, and kept until the collection changes.
 */
export const useRatings = defineStore('ratings', () => {
  const games = useGames();
  const settings = useSettings();
  const collections = shallowRef<RatedCollection[]>([]);
  const loading = ref(false);
  const error = ref('');
  const scans = new Map<string, { updated: string; bytes: number; games: ScannedGame[] }>();
  let loadToken = 0;

  /** a rules' anchors: the rigid-shift anchor set when non-empty, else the single anchor */
  function anchorsOf(rules: Rules): Anchor[] {
    const a = settings.anchors[rules];
    return a.set.length > 0
      ? a.set
      : a.name !== null && a.rating !== null
        ? [{ name: a.name, rating: a.rating }]
        : [];
  }

  /** PGN names read as another engine's, from Settings */
  const names = computed(() => resolveNames(settings.ratingsNames));
  /** the engines a rules' fit leaves out; its anchors always count */
  function leftOutOf(rules: Rules): Set<string> {
    const anchors = new Set(anchorsOf(rules).map((a) => a.name));
    return new Set(settings.ratingsLeftOut.filter((n) => !anchors.has(n)));
  }

  /** each rules' collections, with only their games under those rules */
  const byRules = computed<Record<Rules, RatedCollection[]>>(() => ({
    standard: ofRules(collections.value, 'standard'),
    chess960: ofRules(collections.value, 'chess960'),
  }));
  /** whether any collection holds a Chess960 game */
  const hasChess960 = computed(() => byRules.value.chess960.length > 0);

  /**
   * a rules' ratings under the default scope: non-play collections, every control, forfeits
   * counted, with Settings' left-out engines and joined names
   */
  const defaultOf = (rules: Rules) =>
    computed<RatingList>(() => {
      const nonPlay = byRules.value[rules].filter((c) => c.collection.source !== 'play');
      return rate(
        nonPlay,
        {
          collections: new Set(nonPlay.map((c) => c.id)),
          control: null,
          forfeits: true,
          leftOut: leftOutOf(rules),
          names: names.value,
        },
        anchorsOf(rules),
      );
    });
  const defaults: Record<Rules, ComputedRef<RatingList>> = {
    standard: defaultOf('standard'),
    chess960: defaultOf('chess960'),
  };
  /** the ratings a setup under `rules` reads: Tourneys' picker and ladder, and league seeding */
  const defaultList = (rules: Rules): RatingList => defaults[rules].value;

  /** the filters, kept while the app is open. The rules chosen, whose games the page rates */
  const chosenRules = ref<Rules>('standard');
  /** the rules the page rates: standard chess while the library holds no Chess960 game */
  const rules = computed<Rules>({
    get: () => (hasChess960.value ? chosenRules.value : 'standard'),
    set: (r) => {
      chosenRules.value = r;
    },
  });
  /** a collection's choice where it differs from its default */
  const chosen = ref(new Map<string, boolean>());
  /** a control's key; null for every control */
  const control = ref<string | null>(null);
  /** a book's key; null for every book */
  const book = ref<string | null>(null);
  const forfeits = ref(true);
  const minGames = ref(0);
  const search = ref('');
  /** Play's games are a person's, so they are left out until chosen */
  const counted = (c: RatedCollection) => chosen.value.get(c.id) ?? c.collection.source !== 'play';
  function choose(ids: readonly string[], on: boolean): void {
    const next = new Map(chosen.value);
    for (const id of ids) next.set(id, on);
    chosen.value = next;
  }

  /** a tournament's games per opening, control and book, read from its config; null when it is gone */
  async function tournamentOf(
    c: Collection,
  ): Promise<Pick<Source, 'per' | 'control' | 'book'> | null> {
    const id = c.id.slice(collectionOf('').length);
    if (c.source !== 'match' || collectionOf(id) !== c.id) return null;
    const text = await readText([...TOURNAMENTS, id], 'config.json');
    try {
      const config = text === null ? null : configOf(text);
      return (
        config && {
          per: gamesPerPair(config.format, config.paired),
          control: config.control,
          book: config.book,
        }
      );
    } catch {
      // a config this version cannot read: its games pair as a file's do
      return null;
    }
  }

  async function load(): Promise<void> {
    const mine = ++loadToken;
    loading.value = true;
    try {
      await games.load();
      if (mine !== loadToken) return;
      const out: RatedCollection[] = [];
      for (const c of games.list) {
        let scan = scans.get(c.id);
        if (scan?.updated !== c.updated || scan.bytes !== c.bytes) {
          scan = {
            updated: c.updated,
            bytes: c.bytes,
            games: scanHeaders(await games.read(c.id)).games,
          };
          if (mine !== loadToken) return;
          scans.set(c.id, scan);
        }
        const t = await tournamentOf(c);
        if (mine !== loadToken) return;
        out.push({
          id: c.id,
          collection: c,
          games: scan.games,
          per: t?.per ?? null,
          control: t?.control ?? null,
          book: t ? t.book : null,
        });
      }
      for (const id of scans.keys()) if (!games.list.some((c) => c.id === id)) scans.delete(id);
      collections.value = out;
      error.value = games.error;
    } catch (e) {
      if (mine !== loadToken) return;
      error.value = `Games could not be read: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (mine === loadToken) loading.value = false;
    }
  }

  return {
    collections,
    byRules,
    hasChess960,
    anchorsOf,
    leftOutOf,
    names,
    defaultList,
    rules,
    loading,
    error,
    load,
    control,
    book,
    forfeits,
    minGames,
    search,
    counted,
    choose,
  };
});
