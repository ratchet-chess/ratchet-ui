<script setup lang="ts">
/**
 * Play's Start panel: loads a start (standard, odds, Chess960, a book or a named opening) into one
 * editor, whose board is Play's main board. Here are the palette, the side to move, the castling
 * rights and the FEN.
 */
import { Search, X } from '@lucide/vue';
import type { Color, Role } from 'chessops/types';
import { computed, ref, watch } from 'vue';
import Segmented from '../../components/Segmented.vue';
import type { BookSearch } from '../../books/opening.ts';
import { searchOpenings } from '../../chess/openings.ts';
import { CHESS960_STARTS } from '../../chess/chess960.ts';
import type { Rules } from '../../chess/game.ts';
import type { Lacks960 } from '../../engine/cache.ts';
import {
  ODDS,
  canCastle,
  fenOf,
  hasCastle,
  material,
  withCastle,
  type CastleSide,
  type OddsId,
} from '../../chess/start.ts';
import { balanceText, type EditTool, type useStart } from '../../play/useStart.ts';
import { useBooks, type UsableBook } from '../../stores/books.ts';

const props = defineProps<{
  start: ReturnType<typeof useStart>;
  /** the side an engine plays, which odds default to giving */
  engineSide: Color;
  locked: boolean;
  /** the engines a Chess960 game cannot start with, and why */
  lacks960: readonly { id: string; why: Lacks960 }[];
}>();
const tool = defineModel<EditTool>('tool', { required: true });
const emit = defineEmits<{ close: []; inspect960: [] }>();

const books = useBooks();
const s = props.start;

type View = 'standard' | 'odds' | 'chess960' | 'book' | 'opening';
const LOADERS: { view: View; label: string }[] = [
  { view: 'standard', label: 'Standard' },
  { view: 'odds', label: 'Odds' },
  { view: 'chess960', label: 'Chess960' },
  { view: 'book', label: 'Book' },
  { view: 'opening', label: 'Opening' },
];
const CHIP_ON = 'border-accent bg-chosen text-text';
const CHIP_OFF = 'border-line bg-panel2 text-dim hover:text-text';
const TOOL_ON = 'border-accent ring-1 ring-accent';
const TOOL_TEXT = 'rounded border bg-panel2 text-small text-dim hover:text-text';
const SIDES = [
  { value: 'white', label: 'White' },
  { value: 'black', label: 'Black' },
] as const;

const viewOf = (): View | null => {
  const k = s.source.value.kind;
  return k === 'position' ? null : k;
};
/** the loader whose choices show; an opening's search shows before one is picked */
const view = ref<View | null>(viewOf());
watch(
  () => s.source.value.kind,
  () => {
    if (s.source.value.kind !== 'position') view.value = viewOf();
  },
);

const lastOdds = ref<OddsId>('pawn');
const lastGiver = ref<Color>(props.engineSide);
function pickLoader(v: View): void {
  view.value = v;
  if (v === 'standard') s.loadStandard();
  else if (v === 'odds') s.loadOdds(lastOdds.value, lastGiver.value);
  else if (v === 'chess960') s.loadChess960(c960Each.value ? undefined : c960N.value);
  else if (v === 'book') {
    const first = books.usable[0];
    if (s.source.value.kind !== 'book' && first) chooseBook(first);
  }
}
function pickOdds(id: OddsId): void {
  lastOdds.value = id;
  s.loadOdds(id, lastGiver.value);
}
function pickGiver(c: Color): void {
  lastGiver.value = c;
  s.loadOdds(lastOdds.value, c);
}
const oddsOn = computed(() => {
  const src = s.source.value;
  return src.kind === 'odds' ? src : null;
});

const c960On = computed(() => {
  const src = s.source.value;
  return src.kind === 'chess960' ? src : null;
});
/** whether each New game draws its own Chess960 start, and the start's number when not */
const c960Each = ref(c960On.value ? c960On.value.n === undefined : true);
const c960N = ref(c960On.value?.n ?? 518);
function setC960Each(each: boolean): void {
  c960Each.value = each;
  s.loadChess960(each ? undefined : c960N.value);
}
function setC960N(n: number): void {
  if (!Number.isInteger(n) || n < 0 || n >= CHESS960_STARTS) return;
  c960N.value = n;
  s.loadChess960(n);
}
const randomC960 = () => setC960N(Math.floor(Math.random() * CHESS960_STARTS));
const failed960 = computed(() => props.lacks960.filter((x) => x.why === 'fail').map((x) => x.id));
const unchecked960 = computed(() => props.lacks960.filter((x) => x.why !== 'fail'));

