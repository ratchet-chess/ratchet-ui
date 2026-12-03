import type { Board } from 'chessops/board';
import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeBoardFen, parseBoardFen, parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role } from 'chessops/types';
import type { Square } from 'chessops/types';
import { squareFile } from 'chessops/util';
import { chess960Fen } from './chess960.ts';
import type { Rules } from './game.ts';

/**
 * A start position as an editor holds it: the pieces, the side to move, the castling rights and
 * the rules a game from it is played under. It may be illegal while a person edits it;
 * `startError` says why.
 */
export interface StartSetup {
  /** the board part of a FEN */
  board: string;
  turn: Color;
  /**
   * the castling field, empty for none, each side's right toward the h-file first: under standard
   * rules a subset of `KQkq`, under Chess960 the rooks' files in Shredder-FEN, White's in capitals
   */
  castling: string;
  rules: Rules;
}

/** which way a castle goes: toward the h-file, O-O, or toward the a-file, O-O-O */
export type CastleSide = 'h' | 'a';

/** an odds preset: the material the giving side leaves off a standard start */
export type OddsId = 'pawn' | 'pawn-and-move' | 'knight' | 'rook' | 'exchange' | 'queen';

/** the presets in the order a picker lists them; `note` names what goes */
export const ODDS: readonly { id: OddsId; label: string; note: string }[] = [
  { id: 'pawn', label: 'Pawn', note: 'the f-pawn' },
  {
    id: 'pawn-and-move',
    label: 'Pawn and move',
    note: 'the f-pawn, and the other side moves first',
  },
  { id: 'knight', label: 'Knight', note: "the queen's knight" },
  { id: 'rook', label: 'Rook', note: "the queen's rook" },
  {
    id: 'exchange',
    label: 'Exchange',
    note: "the queen's rook, for the other side's queen's knight",
  },
  { id: 'queen', label: 'Queen', note: 'the queen' },
];

/** a square by its file letter and rank number, as `square('e', 1)` */
const square = (file: string, rank: number): Square => 'abcdefgh'.indexOf(file) + 8 * (rank - 1);

const VALUE: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

/** the castling letters a FEN may hold under `rules`: Chess960 also reads X-FEN's `KQkq` */
const CASTLING_FIELD: Record<Rules, RegExp> = {
  standard: /^(?:-|[KQkq]{1,4})$/,
  chess960: /^(?:-|[KQkqA-Ha-h]{1,4})$/,
};

/**
 * A setup read from a FEN's first three fields, under `rules`; throws on a board that does not
 * parse.
 */
export function setupOf(fen: string, rules: Rules): StartSetup {
  const [board = '', turn = 'w', castling = '-'] = fen.trim().split(/\s+/);
  if (parseBoardFen(board).isErr) throw new Error('the board field is malformed');
  if (turn !== 'w' && turn !== 'b') throw new Error(`the side to move is "${turn}"`);
  if (!CASTLING_FIELD[rules].test(castling)) throw new Error(`the castling field is "${castling}"`);
  const setup: StartSetup = {
    board,
    turn: turn === 'w' ? 'white' : 'black',
    castling: castling === '-' ? '' : castling,
    rules,
  };
  return withCastling(setup, setup.castling);
}

/** whether a FEN's castling field names rooks by their files, as only Shredder-FEN does */
export const isShredderCastling = (fen: string): boolean =>
  /^[A-Ha-h]+$/.test(fen.trim().split(/\s+/)[2] ?? '');

/** a setup's FEN, with no en passant square and the move counters at their start */
export function fenOf(setup: StartSetup): string {
  return `${setup.board} ${setup.turn === 'white' ? 'w' : 'b'} ${setup.castling || '-'} - 0 1`;
}

/** one castling right: its side's color, which way it castles, and the rook it castles with */
interface CastleRight {
  color: Color;
  side: CastleSide;
  rook: Square;
}

const COLORS: readonly Color[] = ['white', 'black'];
const SIDES: readonly CastleSide[] = ['h', 'a'];

/**
 * The rook a new right on `side` castles with. Under standard rules the king is on e1 or e8 and
 * the rook in that corner, since a standard engine reads no other castle; under Chess960 the king
 * is anywhere on its back rank, and the rook is the outermost one on that side.
 */
function castleRook(b: Board, color: Color, side: CastleSide, rules: Rules): Square | undefined {
  const king = b.kingOf(color);
  const rank = SquareSet.backrank(color);
  if (king === undefined || !rank.has(king)) return undefined;
  const rooks = b.rook.intersect(b[color]).intersect(rank);
  if (rules === 'standard') {
    const corner = square(side, color === 'white' ? 1 : 8);
    return squareFile(king) === 4 && rooks.has(corner) ? corner : undefined;
  }
  const rook = side === 'h' ? rooks.last() : rooks.first();
  if (rook === undefined) return undefined;
  return side === 'h' ? (rook > king ? rook : undefined) : rook < king ? rook : undefined;
}

/** a castling field's rights that the board allows, at most one each way for each side */
function rightsOf(b: Board, castling: string, rules: Rules): CastleRight[] {
  const out: CastleRight[] = [];
  for (const letter of castling) {
    const color: Color = letter === letter.toUpperCase() ? 'white' : 'black';
    const lower = letter.toLowerCase();
    let side: CastleSide | undefined;
    let rook: Square | undefined;
    if (lower === 'k' || lower === 'q') {
      side = lower === 'k' ? 'h' : 'a';
      rook = castleRook(b, color, side, rules);
    } else if (rules === 'chess960') {
      // a Shredder letter may name an inner rook, which keeps its right while the outer one has none
      const king = b.kingOf(color);
      const at = square(lower, color === 'white' ? 1 : 8);
      if (king === undefined || !SquareSet.backrank(color).has(king) || at === king) continue;
      if (b.get(at)?.role !== 'rook' || b.get(at)?.color !== color) continue;
      side = at > king ? 'h' : 'a';
      rook = at;
    }
    if (side === undefined || rook === undefined) continue;
    if (out.some((r) => r.color === color && r.side === side)) continue;
    out.push({ color, side, rook });
  }
  return out;
}

