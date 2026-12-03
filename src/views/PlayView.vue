<script setup lang="ts">
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
} from '@lucide/vue';
import type { Key } from 'chessground/types';
import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { chess960Opening, type Opening } from '../books/opening.ts';
import Board from '../components/Board.vue';
import { CHESS960_STARTS } from '../chess/chess960.ts';
import EvalGraph from '../components/EvalGraph.vue';
import Panel from '../components/Panel.vue';
import { TIME_CONTROLS, describeControl, parseControl } from '../chess/clock.ts';
import { engineCapabilities } from '../engine/cache.ts';
import { summarizeOverrides, type OptionValue } from '../engine/options.ts';
import { extractGameEval, formatEval } from '../games/eval.ts';
import { usePlay, type Player } from '../play/usePlay.ts';
import { MEMORY_LOCK, keepPlayMemory, readPlayMemory } from '../play/memory.ts';
import { useStart, type EditTool } from '../play/useStart.ts';
import { useBooks } from '../stores/books.ts';
import { defaultEngine, useEngines } from '../stores/engines.ts';
import { PLAYED } from '../stores/games.ts';
import { useSettings } from '../stores/settings.ts';
import { thousands } from '../ui/format.ts';
import { scrollChildIntoView } from '../ui/scroll.ts';
import EngineOptionsPanel from './play/EngineOptionsPanel.vue';
import PlaySidePicker from './play/PlaySidePicker.vue';
import StartPanel from './play/StartPanel.vue';

const CUSTOM_VALUE = '__custom__';
const WIDE_BREAKPOINT = 1120;

// ── state ───────────────────────────────────────────────────────────────────

const route = useRoute();
const engines = useEngines();
const books = useBooks();
const settings = useSettings();
/** where the next game starts */
const start = useStart();
/** what Play kept when the page last closed, or Play was last left */
const memory = readPlayMemory();
if (memory) start.restore(memory.start);
/** while a New game draws its opening from a book */
const startingBook = ref(false);
/** what a press on the board does while the Start panel edits it */
const editTool = ref<EditTool>('drag');
const play = usePlay();
const {
  game,
  phase,
  names,
  canResign,
  canTakeback,
  thinking,
  times,
  error,
  saved,
  opening,
  openingLabel,
  currentPly,
  viewingLive,
} = play;

/** the panel in the third column, or the drawer: a side's engine options, or the Start panel */
const panel = ref<Color | 'start' | null>(null);
/** which side's engine options panel is open, if any */
const editingSide = computed<Color | null>(() =>
  panel.value === 'white' || panel.value === 'black' ? panel.value : null,
);
const containerRef = ref<HTMLElement | null>(null);
const isWide = ref(true);
const addingControl = ref(false);
const customControlText = ref('');
const customControlParsed = computed(() =>
  customControlText.value.trim() ? parseControl(customControlText.value) : null,
);

const engineIds = computed(() => engines.list.map((e) => e.id));
const locked = computed(
  () => phase.value === 'playing' || phase.value === 'starting' || startingBook.value,
);

watch(locked, (isLocked) => {
  if (isLocked) addingControl.value = false;
});

// ── the route and the sides ─────────────────────────────────────────────────

function applyRouteQuery(): boolean {
  if (locked.value) return false;
  const qWhite = typeof route.query['white'] === 'string' ? route.query['white'] : '';
  const qBlack =
    typeof route.query['black'] === 'string'
      ? route.query['black']
      : typeof route.query['engine'] === 'string'
        ? route.query['engine']
        : '';
  const findId = (id: string) => engines.list.find((e) => e.id === id)?.id;
  const whiteId = findId(qWhite);
  const blackId = findId(qBlack);
  if (whiteId) play.setPlayer('white', { kind: 'engine', id: whiteId });
  if (blackId) play.setPlayer('black', { kind: 'engine', id: blackId });
  return Boolean(whiteId || blackId);
}

onMounted(async () => {
  const [owner] = await Promise.all([claimMemory(), engines.load(), books.load()]);
  if (unmounted) return;
  otherTab.value = !owner;
  const gone = memory ? play.restoreSetup(memory) : [];
  // a first visit offers a game against the newest Ratchet engine, with the person as White; a
  // side whose kept engine is gone gets that engine too
  const preferred = defaultEngine(engines.list);
  for (const c of memory?.players ? gone : (['black'] as const))
    if (preferred) play.setPlayer(c, { kind: 'engine', id: preferred.id });
  // a game in play locks the setup at once, so a link's players wait for the next game
  if (owner && memory?.game) void play.resume(memory.game);
  applyRouteQuery();
  remembering = owner;
  keep();
});