const bookFilter = ref('');
const bookList = computed(() => {
  const q = bookFilter.value.trim().toLowerCase();
  return books.usable.filter((b) => !q || b.id.toLowerCase().includes(q));
});
const bookOn = computed(() => (s.source.value.kind === 'book' ? s.source.value.id : ''));
const RULES_OPTIONS = [
  { value: 'standard', label: 'Chess' },
  { value: 'chess960', label: 'Chess960' },
] as const;
/** how the book's openings read; a change draws from the book again, under the new rules */
const bookRules = ref<Rules>(s.source.value.kind === 'book' ? s.source.value.rules : 'standard');
function setBookRules(rules: Rules): void {
  bookRules.value = rules;
  if (bookOn.value) s.loadBook(bookOn.value, rules);
}
/** draws from a book; one that only Chess960 plays turns the Rules to Chess960 */
function chooseBook(b: UsableBook): void {
  if (b.chess960) bookRules.value = 'chess960';
  s.loadBook(b.id, bookRules.value);
}
/** the chosen book, when its openings can be searched by their moves */
const pgnOn = computed(() => books.usable.find((b) => b.id === bookOn.value && b.format === 'pgn'));
const pickOn = computed(() =>
  s.source.value.kind === 'book' ? (s.source.value.pick?.index ?? -1) : -1,
);

const BOOK_MODES = [
  { value: 'random', label: 'Random each game' },
  { value: 'pick', label: 'Pick one' },
] as const;
const bookMode = ref<'random' | 'pick'>(pickOn.value >= 0 ? 'pick' : 'random');
function setBookMode(mode: 'random' | 'pick'): void {
  bookMode.value = mode;
  if (mode === 'random' && bookOn.value) s.loadBook(bookOn.value, bookRules.value);
}

const BOOK_ROWS = 60;
/** opens on the picked opening, by its number, so it shows chosen */
const lineQuery = ref(pickOn.value >= 0 ? `#${pickOn.value + 1}` : '');
const lines = ref<BookSearch | null>(null);
const linesError = ref('');
const searching = ref(false);
/** each search's number; a search that is no longer the latest stops */
let searchRun = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  [bookOn, lineQuery, bookMode, bookRules],
  ([book, , , rules], [before, , , rulesBefore]) => {
    clearTimeout(searchTimer);
    const run = ++searchRun;
    // one book's hits are never picked under another's name, nor under other rules
    if (book !== before || rules !== rulesBefore) lines.value = null;
    searching.value = false;
    const id = pgnOn.value?.id;
    if (!id || bookMode.value !== 'pick') return;
    searching.value = true;
    searchTimer = setTimeout(() => {
      books
        .search(id, lineQuery.value, BOOK_ROWS, bookRules.value, () => run !== searchRun)
        .then((found) => {
          if (run !== searchRun || !found) return;
          lines.value = found;
          linesError.value = '';
        })
        .catch((e: unknown) => {
          if (run !== searchRun) return;
          lines.value = null;
          linesError.value = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          if (run === searchRun) searching.value = false;
        });
    }, 200);
  },
  { immediate: true },
);

const OPENING_ROWS = 60;
const openingQuery = ref('');
const openingRows = computed(() => searchOpenings(openingQuery.value, OPENING_ROWS + 1));
const openingOn = computed(() =>
  s.source.value.kind === 'opening' ? s.source.value.opening.epd : '',
);

// ── the editor ──────────────────────────────────────────────────────────────

const ROLES: Role[] = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
const ROLE_NAMES: Record<Role, string> = {
  king: 'king',
  queen: 'queen',
  rook: 'rook',
  bishop: 'bishop',
  knight: 'knight',
  pawn: 'pawn',
};
const editable = computed(() => !s.drawsEachGame.value);

const CASTLES: { color: Color; side: CastleSide; label: string }[] = [
  { color: 'white', side: 'h', label: 'White O-O' },
  { color: 'white', side: 'a', label: 'White O-O-O' },
  { color: 'black', side: 'h', label: 'Black O-O' },
  { color: 'black', side: 'a', label: 'Black O-O-O' },
];
const castles = computed(() =>
  CASTLES.map((c) => ({
    ...c,
    allowed: canCastle(s.setup.value, c.color, c.side),
    on: hasCastle(s.setup.value, c.color, c.side),
  })),
);
const castleNeeds = computed(() =>
  s.setup.value.rules === 'chess960'
    ? 'Needs the king on its back rank and a rook on that side'
    : 'Needs the king and that rook on their starting squares',
);
function setCastle(color: Color, side: CastleSide, on: boolean): void {
  s.edit(withCastle(s.setup.value, color, side, on));
}
function setTurn(c: Color): void {
  s.edit({ ...s.setup.value, turn: c });
}

