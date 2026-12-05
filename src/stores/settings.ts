import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { parseControl } from '../chess/clock.ts';
import type { EngineOptionPreset, OptionValue } from '../engine/options.ts';
import type { TournamentConfig } from '../match/format.ts';
import { configOf } from '../match/records.ts';
import type { Rules } from '../chess/game.ts';
import { ANCHOR_NAME, ANCHOR_RATING, DEFAULT_ANCHOR, type Anchor } from '../ratings/list.ts';

const MANAGER_KEY = 'ratchet-ui.manager';
const CONTROL_KEY = 'ratchet-ui.control';
/** the control token's own key: file() never reads it, so no backup holds the token */
const CONTROL_TOKEN_KEY = 'ratchet-ui.control-token';
const CONTROLS_KEY = 'ratchet-ui.controls';
const TEMPLATES_KEY = 'ratchet-ui.templates';
const START_KEY = 'ratchet-ui.template-start';
/** index.html reads this key too, to set the theme before the first paint */
const THEME_KEY = 'ratchet-ui.theme';
const BACKUP_BOOKS_KEY = 'ratchet-ui.backup-books';
const BACKUP_ENGINES_KEY = 'ratchet-ui.backup-engines';
/** each rules' anchor keys; the standard ones predate Chess960 */
const ANCHOR_KEYS: Record<Rules, { name: string; rating: string; set: string }> = {
  standard: {
    name: 'ratchet-ui.anchor-name',
    rating: 'ratchet-ui.anchor-rating',
    set: 'ratchet-ui.anchor-set',
  },
  chess960: {
    name: 'ratchet-ui.anchor-960-name',
    rating: 'ratchet-ui.anchor-960-rating',
    set: 'ratchet-ui.anchor-960-set',
  },
};
const ENGINE_OPTIONS_KEY = 'ratchet-ui.engine-options';
/** the engines Ratings leaves out of the fit, and the PGN names it reads as another engine's */
const LEFT_OUT_KEY = 'ratchet-ui.ratings-left-out';
const NAMES_KEY = 'ratchet-ui.ratings-names';

/** light, dark, or as the system asks */
export type Theme = 'light' | 'dark' | 'system';
const isTheme = (x: unknown): x is Theme => x === 'light' || x === 'dark' || x === 'system';

/** a tournament's setup without what makes one run: its id, date, name and seed */
export type Setup = Omit<TournamentConfig, 'id' | 'created' | 'name' | 'seed'>;

/** A setup saved under a name, to start a tournament from. */
export interface Template {
  name: string;
  setup: Setup;
}

/** a setup as it would be saved, read back by the tournaments' own reader; null when it does not read */
export function setupOf(x: unknown): Setup | null {
  if (typeof x !== 'object' || x === null) return null;
  try {
    const { id, created, name, seed, ...setup } = configOf(
      JSON.stringify({ ...x, id: '', created: '', name: '', seed: 0 }),
    );
    void [id, created, name, seed];
    return setup;
  } catch {
    return null;
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // a full or blocked localStorage keeps the setting for this page only
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // a blocked localStorage holds nothing to remove
  }
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(readStorage(key) ?? 'null');
  } catch {
    return null;
  }
}

function templatesOf(x: unknown): Template[] {
  if (!Array.isArray(x)) return [];
  const out: Template[] = [];
  for (const t of x as unknown[]) {
    if (typeof t !== 'object' || t === null || !('name' in t) || !('setup' in t)) continue;
    const setup = setupOf(t.setup);
    if (typeof t.name === 'string' && setup) out.push({ name: t.name, setup });
  }
  return out;
}

function controlsOf(x: unknown): string[] {
  return Array.isArray(x)
    ? x.filter((c): c is string => typeof c === 'string' && parseControl(c) !== null)
    : [];
}

const anchorNameOf = (x: unknown): string | null =>
  typeof x === 'string' && x.trim().length > 0 ? x : null;

const ratingOf = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;