// ── memory ──────────────────────────────────────────────────────────────────

let unmounted = false;
/** whether Play keeps its state now: from once this tab has taken up the kept state */
let remembering = false;
/** whether Play is open in another tab, which holds its memory; this one keeps nothing */
const otherTab = ref(false);
let releaseMemory: (() => void) | undefined;

/**
 * Claims Play's memory for this tab until it leaves Play, so two tabs never play one kept game.
 * Resolves false while another tab holds it. A browser without Web Locks has one claim per tab.
 */
function claimMemory(): Promise<boolean> {
  const locks = (navigator as Partial<Navigator>).locks;
  if (!locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    void locks.request(MEMORY_LOCK, { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      if (!lock) return undefined;
      return new Promise<void>((release) => {
        releaseMemory = release;
      });
    });
  });
}

/** keeps the setup, the start and the game, so a reload or a return to Play takes them up */
function keep(): void {
  if (remembering) keepPlayMemory({ ...play.snapshot(), start: start.record.value });
}

function keepWhenHidden(): void {
  if (document.visibilityState === 'hidden') keep();
}

// the game is a shallow ref that each move triggers; the setup changes inside its objects
watch([game, phase, saved], keep);
watch([() => play.players, () => play.sideConfig, play.controlLabel, start.record], keep, {
  deep: true,
});
// a clock's time left changes with no move, so it is kept as the page goes away
window.addEventListener('pagehide', keep);
document.addEventListener('visibilitychange', keepWhenHidden);

watch(
  () => [route.query['white'], route.query['black'], route.query['engine']],
  () => {
    if (engines.loaded) applyRouteQuery();
  },
);

/** a player as the side's picker holds it: `person`, or an engine's id */
const sideChoice = (c: Color): string =>
  play.players[c].kind === 'person' ? 'person' : play.players[c].id;

function setSideChoice(c: Color, v: string): void {
  const next: Player = v === 'person' ? { kind: 'person' } : { kind: 'engine', id: v };
  play.setPlayer(c, next);
  if (next.kind === 'person' && editingSide.value === c) panel.value = null;
}

const timeSelectValue = computed({
  get: () => (addingControl.value ? CUSTOM_VALUE : play.controlLabel.value),
  set: (v: string) => {
    if (v === CUSTOM_VALUE) {
      addingControl.value = true;
      customControlText.value = '';
      return;
    }
    addingControl.value = false;
    play.controlLabel.value = v;
  },
});

function keepCustomControl(): void {
  const tc = customControlParsed.value;
  if (!tc) return;
  if (!TIME_CONTROLS.some((t) => t.label === tc.label) && !settings.controls.includes(tc.label)) {
    settings.controls = [...settings.controls, tc.label];
  }
  play.controlLabel.value = tc.label;
  customControlText.value = '';
  addingControl.value = false;
}

// ── side options ────────────────────────────────────────────────────────────

const editingEngine = computed(() => {
  const c = editingSide.value;
  if (!c) return undefined;
  const p = play.players[c];
  return p.kind === 'engine' ? engines.list.find((e) => e.id === p.id) : undefined;
});

function toggleEdit(c: Color): void {
  if (play.players[c].kind !== 'engine') return;
  panel.value = panel.value === c ? null : c;
}

/** the side an engine plays, which odds default to giving: Black unless only White is an engine */
const engineSide = computed<Color>(() =>
  play.players.white.kind === 'engine' && play.players.black.kind !== 'engine' ? 'white' : 'black',
);

/** whether the main board edits the start: the Start panel is open on a setup it holds */
const editingStart = computed(
  () => panel.value === 'start' && !locked.value && !start.drawsEachGame.value,
);

/** a random Chess960 start */
const randomChess960 = () => chess960Opening(Math.floor(Math.random() * CHESS960_STARTS));

/**
 * The engines a Chess960 game cannot start with: each whose Chess960 probe has not passed, why,
 * and whether its inspection runs now.
 */
const lacks960 = computed(() => {
  const out: { id: string; why: 'fail' | 'unchecked' | 'checking' }[] = [];
  if (start.rules.value !== 'chess960') return out;
  for (const c of ['white', 'black'] as const) {
    const p = play.players[c];
    if (p.kind !== 'engine' || out.some((x) => x.id === p.id)) continue;
    const insp = engines.inspections.get(p.id);
    const verdict = engineCapabilities(insp).chess960;
    if (verdict === 'pass') continue;
    const why = verdict === 'fail' ? 'fail' : insp?.state === 'loading' ? 'checking' : 'unchecked';
    out.push({ id: p.id, why });
  }
  return out;
});