const fen = computed(() => fenOf(s.setup.value));
const fenDraft = ref(fen.value);
const fenError = ref('');
watch(fen, (f) => {
  fenDraft.value = f;
  fenError.value = '';
});
function pasteFen(): void {
  const text = fenDraft.value.trim();
  if (!text || text === fen.value) return;
  fenError.value = s.paste(text);
}
const copyNote = ref('');
async function copyFen(): Promise<void> {
  try {
    await navigator.clipboard.writeText(fen.value);
    copyNote.value = 'Copied';
  } catch {
    copyNote.value = 'Copy denied';
  }
  setTimeout(() => {
    copyNote.value = '';
  }, 1500);
}

const materialText = computed(() => {
  const m = material(s.setup.value.board);
  return `White ${m.white} · Black ${m.black}`;
});
const balance = computed(() => balanceText(s.setup.value));
</script>

<template>
  <section class="flex flex-col overflow-hidden rounded-md border border-accent-line bg-panel">
    <header
      class="flex items-center justify-between gap-2 rounded-t-md border-b border-line bg-panel2 px-3 py-1.5"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span class="text-small font-semibold text-text">Start</span>
        <span v-if="locked" class="tag tone-warn">Read-only</span>
      </div>
      <button
        type="button"
        class="btn-sm h-6 px-1.5"
        title="Close start"
        aria-label="Close start"
        @click="emit('close')"
      >
        <X :size="13" />
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-auto">
      <fieldset :disabled="locked" class="min-w-0">
        <!-- ── loaders ──────────────────────────────────────────────────── -->
        <div class="border-b border-row px-3 py-2.5">
          <div class="subhead mb-1.5">Load</div>
          <div class="flex flex-wrap gap-1">
            <button
              v-for="l in LOADERS"
              :key="l.view"
              type="button"
              class="rounded border px-1.5 py-0.5 text-small"
              :class="view === l.view ? CHIP_ON : CHIP_OFF"
              @click="pickLoader(l.view)"
            >
              {{ l.label }}
            </button>
          </div>

          <template v-if="view === 'odds'">
            <div class="mt-2 flex flex-wrap gap-1">
              <button
                v-for="o in ODDS"
                :key="o.id"
                type="button"
                class="rounded border px-1.5 py-0.5 text-small"
                :class="oddsOn?.odds === o.id ? CHIP_ON : CHIP_OFF"
                :title="`Takes off ${o.note}`"
                @click="pickOdds(o.id)"
              >
                {{ o.label }}
              </button>
            </div>
            <div class="mt-2 flex items-center gap-2 text-small text-dim">
              Given by
              <Segmented
                size="sm"
                :options="SIDES"
                :model-value="oddsOn?.giver ?? lastGiver"
                @update:model-value="pickGiver"
              />
            </div>
          </template>

          <template v-else-if="view === 'chess960'">
            <label class="mt-2 flex items-center gap-1.5 text-dense">
              <input
                type="checkbox"
                class="accent-accent"
                :checked="c960Each"
                @change="setC960Each(($event.target as HTMLInputElement).checked)"
              />
              New start each game
            </label>
            <div class="mt-1.5 flex items-center gap-1.5 text-small text-dim">
              Number
              <input
                type="number"
                class="field-sm num w-20 text-right"
                min="0"
                :max="CHESS960_STARTS - 1"
                aria-label="Chess960 start number"
                :value="c960On?.n ?? c960N"
                :disabled="c960Each"
                @change="setC960N(Number(($event.target as HTMLInputElement).value))"
              />
              <button type="button" class="btn-sm h-7" :disabled="c960Each" @click="randomC960">
                Random
              </button>
            </div>
          </template>

          <template v-else-if="view === 'book'">
            <div v-if="books.usable.length === 0" class="mt-2 text-small text-dim">
              No books in browser — add in
              <RouterLink to="/books" class="text-accent hover:underline">Books</RouterLink>
            </div>
            <template v-else>
              <input
                v-model="bookFilter"
                type="text"
                class="field-sm mt-2 w-full"
                :placeholder="`Filter ${books.usable.length} books`"
                aria-label="Filter books"
              />
              <div class="mt-1.5 max-h-36 overflow-auto rounded-md border border-line">
                <button
                  v-for="b in bookList"
                  :key="b.id"
                  type="button"
                  class="row num block w-full truncate px-2 py-1 text-left text-dense"
                  :class="bookOn === b.id ? 'bg-chosen' : ''"
                  :title="b.id"
                  @click="chooseBook(b)"
                >
                  {{ b.id }}
                </button>
                <div v-if="bookList.length === 0" class="px-2 py-1 text-dense text-faint">
                  No match
                </div>
              </div>
              <div class="mt-2 flex items-center gap-2 text-small text-dim">
                Rules
                <Segmented
                  size="sm"
                  :options="RULES_OPTIONS"
                  :model-value="bookRules"
                  @update:model-value="setBookRules"
                />
              </div>
              <template v-if="pgnOn">
                <Segmented
                  class="mt-2"
                  size="sm"
                  :options="BOOK_MODES"
                  :model-value="bookMode"
                  @update:model-value="setBookMode"
                />
                <template v-if="bookMode === 'pick'">
                  <input
                    v-model="lineQuery"
                    type="text"
                    class="field-sm num mt-2 w-full"
                    placeholder="Moves, such as d4 Nf6 c4, or #1042"
                    aria-label="Search the book's openings"
                  />
                  <div class="mt-1.5 max-h-48 overflow-auto rounded-md border border-line">
                    <button
                      v-for="h in lines?.hits ?? []"
                      :key="h.index"
                      type="button"
                      class="row flex w-full items-baseline gap-2 px-2 py-1 text-left text-dense"
                      :class="pickOn === h.index ? 'bg-chosen' : ''"
                      :title="`#${h.index + 1} ${h.opening.label}`"
                      @click="s.pickBook(pgnOn.id, h, bookRules)"
                    >
                      <span class="num shrink-0 text-small text-faint">#{{ h.index + 1 }}</span>
                      <span class="num truncate">{{ h.opening.label }}</span>
                    </button>
                    <div v-if="linesError" class="px-2 py-1 text-dense text-bad">
                      {{ linesError }}
                    </div>
                    <div
                      v-else-if="searching && !lines?.hits.length"
                      class="px-2 py-1 text-dense text-faint"
                    >
                      Searching…
                    </div>
                    <div
                      v-else-if="lines && lines.hits.length === 0"
                      class="px-2 py-1 text-dense text-faint"
                    >
                      No line starts with these moves
                    </div>
                    <div v-else-if="lines?.more" class="px-2 py-1 text-small text-faint">
                      More match — type more moves to narrow
                    </div>
                  </div>
                </template>
              </template>
            </template>
          </template>

          <template v-else-if="view === 'opening'">
            <input
              v-model="openingQuery"
              type="text"
              class="field-sm mt-2 w-full"
              placeholder="Name or ECO, such as najdorf or B90-B99"
              aria-label="Search openings"
            />
            <div class="mt-1.5 max-h-48 overflow-auto rounded-md border border-line">
              <button
                v-for="o in openingRows.slice(0, OPENING_ROWS)"
                :key="o.epd"
                type="button"
                class="row flex w-full items-baseline gap-2 px-2 py-1 text-left text-dense"
                :class="openingOn === o.epd ? 'bg-chosen' : ''"
                :title="`${o.eco} ${o.name}`"
                @click="s.loadOpening(o)"
              >
                <span class="tag tone-accent shrink-0">{{ o.eco }}</span>
                <span class="truncate">{{ o.name }}</span>
              </button>
              <div v-if="openingRows.length === 0" class="px-2 py-1 text-dense text-faint">
                No match
              </div>
              <div
                v-else-if="openingRows.length > OPENING_ROWS"
                class="px-2 py-1 text-small text-faint"
              >
                More match — type more to narrow
              </div>
            </div>
          </template>
        </div>

        <div
          v-if="lacks960.length > 0"
          class="flex flex-col gap-1.5 border-b border-row bg-warn-bg px-3 py-2 text-small text-warn"
        >
          <div v-if="failed960.length > 0">
            <span class="num text-text">{{ failed960.join(', ') }}</span>
            {{ failed960.length === 1 ? 'has' : 'have' }} no verified Chess960 support. New game is
            blocked.
          </div>
          <div v-if="unchecked960.length > 0" class="flex flex-wrap items-center gap-2">
            <span>
              <span class="num text-text">{{ unchecked960.map((x) => x.id).join(', ') }}</span>
              not checked for Chess960. New game is blocked.
            </span>
            <button
              v-if="unchecked960.some((x) => x.why === 'unchecked')"
              type="button"
              class="btn-sm ml-auto"
              @click="emit('inspect960')"
            >
              <Search :size="12" /> Inspect
            </button>
            <span v-else class="ml-auto text-dim">Inspecting…</span>
          </div>
        </div>

        <!-- ── the editor ───────────────────────────────────────────────── -->
        <div v-if="!editable" class="px-3 py-2.5 text-dense text-dim">
          {{
            !s.drawsFrom.value
              ? 'Each New game draws a random Chess960 start.'
              : s.rules.value === 'chess960'
                ? 'Each New game draws a random opening from the book, read as a Chess960 start.'
                : 'Each New game draws a random opening from the book.'
          }}
        </div>
        <template v-else>
          <div class="border-b border-row px-3 py-2.5">
            <div class="subhead mb-1.5">Pieces</div>
            <div
              v-for="color in ['white', 'black'] as const"
              :key="color"
              class="mb-1 grid grid-cols-8 gap-1 last:mb-0"
            >
              <button
                v-for="role in ROLES"
                :key="role"
                type="button"
                class="cg-wrap relative aspect-square w-full rounded border bg-square"
                :class="tool === `${color} ${role}` ? TOOL_ON : 'border-line'"
                :title="`Place a ${color} ${ROLE_NAMES[role]}`"
                :aria-label="`Place a ${color} ${ROLE_NAMES[role]}`"
                @click="tool = `${color} ${role}`"
              >
                <!-- chessground places a piece by transform on its board; here it fills its button -->
                <piece :class="`${role} ${color}`" style="inset: 0; width: 100%; height: 100%" />
              </button>
              <template v-if="color === 'white'">
                <button
                  type="button"
                  :class="[TOOL_TEXT, tool === 'drag' ? TOOL_ON : 'border-line']"
                  title="Drag pieces; drop one off the board to remove it"
                  @click="tool = 'drag'"
                >
                  Move
                </button>
                <button
                  type="button"
                  :class="[TOOL_TEXT, tool === 'erase' ? TOOL_ON : 'border-line']"
                  title="Remove the piece on a pressed square"
                  @click="tool = 'erase'"
                >
                  Erase
                </button>
              </template>
              <button
                v-else
                type="button"
                class="col-span-2 border-line"
                :class="TOOL_TEXT"
                title="Remove every piece"
                @click="s.clear()"
              >
                Clear
              </button>
            </div>
            <div class="mt-1 text-small text-dim">Right-click a square to remove its piece.</div>
          </div>

          <div
            class="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-3 py-2.5 text-dense"
          >
            <span class="flex h-7 items-center text-dim">To move</span>
            <Segmented
              size="sm"
              class="self-center"
              :options="SIDES"
              :model-value="s.setup.value.turn"
              @update:model-value="setTurn"
            />

            <span class="pt-0.5 text-dim">Castling</span>
            <div class="grid grid-cols-2 gap-x-3 gap-y-0.5">
              <label
                v-for="c in castles"
                :key="c.label"
                class="flex items-center gap-1.5"
                :class="c.allowed ? '' : 'text-faint'"
                :title="c.allowed ? '' : castleNeeds"
              >
                <input
                  type="checkbox"
                  class="accent-accent"
                  :checked="c.on"
                  :disabled="!c.allowed"
                  @change="setCastle(c.color, c.side, ($event.target as HTMLInputElement).checked)"
                />
                {{ c.label }}
              </label>
            </div>

            <span class="text-dim">Material</span>
            <span class="num">
              {{ materialText }}
              <span v-if="balance" class="text-dim">({{ balance }})</span>
            </span>

            <span class="flex h-7 items-center text-dim">FEN</span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <input
                  v-model="fenDraft"
                  type="text"
                  aria-label="FEN"
                  spellcheck="false"
                  class="field-sm mono min-w-0 flex-1 text-small"
                  :class="fenError || s.error.value ? 'border-bad-line focus:border-bad-line' : ''"
                  @change="pasteFen"
                  @keydown.enter="pasteFen"
                />
                <button type="button" class="btn-sm h-7 shrink-0" @click="copyFen">
                  {{ copyNote || 'Copy' }}
                </button>
              </div>
              <div v-if="fenError" class="mt-1 text-small text-bad">
                Invalid FEN: {{ fenError }}
              </div>
              <div v-else-if="s.error.value" class="mt-1 text-small text-bad">
                Invalid position: {{ s.error.value }}
              </div>
            </div>
          </div>
        </template>
      </fieldset>
    </div>

    <footer class="flex items-center justify-between gap-2 border-t border-line bg-panel px-3 py-2">
      <button
        type="button"
        class="btn-sm"
        :disabled="locked || s.source.value.kind === 'standard'"
        @click="pickLoader('standard')"
      >
        Reset
      </button>
      <button type="button" class="btn-primary py-1" @click="emit('close')">Done</button>
    </footer>
  </section>
</template>