function anchorSetOf(x: unknown): Anchor[] {
  if (!Array.isArray(x)) return [];
  const byName = new Map<string, Anchor>();
  for (const item of x as unknown[]) {
    if (!isRecord(item)) continue;
    const name = anchorNameOf(item.name);
    const rating = ratingOf(item.rating);
    if (name !== null && rating !== null) byName.set(name, { name, rating });
  }
  return [...byName.values()];
}

/** how Ratings fixes one rules' scale */
export interface AnchorSetting {
  /** the engine held fixed; null leaves the ratings averaging 0 */
  name: string | null;
  /** the rating it is held at; null, a rating cleared, leaves the ratings averaging 0 */
  rating: number | null;
  /** optional rigid-shift anchor set; when non-empty, overrides the single anchor */
  set: Anchor[];
}

/** a backup's anchor setting for Chess960; what does not read takes its default */
function anchorSettingOf(x: unknown, def: Anchor): AnchorSetting {
  const r = isRecord(x) ? x : {};
  return {
    name: 'name' in r ? anchorNameOf(r.name) : def.name,
    rating: 'rating' in r ? ratingOf(r.rating) : def.rating,
    set: anchorSetOf(r.set),
  };
}

function isOptionValue(x: unknown): x is OptionValue {
  return (
    typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))
  );
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

function engineOptionsOf(x: unknown): Record<string, EngineOptionPreset> {
  if (!isRecord(x)) return {};
  const out: Record<string, EngineOptionPreset> = {};
  for (const [id, raw] of Object.entries(x)) {
    if (!id || !isRecord(raw)) continue;
    const opts: Record<string, OptionValue> = {};
    if (isRecord(raw.options)) {
      for (const [k, v] of Object.entries(raw.options)) {
        if (k && isOptionValue(v)) opts[k] = v;
      }
    }
    const limit =
      typeof raw.limit === 'string' && raw.limit.trim() && parseControl(raw.limit) !== null
        ? raw.limit.trim()
        : undefined;
    if (Object.keys(opts).length > 0 || limit) {
      out[id] = limit ? { options: opts, limit } : { options: opts };
    }
  }
  return out;
}

/** the settings as a backup keeps them, in settings.json */
export interface SettingsFile {
  manager: string;
  /** the manager's control port, such as http://host:7480; its token is never in the file */
  control: string;
  controls: string[];
  templates: Template[];
  templateStart: string;
  theme: Theme;
  backupBooks: boolean;
  backupEngines: boolean;
  /** the engine Ratings holds fixed; null leaves the ratings averaging 0 */
  anchorName: string | null;
  /** the rating Ratings holds its anchor at; null, a rating cleared, leaves the ratings averaging 0 */
  anchorRating: number | null;
  /** optional rigid-shift anchor set; when non-empty, overrides single-anchor mode */
  anchorSet: Anchor[];
  /** the Chess960 pool's anchor, as the three fields above are standard chess's */
  chess960Anchor: AnchorSetting;
  /** saved UCI option defaults and optional per-side limit, keyed by engine id */
  engineOptions: Record<string, EngineOptionPreset>;
  /** the engines Ratings leaves out of the fit, by name */
  ratingsLeftOut: string[];
  /** PGN names Ratings reads as another engine's name */
  ratingsNames: NameJoin[];
}

/** a PGN name Ratings reads as another engine's name */
export interface NameJoin {
  from: string;
  to: string;
}

/** a list of distinct names that read */
function namesOf(x: unknown): string[] {
  return Array.isArray(x)
    ? [...new Set(x.filter((n): n is string => typeof n === 'string' && n.trim() !== ''))]
    : [];
}

/** name joins that read, one per PGN name, none that names itself */
function joinsOf(x: unknown): NameJoin[] {
  if (!Array.isArray(x)) return [];
  const byFrom = new Map<string, NameJoin>();
  for (const item of x as unknown[]) {
    if (!isRecord(item)) continue;
    const { from, to } = item;
    if (typeof from !== 'string' || typeof to !== 'string') continue;
    const f = from.trim();
    const t = to.trim();
    if (f && t && f !== t) byFrom.set(f, { from: f, to: t });
  }
  return [...byFrom.values()];
}

