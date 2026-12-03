import { makeBoardFen, parseBoardFen } from 'chessops/fen';
import { ROLES, type Color, type Role } from 'chessops/types';
import { parseSquare } from 'chessops/util';
import { computed, ref } from 'vue';
import type { BookHit, Opening } from '../books/opening.ts';
import { CHESS960_STARTS } from '../chess/chess960.ts';
import { Game, type Rules } from '../chess/game.ts';
import type { NamedOpening } from '../chess/openings.ts';
import {
  ODDS,
  STANDARD,
  chess960Setup,
  fenOf,
  isShredderCastling,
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
 * editor holds; a book, read under its rules, draws a new opening at each New game, unless one of
 * its openings is picked; a named opening is its position; Chess960 draws a new start at each New game, unless one is
 * picked by its number.
 */
export type StartSource =
  | { kind: 'standard' }
  | { kind: 'odds'; odds: OddsId; giver: Color }
  /** `n` is the one start every game takes, 0 to 959; without it, each draws its own */
  | { kind: 'chess960'; n?: number }
  /** a position edited or pasted; `from` names what it was edited from */
  | { kind: 'position'; from: string }
  /**
   * `rules` is how the book's openings read; `pick` is the one opening every game starts from,
   * and without it each draws its own
   */
  | { kind: 'book'; id: string; rules: Rules; pick?: BookHit }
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

/** a Chess960 start as a reader names it: `Chess960 #518`, by Scharnagl's number */
const c960Name = (n: number) => `Chess960 #${n}`;

/** a book's opening as a reader names it: `8moves_v3.pgn #1042`, numbered from 1 */
const pickName = (id: string, pick: BookHit) => `${id} #${pick.index + 1}`;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isText = (x: unknown): x is string => typeof x === 'string';

/** the start of Play's next game, and the setup its editor holds */
export function useStart() {
  const source = ref<StartSource>({ kind: 'standard' });
  /** the editor's setup; the start itself while the source is standard, odds or a position */
  const setup = ref<StartSetup>(STANDARD);

  /** whether the start is a setup the editor holds, rather than a book or a named opening */
  const fixed = computed(() => {
    const s = source.value;
    return (
      ['standard', 'odds', 'position'].includes(s.kind) ||
      (s.kind === 'chess960' && s.n !== undefined)
    );
  });

  /** the book each New game draws a random opening from; empty when the start is fixed */
  const drawsFrom = computed(() => {
    const s = source.value;
    return s.kind === 'book' && !s.pick ? s.id : '';
  });

  /** whether each New game draws its own start: from a book, or a random Chess960 start */
  const drawsEachGame = computed(() => {
    const s = source.value;
    return Boolean(drawsFrom.value) || (s.kind === 'chess960' && s.n === undefined);
  });

  /** the rules a game from the start is played under; a book's are its own */
  const rules = computed<Rules>(() =>
    source.value.kind === 'book' ? source.value.rules : setup.value.rules,
  );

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
      case 'chess960':
        return s.n === undefined
          ? { ...base, text: 'Chess960', note: 'Random start each game' }
          : { ...base, text: c960Name(s.n), note: noteOr('') };
      case 'position': {
        const mover = `${setup.value.rules === 'chess960' ? 'Chess960 · ' : ''}${sideName(setup.value.turn)} to move`;
        return {
          ...base,
          text: s.from ? `Position from ${s.from}` : 'Position',
          note: noteOr(balance ? `${mover} · ${balance}` : mover),
        };
      }
      case 'book': {
        const as = s.rules === 'chess960' ? 'Chess960 · ' : '';
        return s.pick
          ? { ...base, text: pickName(s.id, s.pick), note: `${as}${s.pick.opening.label}` }
          : { ...base, text: s.id, note: `${as}Random opening each game` };
      }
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
    if (s.kind === 'book') return s.pick ? pickName(s.id, s.pick) : s.id;
    if (s.kind === 'chess960') return s.n === undefined ? 'Chess960' : c960Name(s.n);
    return s.from;
  }

  function loadStandard(): void {
    source.value = { kind: 'standard' };
    setup.value = STANDARD;
  }

  function loadOdds(odds: OddsId, giver: Color): void {
    source.value = { kind: 'odds', odds, giver };
    setup.value = oddsSetup(odds, giver);
  }

  /** starts every game from Chess960 start `n`, or each from a random one without it */
  function loadChess960(n?: number): void {
    source.value = n === undefined ? { kind: 'chess960' } : { kind: 'chess960', n };
    setup.value = chess960Setup(n ?? 518);
  }

  /** draws each game's opening from a book, read under `readAs` */
  function loadBook(id: string, readAs: Rules): void {
    source.value = { kind: 'book', id, rules: readAs };
  }

  /**
   * Starts every game from one opening of a book, read under `readAs`; the editor holds the
   * position it ends in.
   */
  function pickBook(id: string, pick: BookHit, readAs: Rules): void {
    const g = new Game(pick.opening.fen, readAs);
    for (const uci of pick.opening.moves) g.play(uci);
    source.value = { kind: 'book', id, rules: readAs, pick };
    setup.value = setupOf(g.fen, readAs);
  }

  function loadOpening(opening: NamedOpening): void {
    source.value = { kind: 'opening', opening };
    setup.value = setupOf(opening.epd, 'standard');
  }

  /**
   * Sets the editor's setup. An edit of the standard start, a named opening, a book's picked
   * opening or a Chess960 start becomes a position, under the same rules; an edit of odds stays
   * odds, marked edited.
   */
  function edit(next: StartSetup): void {
    const s = source.value;
    if (s.kind !== 'odds' && s.kind !== 'position')
      source.value = { kind: 'position', from: describe() };
    setup.value = next;
  }

  /** empties the board; what is built on it is a position of its own */
  function clear(): void {
    source.value = { kind: 'position', from: '' };
    setup.value = { board: '8/8/8/8/8/8/8/8', turn: 'white', castling: '', rules: rules.value };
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

  /**
   * Reads a pasted FEN into the editor; returns why it is invalid, or empty. A FEN that names
   * castling rooks by their files is Chess960; any other keeps the rules the editor had.
   */
  function paste(fen: string): string {
    try {
      setup.value = setupOf(fen, isShredderCastling(fen) ? 'chess960' : rules.value);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    source.value = { kind: 'position', from: 'FEN' };
    return '';
  }

  /**
   * The opening a game starts from: undefined for the standard start; null while no game can
   * start, or for a book that draws its opening at New game.
   */
  const opening = computed<Opening | undefined | null>(() => {
    const s = source.value;
    if (s.kind === 'standard') return undefined;
    if (s.kind === 'book')
      return s.pick ? { ...s.pick.opening, label: pickName(s.id, s.pick) } : null;
    if (s.kind === 'chess960' && s.n === undefined) return null;
    if (error.value) return null;
    // the line under the moves reads `from <label>`
    let label = summary.value.text;
    if (s.kind === 'opening') label = `${s.opening.eco} ${s.opening.name}`;
    if (s.kind === 'position')
      label = s.from === 'FEN' ? 'a FEN' : `${s.from || 'a position'}, edited`;
    return { fen: fenOf(setup.value), moves: [], label };
  });

  /** the start as Play's memory keeps it: its source, the setup's FEN and its rules */
  const record = computed(() => ({
    source: source.value,
    fen: fenOf(setup.value),
    rules: setup.value.rules,
  }));

  /**
   * Starts from a kept record, through the loader of its source, so it is checked as a fresh choice
   * would be. Returns false, and leaves the standard start, when the record does not hold one.
   */
  function restore(x: unknown): boolean {
    try {
      if (!isRecord(x) || !isRecord(x.source) || !isText(x.fen)) throw new Error('no record');
      const src = x.source;
      // a start kept before Chess960 has no rules, and played standard chess
      const keptRules = x.rules ?? 'standard';
      if (keptRules !== 'standard' && keptRules !== 'chess960') throw new Error('no rules');
      const kept = setupOf(x.fen, keptRules);
      switch (src.kind) {
        case 'standard':
          loadStandard();
          return true;
        case 'chess960': {
          const n = src.n;
          if (n === undefined) loadChess960();
          else if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < CHESS960_STARTS)
            loadChess960(n);
          else break;
          return true;
        }
        case 'odds': {
          const odds = ODDS.find((o) => o.id === src.odds)?.id;
          if (!odds || (src.giver !== 'white' && src.giver !== 'black')) break;
          loadOdds(odds, src.giver);
          setup.value = kept;
          return true;
        }
        case 'position':
          if (!isText(src.from)) break;
          source.value = { kind: 'position', from: src.from };
          setup.value = kept;
          return true;
        case 'book': {
          if (!isText(src.id)) break;
          // a book kept before Chess960 has no rules, and was read as standard chess
          const bookRules = src.rules ?? 'standard';
          if (bookRules !== 'standard' && bookRules !== 'chess960') break;
          const pick = src.pick;
          if (pick === undefined) {
            loadBook(src.id, bookRules);
            setup.value = kept;
            return true;
          }
          if (!isRecord(pick) || typeof pick.index !== 'number' || !isRecord(pick.opening)) break;
          const { fen, moves, label } = pick.opening;
          if (fen !== undefined && !isText(fen)) break;
          if (!Array.isArray(moves) || !moves.every(isText) || !isText(label)) break;
          const g = new Game(fen, bookRules);
          if (!moves.every((m) => g.play(m))) break;
          pickBook(src.id, { index: pick.index, opening: { fen, moves, label } }, bookRules);
          return true;
        }
        case 'opening': {
          const o = src.opening;
          if (!isRecord(o) || !isText(o.epd) || !isText(o.eco) || !isText(o.name)) break;
          loadOpening({ epd: o.epd, eco: o.eco, name: o.name });
          return true;
        }
      }
    } catch {
      // a record that does not parse is no start
    }
    loadStandard();
    return false;
  }

  return {
    source,
    setup,
    fixed,
    drawsFrom,
    error,
    summary,
    opening,
    drawsEachGame,
    rules,
    loadStandard,
    loadOdds,
    loadChess960,
    loadBook,
    pickBook,
    loadOpening,
    edit,
    clear,
    press,
    dragged,
    paste,
    record,
    restore,
  };
}