/** inspects each engine whose Chess960 support has not been checked */
function inspect960(): void {
  for (const x of lacks960.value) {
    const e = x.why === 'unchecked' ? engines.list.find((l) => l.id === x.id) : undefined;
    if (e) void engines.inspect(e);
  }
}

/** the line under the Start row, and whether it says why no game can start */
const startNote = computed(() => {
  const ids = lacks960.value.map((x) => x.id);
  if (ids.length > 0) return { text: `${ids.join(', ')}: no verified Chess960 support`, bad: true };
  return { text: start.summary.value.note, bad: start.summary.value.bad };
});

/** the book a New game draws a random opening from, if the start is one */
const startBook = computed(() => start.drawsFrom.value);
/** what setup shows while each New game draws its own start */
const sampleNote = computed(() =>
  startBook.value
    ? `New game draws its own opening from ${startBook.value}`
    : 'New game draws its own Chess960 start',
);
/** one start drawn for setup to show, while each New game draws its own */
const bookSample = shallowRef<Opening | undefined>();
// a remembered start may name a book that is no longer in browser; it falls back to standard
watch(
  () => books.loaded,
  (loaded) => {
    const s = start.source.value;
    if (loaded && s.kind === 'book' && !books.usable.some((b) => b.id === s.id))
      start.loadStandard();
  },
  { immediate: true },
);
watch(
  [startBook, start.drawsEachGame, () => books.loaded],
  async ([id, each, loaded]) => {
    bookSample.value = undefined;
    if (each && !id) bookSample.value = randomChess960();
    if (!id || !loaded) return;
    try {
      const o = await books.randomOpening(id);
      if (startBook.value === id) bookSample.value = o;
    } catch {
      // New game draws again and names the error then
    }
  },
  { immediate: true },
);

// setup shows the start on the board, and a first drag plays from it
watch(
  [start.opening, bookSample, start.rules],
  ([o, sample, rules]) => {
    play.setStart(o ?? sample ?? undefined, rules);
  },
  { immediate: true },
);

function onEditSquare(key: Key, remove: boolean): void {
  start.press(key, editTool.value, remove);
}

function computeSideSummary(c: Color, includeLimit: boolean): string[] {
  const p = play.players[c];
  if (p.kind !== 'engine') return [];
  const opts = engines.inspections.get(p.id)?.options ?? [];
  return summarizeOverrides(
    opts,
    play.sideConfig[c].options,
    includeLimit ? play.sideConfig[c].limit : '',
  );
}

const sideSummaries = computed<Record<Color, { full: string[]; noLimit: string[] }>>(() => ({
  white: {
    full: computeSideSummary('white', true),
    noLimit: computeSideSummary('white', false),
  },
  black: {
    full: computeSideSummary('black', true),
    noLimit: computeSideSummary('black', false),
  },
}));

function barSummary(c: Color): string[] {
  const includeLimit = times[c] !== null || !play.sideConfig[c].limit;
  return includeLimit ? sideSummaries.value[c].full : sideSummaries.value[c].noLimit;
}

function updateSideOption(name: string, value: OptionValue | undefined): void {
  const c = editingSide.value;
  if (!c) return;
  const next = { ...play.sideConfig[c].options };
  if (value === undefined) delete next[name];
  else next[name] = value;
  play.sideConfig[c].options = next;
}

function updateSideLimit(limit: string): void {
  const c = editingSide.value;
  if (!c) return;
  play.sideConfig[c].limit = limit;
}

// ── board and moves ─────────────────────────────────────────────────────────

/** the board's bottom side: a person's side when one plays, else White */
const orientation = ref<Color>('white');
watch(
  () => [play.players.white.kind, play.players.black.kind],
  () => {
    orientation.value =
      play.players.white.kind !== 'person' && play.players.black.kind === 'person'
        ? 'black'
        : 'white';
  },
);

const board = computed(() => {
  const g = game.value;
  const snap = g.positionAt(currentPly.value);
  // a drawn start is drawn at New game, so setup starts no game by a drag then; nor while the
  // start cannot be played
  const fromBook =
    startingBook.value ||
    (phase.value === 'setup' && (start.opening.value === null || startNote.value.bad));
  const mover = fromBook ? undefined : play.personToMove();
  return {
    fen: snap.fen,
    turn: snap.turn,
    dests: mover ? g.dests() : new Map<Key, Key[]>(),
    movable: mover,
    lastMove: snap.lastMove,
    check: snap.check,
  };
});

/** a pawn move to the last rank, waiting for the person to pick its piece */
const promoting = ref<{ orig: string; dest: string } | null>(null);
const PROMOTIONS = [
  { role: 'q', label: 'Queen', glyph: '♛' },
  { role: 'r', label: 'Rook', glyph: '♜' },
  { role: 'b', label: 'Bishop', glyph: '♝' },
  { role: 'n', label: 'Knight', glyph: '♞' },
];