/** a settings.json read back; what does not read takes its default */
export function settingsFileOf(x: unknown): SettingsFile {
  const r: Record<string, unknown> =
    typeof x === 'object' && x !== null ? Object.fromEntries(Object.entries(x)) : {};
  return {
    manager: typeof r.manager === 'string' ? r.manager : '',
    control: typeof r.control === 'string' ? r.control : '',
    controls: controlsOf(r.controls),
    templates: templatesOf(r.templates),
    templateStart: typeof r.templateStart === 'string' ? r.templateStart : '',
    theme: isTheme(r.theme) ? r.theme : 'system',
    backupBooks: r.backupBooks !== false,
    backupEngines: r.backupEngines !== false,
    anchorName: 'anchorName' in r ? anchorNameOf(r.anchorName) : ANCHOR_NAME,
    anchorRating: 'anchorRating' in r ? ratingOf(r.anchorRating) : ANCHOR_RATING,
    anchorSet: anchorSetOf(r.anchorSet),
    chess960Anchor: anchorSettingOf(r.chess960Anchor, DEFAULT_ANCHOR.chess960),
    engineOptions: engineOptionsOf(r.engineOptions),
    ratingsLeftOut: namesOf(r.ratingsLeftOut),
    ratingsNames: joinsOf(r.ratingsNames),
  };
}

/**
 * Both files' settings: this one's values, the other's time controls and templates added; a
 * template whose name is taken comes in with a number.
 */
export function unionOf(here: SettingsFile, there: SettingsFile): SettingsFile {
  const names = new Set(here.templates.map((t) => t.name));
  const added = there.templates
    .filter((t) => !here.templates.some((h) => JSON.stringify(h) === JSON.stringify(t)))
    .map((t) => {
      let name = t.name;
      for (let n = 2; names.has(name); n++) name = `${t.name} (${n})`;
      names.add(name);
      return { ...t, name };
    });
  return {
    ...here,
    controls: [...new Set([...here.controls, ...there.controls])],
    templates: [...here.templates, ...added].toSorted((a, b) => a.name.localeCompare(b.name)),
    engineOptions: { ...there.engineOptions, ...here.engineOptions },
  };
}

/**
 * The app's settings that outlive a reload: the manager's address, the user's own time controls,
 * the tournament templates, the theme and what a backup holds. They are small, so localStorage holds them; games and books are in
 * OPFS.
 */
/**
 * One rules' anchor setting, each part in browser storage. The default engine and rating are not
 * kept, so a newer list's value reaches a user who never set one; None or a cleared rating is kept.
 */
function anchorRefs(keys: { name: string; rating: string; set: string }, def: Anchor) {
  const name = ref<string | null>(
    readStorage(keys.name) === null ? def.name : anchorNameOf(readJson(keys.name)),
  );
  watch(name, (n) => {
    if (n === def.name) removeStorage(keys.name);
    else writeStorage(keys.name, JSON.stringify(n));
  });
  const rating = ref<number | null>(
    readStorage(keys.rating) === null ? def.rating : ratingOf(readJson(keys.rating)),
  );
  watch(rating, (r) => {
    if (r === def.rating) removeStorage(keys.rating);
    else writeStorage(keys.rating, JSON.stringify(r));
  });
  const set = ref<Anchor[]>(anchorSetOf(readJson(keys.set)));
  watch(
    set,
    (s) => {
      if (s.length === 0) removeStorage(keys.set);
      else writeStorage(keys.set, JSON.stringify(s));
    },
    { deep: true },
  );
  return { name, rating, set };
}

