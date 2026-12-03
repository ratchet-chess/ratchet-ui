import { makeBoardFen, parseBoardFen } from 'chessops/fen';
import { ROLES, type Color, type Role } from 'chessops/types';
import { parseSquare } from 'chessops/util';
import { computed, ref } from 'vue';
import type { Opening } from '../books/opening.ts';
import type { NamedOpening } from '../chess/openings.ts';
import {
  ODDS,
  STANDARD,
  fenOf,
  material,
  oddsSetup,
  sameSetup,
  setupOf,
  startError,
  withBoard,
  type OddsId,
  type StartSetup,
} from '../chess/start.ts';

const isColor = (x: string | undefined): x is Color => x === 'white' || x === 'black';
const isRole = (x: string | undefined): x is Role => ROLES.some((r) => r === x);

/** what a press on the editor's board does: drag pieces, erase one, or place a piece */
export type EditTool = 'drag' | 'erase' | `${Color} ${Role}`;

/**
 * Where Play's next game starts. Standard, odds and an edited position are fixed setups that the
 * editor holds; a book draws a new opening at each New game; a named opening is its position.
 */
export type StartSource =
  | { kind: 'standard' }
  | { kind: 'odds'; odds: OddsId; giver: Color }
  /** a position edited or pasted; `from` names what it was edited from */
  | { kind: 'position'; from: string }
  | { kind: 'book'; id: string }
  | { kind: 'opening'; opening: NamedOpening };

/** what the Start row shows: the source, and a line under it */
export interface StartSummary {
  text: string;
  note: string;
  /** whether the start differs from the standard one */
  changed: boolean;
  /** whether `note` says why no game can start */
  bad: boolean;
}

const sideName = (c: Color) => (c === 'white' ? 'White' : 'Black');

/** a material balance as a reader sees it: `White +3`, or empty when even */
export function balanceText(setup: StartSetup): string {
  const m = material(setup.board);
  const d = m.white - m.black;
  if (d === 0) return '';
  return d > 0 ? `White +${d}` : `Black +${-d}`;
}

/** the label of an odds preset, as `Knight odds` */
const oddsLabel = (id: OddsId) => `${ODDS.find((o) => o.id === id)?.label ?? id} odds`;

/** the start of Play's next game, and the setup its editor holds */
export function useStart() {
  const source = ref<StartSource>({ kind: 'standard' });
  /** the editor's setup; the start itself while the source is standard, odds or a position */
  const setup = ref<StartSetup>(STANDARD);

  /** whether the start is a setup the editor holds, rather than a book or a named opening */
  const fixed = computed(() => ['standard', 'odds', 'position'].includes(source.value.kind));

  /** why no game can start from the start, as a reader sees it; empty when one can */
  const error = computed(() => (fixed.value ? startError(setup.value) : ''));

  /** whether an odds start has been edited past its preset */
  const oddsEdited = computed(() => {
    const s = source.value;
    return s.kind === 'odds' && !sameSetup(setup.value, oddsSetup(s.odds, s.giver));
  });

  const summary = computed<StartSummary>(() => {
    const s = source.value;
    const balance = balanceText(setup.value);
    const err = error.value;
    const base = { changed: true, bad: Boolean(err) };
    const noteOr = (note: string) => (err ? `Invalid position: ${err}` : note);
    switch (s.kind) {
      case 'standard':
        return { text: 'Standard', note: '', changed: false, bad: false };
      case 'odds':
        return {
          ...base,
          text: `${oddsLabel(s.odds)}${oddsEdited.value ? ', edited' : ''}`,
          note: noteOr(`${sideName(s.giver)} gives${balance ? ` · ${balance}` : ''}`),
        };
      case 'position': {
        const mover = `${sideName(setup.value.turn)} to move`;
        return {
          ...base,
          text: s.from ? `Position from ${s.from}` : 'Position',
          note: noteOr(balance ? `${mover} · ${balance}` : mover),
        };
      }
      case 'book':
        return { ...base, text: s.id, note: 'Random opening each game' };
      case 'opening':
        return { ...base, text: s.opening.name, note: s.opening.eco };
    }
  });

  /** what a source loads into the editor, named for a summary */
  function describe(): string {
    const s = source.value;
    if (s.kind === 'odds') return oddsLabel(s.odds);
    if (s.kind === 'opening') return s.opening.name;
    if (s.kind === 'standard') return 'Standard';
    return s.kind === 'position' ? s.from : '';
  }

  function loadStandard(): void {
    source.value = { kind: 'standard' };
    setup.value = STANDARD;
  }

  function loadOdds(odds: OddsId, giver: Color): void {
    source.value = { kind: 'odds', odds, giver };
    setup.value = oddsSetup(odds, giver);
  }

  function loadBook(id: string): void {
    source.value = { kind: 'book', id };
  }

  function loadOpening(opening: NamedOpening): void {
    source.value = { kind: 'opening', opening };
    setup.value = setupOf(opening.epd);
  }

  /**
   * Sets the editor's setup. An edit of the standard start or a named opening becomes a position;
   * an edit of odds stays odds, marked edited.
   */
  function edit(next: StartSetup): void {
    const s = source.value;
    if (s.kind === 'standard' || s.kind === 'opening')
      source.value = { kind: 'position', from: describe() };
    setup.value = next;
  }

  /** empties the board; what is built on it is a position of its own */
  function clear(): void {
    source.value = { kind: 'position', from: '' };
    setup.value = { board: '8/8/8/8/8/8/8/8', turn: 'white', castling: '' };
  }

  /** a press on the board's square `key` with `tool`; `remove` for a right click */
  function press(key: string, tool: EditTool, remove: boolean): void {
    const sq = parseSquare(key);
    if (sq === undefined || (tool === 'drag' && !remove)) return;
    const b = parseBoardFen(setup.value.board).unwrap();
    if (remove || tool === 'erase') b.take(sq);
    else {
      const [color, role] = tool.split(' ');
      if (!isColor(color) || !isRole(role)) return;
      const here = b.get(sq);
      // a second press with the same piece takes it off again
      if (here?.color === color && here.role === role) b.take(sq);
      else b.set(sq, { color, role });
    }
    edit(withBoard(setup.value, makeBoardFen(b)));
  }

  /** the board after a drag on it, as chessground reports it */
  function dragged(board: string): void {
    if (board !== setup.value.board) edit(withBoard(setup.value, board));
  }

  /** reads a pasted FEN into the editor; returns why it is invalid, or empty */
  function paste(fen: string): string {
    try {
      setup.value = setupOf(fen);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    source.value = { kind: 'position', from: 'FEN' };
    return '';
  }

  /**
   * The opening a game starts from: undefined for the standard start; null while no game can
   * start, or for a book, whose opening is drawn at New game.
   */
  const opening = computed<Opening | undefined | null>(() => {
    const s = source.value;
    if (s.kind === 'standard') return undefined;
    if (s.kind === 'book' || error.value) return null;
    // the line under the moves reads `from <label>`
    let label = summary.value.text;
    if (s.kind === 'opening') label = `${s.opening.eco} ${s.opening.name}`;
    if (s.kind === 'position')
      label = s.from === 'FEN' ? 'a FEN' : `${s.from || 'a position'}, edited`;
    return { fen: fenOf(setup.value), moves: [], label };
  });

  return {
    source,
    setup,
    fixed,
    error,
    summary,
    opening,
    loadStandard,
    loadOdds,
    loadBook,
    loadOpening,
    edit,
    clear,
    press,
    dragged,
    paste,
  };
}