watch(phase, (nextPhase) => {
  if (nextPhase !== 'playing' && nextPhase !== 'setup') promoting.value = null;
});

function onMove(orig: Key, dest: Key): void {
  if (game.value.isPromotion(orig, dest)) promoting.value = { orig, dest };
  else play.move(orig, dest);
}

function promote(role: string): void {
  const p = promoting.value;
  promoting.value = null;
  if (p) play.move(p.orig, p.dest, role);
}

function cancelPromotion(): void {
  promoting.value = null;
  // the board moved the pawn already; redrawing from the game puts it back
  play.redraw();
}

const blackFirst = computed(() => game.value.startFen.split(' ')[1] === 'b');
const firstNumber = computed(() => Number(game.value.startFen.split(' ')[5] ?? 1));
/** SAN per ply (`sans[1]` is ply 1's SAN), matching EvalGraph's indexing */
const sans = computed(() => ['', ...game.value.san]);
const gameEval = computed(() => {
  const g = game.value;
  const steps = g.fens.map((fen, i) => {
    const comment = i > 0 ? g.comments[i - 1] : undefined;
    return { fen, comments: comment ? [comment] : [] };
  });
  return extractGameEval(steps);
});

/** the moves as numbered pairs, each storing its 1-based ply index for board navigation */
const moveRows = computed(() => {
  const san = game.value.san;
  const rows: {
    n: number;
    wPly: number | null;
    white: string;
    bPly: number | null;
    black: string;
  }[] = [];
  let i = 0;
  if (blackFirst.value && san.length > 0) {
    rows.push({ n: firstNumber.value, wPly: null, white: '', bPly: 1, black: san[0] ?? '' });
    i = 1;
  }
  for (; i < san.length; i += 2) {
    rows.push({
      n: firstNumber.value + rows.length,
      wPly: i + 1,
      white: san[i] ?? '',
      bPly: i + 1 < san.length ? i + 2 : null,
      black: san[i + 1] ?? '',
    });
  }
  return rows;
});

function rowEvalText(wPly: number | null, bPly: number | null): string {
  const lastIdx = bPly ?? wPly;
  if (lastIdx === null) return '';
  const p = gameEval.value.points[lastIdx - 1];
  return p ? formatEval(p) : '';
}

const movesBox = ref<HTMLElement | null>(null);
watch([currentPly, () => game.value.san.length], async ([p]) => {
  await nextTick();
  const box = movesBox.value;
  if (!box) return;
  if (p === 0) {
    box.scrollTop = 0;
    return;
  }
  const el = box.querySelector<HTMLElement>(`[data-ply="${p}"]`);
  if (el) scrollChildIntoView(box, el);
});

// ── keys, layout and actions ────────────────────────────────────────────────

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && promoting.value !== null) {
    cancelPromotion();
    return;
  }
  if (e.key === 'Escape' && panel.value !== null) {
    panel.value = null;
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLTextAreaElement
  ) {
    return;
  }
  if (e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    orientation.value = opposite(orientation.value);
    return;
  }
  const last = game.value.san.length;
  if (last === 0) return;
  const to: Record<string, number> = {
    ArrowLeft: currentPly.value - 1,
    ArrowRight: currentPly.value + 1,
    Home: 0,
    End: last,
  };
  const nextPly = to[e.key];
  if (nextPly === undefined) return;
  e.preventDefault();
  play.goTo(nextPly);
}

let containerObserver: ResizeObserver | undefined;
let copyTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(() => {
  window.addEventListener('keydown', onKey);
  const el = containerRef.value;
  if (el) {
    isWide.value = el.clientWidth >= WIDE_BREAKPOINT;
    containerObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined) isWide.value = width >= WIDE_BREAKPOINT;
    });
    containerObserver.observe(el);
  }
});

onBeforeUnmount(() => {
  // leaving Play keeps its game paused here; usePlay has stopped its engines, not its clock
  keep();
  remembering = false;
  unmounted = true;
  releaseMemory?.();
  window.removeEventListener('pagehide', keep);
  document.removeEventListener('visibilitychange', keepWhenHidden);
  window.removeEventListener('keydown', onKey);
  containerObserver?.disconnect();
  clearTimeout(copyTimer);
});