export const useSettings = defineStore('settings', () => {
  /** the manager's address, such as http://host:port; empty when none is set */
  const managerUrl = ref(readStorage(MANAGER_KEY) ?? '');
  watch(managerUrl, (url) => {
    if (url) writeStorage(MANAGER_KEY, url);
    else removeStorage(MANAGER_KEY);
  });

  /** the manager's control port, where the app keeps its backups; empty when none is set */
  const controlUrl = ref(readStorage(CONTROL_KEY) ?? '');
  watch(controlUrl, (url) => {
    if (url) writeStorage(CONTROL_KEY, url);
    else removeStorage(CONTROL_KEY);
  });
  /** this browser's control token for the manager; it stays out of every backup */
  const controlToken = ref(readStorage(CONTROL_TOKEN_KEY) ?? '');
  watch(controlToken, (t) => {
    if (t) writeStorage(CONTROL_TOKEN_KEY, t);
    else removeStorage(CONTROL_TOKEN_KEY);
  });

  /** the user's own time controls, as typed, beside the built-in ones */
  const controls = ref<string[]>(controlsOf(readJson(CONTROLS_KEY)));
  watch(
    controls,
    (c) => {
      if (c.length === 0) removeStorage(CONTROLS_KEY);
      else writeStorage(CONTROLS_KEY, JSON.stringify(c));
    },
    { deep: true },
  );

  const templates = ref<Template[]>(templatesOf(readJson(TEMPLATES_KEY)));
  watch(
    templates,
    (t) => {
      if (t.length === 0) removeStorage(TEMPLATES_KEY);
      else writeStorage(TEMPLATES_KEY, JSON.stringify(t));
    },
    { deep: true },
  );

  /** the template a New starts from; empty for the app's own defaults */
  const startTemplate = ref(readStorage(START_KEY) ?? '');
  watch(startTemplate, (name) => {
    if (name) writeStorage(START_KEY, name);
    else removeStorage(START_KEY);
  });

  const stored = readStorage(THEME_KEY);
  const theme = ref<Theme>(isTheme(stored) ? stored : 'system');
  watch(theme, (t) => {
    if (t === 'system') removeStorage(THEME_KEY);
    else writeStorage(THEME_KEY, t);
  });

  /** whether a backup, the export and the mirror folder, holds the user's books */
  const backupBooks = ref(readStorage(BACKUP_BOOKS_KEY) !== 'false');
  watch(backupBooks, (b) => {
    if (b) removeStorage(BACKUP_BOOKS_KEY);
    else writeStorage(BACKUP_BOOKS_KEY, 'false');
  });

  /** whether a backup, the export and the mirror folder, holds the user's uploaded engines */
  const backupEngines = ref(readStorage(BACKUP_ENGINES_KEY) !== 'false');
  watch(backupEngines, (b) => {
    if (b) removeStorage(BACKUP_ENGINES_KEY);
    else writeStorage(BACKUP_ENGINES_KEY, 'false');
  });

  /** how Ratings fixes each rules' scale */
  const anchors = {
    standard: anchorRefs(ANCHOR_KEYS.standard, DEFAULT_ANCHOR.standard),
    chess960: anchorRefs(ANCHOR_KEYS.chess960, DEFAULT_ANCHOR.chess960),
  };

  /** saved UCI option defaults and optional per-side limit, keyed by engine id */
  const engineOptions = ref<Record<string, EngineOptionPreset>>(
    engineOptionsOf(readJson(ENGINE_OPTIONS_KEY)),
  );
  watch(
    engineOptions,
    (m) => {
      if (Object.keys(m).length === 0) removeStorage(ENGINE_OPTIONS_KEY);
      else writeStorage(ENGINE_OPTIONS_KEY, JSON.stringify(m));
    },
    { deep: true },
  );

  /** the engines Ratings leaves out of the fit */
  const ratingsLeftOut = ref<string[]>(namesOf(readJson(LEFT_OUT_KEY)));
  watch(
    ratingsLeftOut,
    (l) => {
      if (l.length === 0) removeStorage(LEFT_OUT_KEY);
      else writeStorage(LEFT_OUT_KEY, JSON.stringify(l));
    },
    { deep: true },
  );
  /** PGN names Ratings reads as another engine's */
  const ratingsNames = ref<NameJoin[]>(joinsOf(readJson(NAMES_KEY)));
  watch(
    ratingsNames,
    (j) => {
      if (j.length === 0) removeStorage(NAMES_KEY);
      else writeStorage(NAMES_KEY, JSON.stringify(j));
    },
    { deep: true },
  );

  /** the settings as a backup keeps them */
  function file(): SettingsFile {
    // a copy through JSON, which reactive proxies survive and structuredClone refuses
    return settingsFileOf(
      JSON.parse(
        JSON.stringify({
          manager: managerUrl.value,
          control: controlUrl.value,
          controls: controls.value,
          templates: templates.value,
          templateStart: startTemplate.value,
          theme: theme.value,
          backupBooks: backupBooks.value,
          backupEngines: backupEngines.value,
          anchorName: anchors.standard.name.value,
          anchorRating: anchors.standard.rating.value,
          anchorSet: anchors.standard.set.value,
          chess960Anchor: {
            name: anchors.chess960.name.value,
            rating: anchors.chess960.rating.value,
            set: anchors.chess960.set.value,
          },
          engineOptions: engineOptions.value,
          ratingsLeftOut: ratingsLeftOut.value,
          ratingsNames: ratingsNames.value,
        }),
      ),
    );
  }

  /** takes a backup's settings; the watchers keep them */
  function restore(from: SettingsFile): void {
    const f = settingsFileOf(JSON.parse(JSON.stringify(from)));
    managerUrl.value = f.manager;
    controlUrl.value = f.control;
    controls.value = f.controls;
    templates.value = f.templates;
    startTemplate.value = f.templateStart;
    theme.value = f.theme;
    backupBooks.value = f.backupBooks;
    backupEngines.value = f.backupEngines;
    anchors.standard.name.value = f.anchorName;
    anchors.standard.rating.value = f.anchorRating;
    anchors.standard.set.value = f.anchorSet;
    anchors.chess960.name.value = f.chess960Anchor.name;
    anchors.chess960.rating.value = f.chess960Anchor.rating;
    anchors.chess960.set.value = f.chess960Anchor.set;
    engineOptions.value = f.engineOptions;
    ratingsLeftOut.value = f.ratingsLeftOut;
    ratingsNames.value = f.ratingsNames;
  }

  /** keeps an engine's default options and optional search limit; clears the entry when empty */
  function saveEngineOptions(engineId: string, preset: EngineOptionPreset): void {
    const next = { ...engineOptions.value };
    const clean = engineOptionsOf({ [engineId]: preset })[engineId];
    if (clean) next[engineId] = clean;
    else delete next[engineId];
    engineOptions.value = next;
  }

  /** keeps a setup under a name, replacing a template of that name */
  /** saves `setup` under `name`; false, saving nothing, when the setup is not valid */
  function saveTemplate(name: string, setup: Setup): boolean {
    const clean = setupOf(JSON.parse(JSON.stringify(setup)));
    if (!clean) return false;
    const rest = templates.value.filter((t) => t.name !== name);
    templates.value = [...rest, { name, setup: clean }].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    return true;
  }

  function removeTemplate(name: string): void {
    templates.value = templates.value.filter((t) => t.name !== name);
    if (startTemplate.value === name) startTemplate.value = '';
  }

  /** restores every setting to its built-in default, and forgets the control token */
  function reset(): void {
    restore(settingsFileOf({}));
    controlToken.value = '';
  }

  return {
    managerUrl,
    controlUrl,
    controlToken,
    controls,
    templates,
    startTemplate,
    theme,
    backupBooks,
    backupEngines,
    anchors,
    engineOptions,
    ratingsLeftOut,
    ratingsNames,
    file,
    restore,
    reset,
    saveEngineOptions,
    saveTemplate,
    removeTemplate,
  };
});
