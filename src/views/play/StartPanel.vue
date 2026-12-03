<script setup lang="ts">
/**
 * Play's Start panel: loads a start (standard, odds, a book or a named opening) into one editor,
 * whose board is Play's main board. Here are the palette, the side to move, the castling rights
 * and the FEN.
 */
import { X } from '@lucide/vue';
import type { Color, Role } from 'chessops/types';
import { computed, ref, watch } from 'vue';
import Segmented from '../../components/Segmented.vue';
import type { BookSearch } from '../../books/opening.ts';
import { searchOpenings } from '../../chess/openings.ts';
import {
  ODDS,
  allowedCastling,
  fenOf,
  material,
  withCastling,
  type OddsId,
} from '../../chess/start.ts';
import { balanceText, type EditTool, type useStart } from '../../play/useStart.ts';
import { useBooks } from '../../stores/books.ts';

const props = defineProps<{
  start: ReturnType<typeof useStart>;
  /** the side an engine plays, which odds default to giving */
  engineSide: Color;
  locked: boolean;
}>();
const tool = defineModel<EditTool>('tool', { required: true });
const emit = defineEmits<{ close: [] }>();

const books = useBooks();
const s = props.start;

type View = 'standard' | 'odds' | 'book' | 'opening';
const LOADERS: { view: View; label: string }[] = [
  { view: 'standard', label: 'Standard' },
  { view: 'odds', label: 'Odds' },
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
  else if (v === 'book') {
    const first = books.usable[0];
    if (s.source.value.kind !== 'book' && first) s.loadBook(first.id);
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

const bookFilter = ref('');
const bookList = computed(() => {
  const q = bookFilter.value.trim().toLowerCase();
  return books.usable.filter((b) => !q || b.id.toLowerCase().includes(q));
});
const bookOn = computed(() => (s.source.value.kind === 'book' ? s.source.value.id : ''));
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
  if (mode === 'random' && bookOn.value) s.loadBook(bookOn.value);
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
  [bookOn, lineQuery, bookMode],
  ([book], [before]) => {
    clearTimeout(searchTimer);
    const run = ++searchRun;
    // one book's hits are never picked under another's name
    if (book !== before) lines.value = null;
    searching.value = false;
    const id = pgnOn.value?.id;
    if (!id || bookMode.value !== 'pick') return;
    searching.value = true;
    searchTimer = setTimeout(() => {
      books
        .search(id, lineQuery.value, BOOK_ROWS, () => run !== searchRun)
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
const editable = computed(() => !s.drawsFrom.value);

const CASTLES = [
  { right: 'K', label: 'White O-O' },
  { right: 'Q', label: 'White O-O-O' },
  { right: 'k', label: 'Black O-O' },
  { right: 'q', label: 'Black O-O-O' },
] as const;
const allowed = computed(() => allowedCastling(s.setup.value.board));
function setCastle(right: string, on: boolean): void {
  const now = s.setup.value.castling;
  const next = on ? now + right : now.replace(right, '');
  s.edit(
    withCastling(
      s.setup.value,
      'KQkq'.replaceAll(/./g, (r) => (next.includes(r) ? r : '')),
    ),
  );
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
                  @click="s.loadBook(b.id)"
                >
                  {{ b.id }}
                </button>
                <div v-if="bookList.length === 0" class="px-2 py-1 text-dense text-faint">
                  No match
                </div>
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
                      @click="s.pickBook(pgnOn.id, h)"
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

        <!-- ── the editor ───────────────────────────────────────────────── -->
        <div v-if="!editable" class="px-3 py-2.5 text-dense text-dim">
          Each New game draws a random opening from the book.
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
                v-for="c in CASTLES"
                :key="c.right"
                class="flex items-center gap-1.5"
                :class="allowed.includes(c.right) ? '' : 'text-faint'"
                :title="
                  allowed.includes(c.right)
                    ? ''
                    : 'Needs the king and that rook on their starting squares'
                "
              >
                <input
                  type="checkbox"
                  class="accent-accent"
                  :checked="s.setup.value.castling.includes(c.right)"
                  :disabled="!allowed.includes(c.right)"
                  @change="setCastle(c.right, ($event.target as HTMLInputElement).checked)"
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