/** the castling field of `rights` under `rules`, each side's right toward the h-file first */
function castlingField(rights: readonly CastleRight[], rules: Rules): string {
  let out = '';
  for (const color of COLORS) {
    for (const side of SIDES) {
      const r = rights.find((x) => x.color === color && x.side === side);
      if (!r) continue;
      const letter =
        rules === 'standard' ? (side === 'h' ? 'k' : 'q') : 'abcdefgh'[squareFile(r.rook)];
      out += color === 'white' ? letter?.toUpperCase() : letter;
    }
  }
  return out;
}

/** the setup with `rights`, a castling field, kept where its board allows them */
function withCastling(setup: StartSetup, rights: string): StartSetup {
  const b = parseBoardFen(setup.board).unwrap();
  return { ...setup, castling: castlingField(rightsOf(b, rights, setup.rules), setup.rules) };
}

/** whether the setup holds a right for `color` to castle toward `side` */
export function hasCastle(setup: StartSetup, color: Color, side: CastleSide): boolean {
  const b = parseBoardFen(setup.board).unwrap();
  return rightsOf(b, setup.castling, setup.rules).some((r) => r.color === color && r.side === side);
}

/** whether the setup's board lets `color` hold a right to castle toward `side` */
export function canCastle(setup: StartSetup, color: Color, side: CastleSide): boolean {
  const b = parseBoardFen(setup.board).unwrap();
  return castleRook(b, color, side, setup.rules) !== undefined || hasCastle(setup, color, side);
}

/** the setup with `color`'s right to castle toward `side` given or taken */
export function withCastle(
  setup: StartSetup,
  color: Color,
  side: CastleSide,
  on: boolean,
): StartSetup {
  const b = parseBoardFen(setup.board).unwrap();
  const rights = rightsOf(b, setup.castling, setup.rules).filter(
    (r) => r.color !== color || r.side !== side,
  );
  const rook = on ? castleRook(b, color, side, setup.rules) : undefined;
  if (rook !== undefined) rights.push({ color, side, rook });
  return { ...setup, castling: castlingField(rights, setup.rules) };
}

/** the setup with a new board, keeping each castling right the board still allows */
export function withBoard(setup: StartSetup, board: string): StartSetup {
  return withCastling({ ...setup, board }, setup.castling);
}

/** why a game cannot start from the setup, as a reader sees it; empty when it can */
export function startError(setup: StartSetup): string {
  const parsed = parseFen(fenOf(setup));
  if (parsed.isErr) return 'the FEN is malformed';
  const pos = Chess.fromSetup(parsed.value);
  if (pos.isOk) {
    return pos.value.isEnd() ? 'the game would be over before a move' : '';
  }
  const mover = setup.turn === 'white' ? 'White' : 'Black';
  const other = setup.turn === 'white' ? 'Black' : 'White';
  switch (pos.error.message) {
    case 'ERR_EMPTY':
      return 'the board is empty';
    case 'ERR_KINGS':
      return 'each side needs one king';
    case 'ERR_PAWNS_ON_BACKRANK':
      return 'a pawn is on the first or last rank';
    case 'ERR_OPPOSITE_CHECK':
      return `${other} is in check with ${mover} to move`;
    case 'ERR_IMPOSSIBLE_CHECK':
      return `${mover} is in a check no move could give`;
    default:
      return pos.error.message;
  }
}

/** each side's material in pawns: pawn 1, knight and bishop 3, rook 5, queen 9 */
export function material(board: string): Record<Color, number> {
  const out: Record<Color, number> = { white: 0, black: 0 };
  for (const [, p] of parseBoardFen(board).unwrap()) out[p.color] += VALUE[p.role];
  return out;
}

/** a standard start with an odds preset taken off the side that gives it */
export function oddsSetup(id: OddsId, giver: Color): StartSetup {
  const b = parseBoardFen(STANDARD.board).unwrap();
  const rank = (c: Color, whiteRank: number) => (c === 'white' ? whiteRank : 9 - whiteRank);
  const take = (c: Color, file: string, whiteRank: number) =>
    b.take(square(file, rank(c, whiteRank)));
  const receiver: Color = giver === 'white' ? 'black' : 'white';
  if (id === 'pawn' || id === 'pawn-and-move') take(giver, 'f', 2);
  if (id === 'knight') take(giver, 'b', 1);
  if (id === 'rook' || id === 'exchange') take(giver, 'a', 1);
  if (id === 'exchange') take(receiver, 'b', 1);
  if (id === 'queen') take(giver, 'd', 1);
  const setup: StartSetup = {
    board: makeBoardFen(b),
    turn: id === 'pawn-and-move' ? receiver : 'white',
    castling: STANDARD.castling,
    rules: 'standard',
  };
  return withCastling(setup, setup.castling);
}

/** whether two setups are the same position under the same rules */
export const sameSetup = (a: StartSetup, b: StartSetup): boolean =>
  a.board === b.board && a.turn === b.turn && a.castling === b.castling && a.rules === b.rules;

/** the standard start as a setup */
export const STANDARD: StartSetup = setupOf(INITIAL_FEN, 'standard');

/** Chess960 start `n` (0 to 959) as a setup */
export const chess960Setup = (n: number): StartSetup => setupOf(chess960Fen(n), 'chess960');