function clockText(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}`;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const sides = computed(() => {
  const bottom = orientation.value;
  return { top: opposite(bottom), bottom };
});

/** starts a game, from a random opening of the chosen book */
async function newGame(): Promise<void> {
  if (startingBook.value || phase.value === 'starting' || startNote.value.bad) return;
  promoting.value = null;
  const book = start.drawsFrom.value;
  if (!book && start.drawsEachGame.value) {
    await play.start(randomChess960());
    return;
  }
  if (!book) {
    const o = start.opening.value;
    if (o === null) return;
    await play.start(o);
    return;
  }
  startingBook.value = true;
  let picked;
  try {
    picked = await books.randomOpening(book);
  } catch (e) {
    error.value = `No opening from ${book}: ${e instanceof Error ? e.message : String(e)}`;
    return;
  } finally {
    startingBook.value = false;
  }
  await play.start(picked);
}

function onTakeback(): void {
  promoting.value = null;
  play.takeback();
}

/** the copy button's label for a moment after a click */
const copyNote = ref('');
async function copyPgn(): Promise<void> {
  try {
    await navigator.clipboard.writeText(play.pgn());
    copyNote.value = 'Copied';
  } catch {
    // a browser may deny the clipboard; Download PGN still works there
    copyNote.value = 'Copy denied';
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copyNote.value = '';
  }, 1500);
}

function savePgn(): void {
  const url = URL.createObjectURL(new Blob([play.pgn()], { type: 'application/x-chess-pgn' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${names.value.white} vs ${names.value.black}.pgn`.replaceAll(/[^\w .+-]/g, '_');
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
</script>

<template>
  <div ref="containerRef" class="@container relative">
    <div
      class="grid items-start gap-3.5 @[700px]:grid-cols-[minmax(320px,440px)_minmax(270px,1fr)]"
      :class="
        (editingSide && editingEngine) || panel === 'start'
          ? '@[1120px]:grid-cols-[minmax(0,540px)_minmax(300px,380px)_minmax(300px,400px)]'
          : '@[1120px]:grid-cols-[minmax(0,560px)_minmax(320px,440px)]'
      "
    >
      <!-- ── board ─────────────────────────────────────────────────────── -->
      <div class="min-w-0">
        <div
          v-if="editingStart"
          class="mb-1.5 flex items-center justify-between gap-2 rounded-md border border-accent-line bg-chosen px-2.5 py-1 text-small text-accent"
        >
          <span class="truncate">Editing the start</span>
          <button type="button" class="btn-sm h-6" @click="panel = null">Done</button>
        </div>
        <div
          v-else-if="start.drawsEachGame.value && phase === 'setup'"
          class="mb-1.5 flex items-center gap-2 rounded-md border border-line bg-panel2 px-2.5 py-1 text-small text-dim"
        >
          <span class="tag tone-dim shrink-0">Sample</span>
          <span class="truncate">{{ sampleNote }}</span>
        </div>
        <template v-for="where in ['top', 'bottom'] as const" :key="where">
          <div v-if="where === 'bottom'" class="relative">
            <Board
              v-if="editingStart"
              :fen="start.setup.value.board"
              :orientation="orientation"
              :turn="start.setup.value.turn"
              :check="false"
              :edit="editTool === 'drag' ? 'drag' : 'click'"
              class="rounded-sm outline-2 outline-offset-2 outline-accent"
              @edited="start.dragged"
              @square="onEditSquare"
            />
            <Board
              v-else
              :fen="board.fen"
              :orientation="orientation"
              :turn="board.turn"
              :dests="board.dests"
              :movable="board.movable"
              :last-move="board.lastMove"
              :check="board.check"
              @move="onMove"
            />
            <div
              v-if="promoting"
              class="absolute inset-0 z-10 flex items-center justify-center bg-black/50"
              @click.self="cancelPromotion"
            >
              <div class="flex gap-1 rounded-md border border-line bg-panel p-2">
                <button
                  v-for="p in PROMOTIONS"
                  :key="p.role"
                  type="button"
                  :aria-label="`Promote to ${p.label}`"
                  class="size-14 rounded bg-panel2 text-glyph hover:bg-active"
                  @click="promote(p.role)"
                >
                  {{ p.glyph }}
                </button>
              </div>
            </div>
          </div>
          <div
            class="my-1.5 flex items-center justify-between gap-2 rounded-md border bg-panel2 px-2.5 py-1.5 first:mt-0"
            :class="
              phase === 'playing' && game.turn === sides[where] ? 'border-accent' : 'border-line'
            "
          >
            <span class="flex min-w-0 items-center gap-1.5">
              <span
                class="inline-block size-2.5 shrink-0 rounded-full border border-dim"
                :class="sides[where] === 'white' ? 'bg-white' : 'bg-black'"
              />
              <span class="truncate">{{ names[sides[where]] }}</span>
              <span
                v-if="barSummary(sides[where]).length > 0"
                class="num truncate text-small text-dim"
              >
                {{ barSummary(sides[where]).slice(0, 2).join(' · ') }}
              </span>
            </span>
            <span v-if="times[sides[where]] !== null" class="num shrink-0 text-stat">
              {{ clockText(times[sides[where]]) }}
            </span>
            <span v-else-if="play.sideConfig[sides[where]].limit" class="tag tone-dim shrink-0">
              {{ play.sideConfig[sides[where]].limit }}
            </span>
          </div>
        </template>

        <div v-if="gameEval.hasEval || gameEval.hasTime" class="mt-3">
          <EvalGraph
            :game-eval="gameEval"
            :ply="currentPly"
            :sans="sans"
            :first-move="firstNumber"
            :black-first="blackFirst"
            @select="play.goTo"
          />
        </div>
      </div>

      <!-- ── controls, thinking and moves; narrow, the Start panel in their place ── -->
      <div v-if="!isWide && panel === 'start'" class="min-w-0">
        <StartPanel
          v-model:tool="editTool"
          :start="start"
          :engine-side="engineSide"
          :locked="locked"
          :lacks960="lacks960"
          @inspect960="inspect960"
          @close="panel = null"
        />
      </div>
      <div v-else class="min-w-0">
        <Panel title="Game">
          <div
            class="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 px-3 py-2.5 text-dense"
          >
            <template
              v-for="row in [
                { color: 'white' as const, label: 'White' },
                { color: 'black' as const, label: 'Black' },
              ]"
              :key="row.color"
            >
              <span class="flex h-7 items-center text-dim">{{ row.label }}</span>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <PlaySidePicker
                    :model-value="sideChoice(row.color)"
                    :engines="engineIds"
                    :disabled="locked"
                    :label="row.label"
                    @update:model-value="setSideChoice(row.color, $event)"
                  />
                  <button
                    v-if="play.players[row.color].kind === 'engine'"
                    type="button"
                    class="btn-sm h-7 shrink-0"
                    :class="
                      editingSide === row.color
                        ? 'border-accent bg-chosen text-text'
                        : sideSummaries[row.color].full.length > 0
                          ? 'border-accent-line text-accent'
                          : ''
                    "
                    :title="`Edit ${row.label} UCI options and search limit`"
                    @click="toggleEdit(row.color)"
                  >
                    <SlidersHorizontal :size="12" />
                    Edit
                    <span
                      v-if="sideSummaries[row.color].full.length > 0"
                      class="num rounded bg-chosen px-1 text-label text-accent"
                    >
                      {{ sideSummaries[row.color].full.length }}
                    </span>
                  </button>
                </div>
                <div
                  v-if="sideSummaries[row.color].full.length > 0"
                  class="num mt-0.5 truncate text-small text-dim"
                >
                  {{ sideSummaries[row.color].full.join(' · ') }}
                </div>
              </div>
            </template>

            <span class="flex h-7 items-center text-dim">Start</span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  class="field-sm min-w-0 flex-1 truncate text-left disabled:cursor-not-allowed disabled:opacity-65"
                  :disabled="locked"
                  :title="start.summary.value.text"
                  @click="panel = panel === 'start' ? null : 'start'"
                >
                  {{ start.summary.value.text }}
                </button>
                <button
                  type="button"
                  class="btn-sm h-7 shrink-0"
                  :class="
                    panel === 'start'
                      ? 'border-accent bg-chosen text-text'
                      : start.summary.value.changed
                        ? 'border-accent-line text-accent'
                        : ''
                  "
                  :disabled="locked"
                  title="Edit the start: odds, Chess960, a book, an opening or any position"
                  @click="panel = panel === 'start' ? null : 'start'"
                >
                  <SlidersHorizontal :size="12" />
                  Edit
                </button>
              </div>
              <div
                v-if="startNote.text"
                class="num mt-0.5 truncate text-small"
                :class="startNote.bad ? 'text-bad' : 'text-dim'"
                :title="startNote.text"
              >
                {{ startNote.text }}
              </div>
            </div>

            <span class="flex h-7 items-center text-dim">Time</span>
            <div class="min-w-0">
              <select
                v-model="timeSelectValue"
                class="field-sm num w-full"
                aria-label="Time"
                :disabled="locked"
              >
                <option value="">No clock</option>
                <option v-for="t in TIME_CONTROLS" :key="t.label" :value="t.label">
                  {{ t.label }}
                </option>
                <option v-for="c in settings.controls" :key="c" :value="c">{{ c }}</option>
                <option :value="CUSTOM_VALUE">Custom…</option>
              </select>
              <div v-if="addingControl" class="mt-1.5 flex flex-wrap items-center gap-1.5">
                <input
                  v-model="customControlText"
                  type="text"
                  aria-label="Custom time control"
                  placeholder="5+0.05, 5m+3, 1s/move, depth 12"
                  class="field-sm num min-w-0 flex-1"
                  :class="
                    customControlText.trim() && !customControlParsed
                      ? 'border-bad-line focus:border-bad-line'
                      : ''
                  "
                  @keydown.enter="keepCustomControl"
                />
                <button
                  type="button"
                  class="btn-sm h-7"
                  :disabled="!customControlParsed"
                  @click="keepCustomControl"
                >
                  Save
                </button>
                <button type="button" class="btn-sm h-7" @click="addingControl = false">
                  Cancel
                </button>
                <div
                  v-if="customControlText.trim()"
                  class="w-full text-small"
                  :class="customControlParsed ? 'text-dim' : 'text-bad'"
                >
                  {{
                    customControlParsed
                      ? describeControl(customControlParsed)
                      : 'Invalid time control'
                  }}
                </div>
              </div>
            </div>
          </div>

          <div class="flex flex-wrap gap-1.5 border-t border-row px-3 py-2">
            <button
              :class="phase === 'setup' ? 'btn-primary' : 'btn'"
              :disabled="phase === 'starting' || startingBook || startNote.bad"
              :title="startNote.bad ? startNote.text : ''"
              @click="newGame"
            >
              New game
            </button>
            <button class="btn" :disabled="!canTakeback" @click="onTakeback">Takeback</button>
            <button class="btn" :disabled="!canResign" @click="play.resign()">Resign</button>
            <button
              class="btn"
              :disabled="phase !== 'playing' && phase !== 'starting'"
              @click="play.abort()"
            >
              Abort
            </button>
            <button class="btn" title="Flip board (F)" @click="orientation = opposite(orientation)">
              Flip
            </button>
            <button class="btn" :disabled="game.san.length === 0" @click="copyPgn">
              {{ copyNote || 'Copy PGN' }}
            </button>
            <button class="btn" :disabled="game.san.length === 0" @click="savePgn">
              Download PGN
            </button>
          </div>
          <div
            v-if="openingLabel && phase !== 'setup'"
            class="num border-t border-row px-3 py-1.5 text-dense text-dim"
          >
            from {{ openingLabel }}
          </div>
          <div v-if="otherTab" class="border-t border-row px-3 py-2 text-small text-dim">
            Play is open in another tab, which keeps its game; this tab keeps nothing
          </div>
          <div v-if="error" class="border-t border-row px-3 py-2 text-bad">{{ error }}</div>
          <div v-if="phase === 'starting'" class="border-t border-row px-3 py-2 text-dim">
            Starting and warming up engines…
          </div>
          <div v-else-if="phase === 'over'" class="border-t border-row px-3 py-2">
            <span class="num mr-2 font-semibold">{{ game.outcome?.result ?? '*' }}</span>
            <span class="text-dim">{{ game.outcome?.reason ?? 'aborted' }}</span>
            <RouterLink v-if="saved" :to="`/games/${PLAYED}`" class="ml-2 text-dense text-accent">
              Open in Games
            </RouterLink>
            <button v-else-if="game.san.length > 0" class="btn ml-2" @click="play.save()">
              Save to Games
            </button>
          </div>
        </Panel>

        <Panel
          v-for="c in (['white', 'black'] as const).filter(
            (x) => play.players[x].kind === 'engine',
          )"
          :key="c"
          :title="names[c]"
          :note="play.sideConfig[c].limit ? `${c} · ${play.sideConfig[c].limit}` : c"
        >
          <div class="num px-3 py-2 text-dense">
            <template v-if="thinking[c]">
              <div>
                depth {{ thinking[c]?.depth }} ·
                <span class="text-text">{{ thinking[c]?.score }}</span> ·
                {{ thousands(thinking[c]?.nodes ?? 0) }}n ·
                {{ thousands(thinking[c]?.nps ?? 0) }}n/s
              </div>
              <div class="mt-0.5 truncate text-dim">{{ thinking[c]?.line.join(' ') }}</div>
            </template>
            <span v-else class="text-faint">Waiting for search</span>
          </div>
        </Panel>

        <section class="mb-3 rounded-md border border-line bg-panel">
          <div
            class="flex items-center justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3 py-1.5"
          >
            <h2 class="subhead flex items-baseline gap-2">
              Moves
              <span v-if="!viewingLive" class="text-small font-normal text-warn">
                ply {{ currentPly }} of {{ game.san.length }}
              </span>
            </h2>
            <div v-if="game.san.length > 0" class="flex items-center gap-1">
              <button
                type="button"
                class="btn-sm h-6 px-1.5"
                :disabled="currentPly === 0"
                title="Start (Home)"
                aria-label="Start"
                @click="play.goTo(0)"
              >
                <ChevronFirst :size="13" />
              </button>
              <button
                type="button"
                class="btn-sm h-6 px-1.5"
                :disabled="currentPly === 0"
                title="Previous (←)"
                aria-label="Previous move"
                @click="play.goTo(currentPly - 1)"
              >
                <ChevronLeft :size="13" />
              </button>
              <button
                type="button"
                class="btn-sm h-6 px-1.5"
                :disabled="viewingLive"
                title="Next (→)"
                aria-label="Next move"
                @click="play.goTo(currentPly + 1)"
              >
                <ChevronRight :size="13" />
              </button>
              <button
                type="button"
                class="btn-sm h-6 px-1.5"
                :disabled="viewingLive"
                title="Live (End)"
                aria-label="Live position"
                @click="play.goTo(game.san.length)"
              >
                <ChevronLast :size="13" />
              </button>
            </div>
          </div>
          <div
            v-if="opening"
            class="flex items-baseline gap-2 border-b border-row bg-panel2 px-3 py-1.5 text-small"
          >
            <span v-if="opening.eco" class="tag tone-accent">{{ opening.eco }}</span>
            <span class="truncate text-text" :title="opening.name">{{ opening.name }}</span>
          </div>
          <div ref="movesBox" class="num max-h-60 overflow-auto px-3 py-2 text-dense">
            <div
              v-for="r in moveRows"
              :key="r.n"
              class="grid grid-cols-[2.2rem_5.2rem_5.2rem_1fr] items-baseline"
            >
              <span class="text-faint">{{ r.n }}.</span>
              <button
                v-if="r.wPly !== null"
                :data-ply="r.wPly"
                type="button"
                class="w-fit rounded px-1 text-left hover:bg-active"
                :class="r.wPly === currentPly ? 'bg-accent-line font-semibold text-text' : ''"
                @click="play.goTo(r.wPly)"
              >
                {{ r.white }}
              </button>
              <span v-else class="px-1 text-faint">…</span>
              <button
                v-if="r.bPly !== null"
                :data-ply="r.bPly"
                type="button"
                class="w-fit rounded px-1 text-left hover:bg-active"
                :class="r.bPly === currentPly ? 'bg-accent-line font-semibold text-text' : ''"
                @click="play.goTo(r.bPly)"
              >
                {{ r.black }}
              </button>
              <span v-else />
              <span class="text-right text-label text-faint">
                {{ rowEvalText(r.wPly, r.bPly) }}
              </span>
            </div>
            <span v-if="moveRows.length === 0" class="text-faint">No moves</span>
          </div>
        </section>
      </div>

      <!-- ── start panel and edit panel, wide ──────────────────────────── -->
      <div v-if="isWide && panel === 'start'" class="min-w-0">
        <StartPanel
          v-model:tool="editTool"
          class="max-h-[calc(100dvh-2rem)]"
          :start="start"
          :engine-side="engineSide"
          :locked="locked"
          :lacks960="lacks960"
          @inspect960="inspect960"
          @close="panel = null"
        />
      </div>
      <div v-if="isWide && editingSide && editingEngine" class="min-w-0">
        <EngineOptionsPanel
          class="max-h-[calc(100dvh-2rem)]"
          :engine="editingEngine"
          :color="editingSide"
          :config="play.sideConfig[editingSide]"
          :game-control="play.controlLabel.value"
          :locked="locked"
          @close="panel = null"
          @update-option="updateSideOption"
          @update-limit="updateSideLimit"
          @reset="play.resetSideConfig(editingSide)"
          @save-default="play.saveSideAsDefault(editingSide)"
        />
      </div>
    </div>

    <!-- ── edit drawer, narrow ───────────────────────────────────────── -->
    <div
      v-if="!isWide && editingSide && editingEngine"
      class="fixed inset-0 z-40 flex justify-end bg-black/50"
      @click.self="panel = null"
    >
      <EngineOptionsPanel
        class="h-full w-[360px] max-w-[92vw] rounded-none border-y-0 border-r-0"
        :engine="editingEngine"
        :color="editingSide"
        :config="play.sideConfig[editingSide]"
        :game-control="play.controlLabel.value"
        :locked="locked"
        @close="panel = null"
        @update-option="updateSideOption"
        @update-limit="updateSideLimit"
        @reset="play.resetSideConfig(editingSide)"
        @save-default="play.saveSideAsDefault(editingSide)"
      />
    </div>
  </div>
</template>
