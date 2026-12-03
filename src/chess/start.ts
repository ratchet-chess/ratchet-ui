import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeBoardFen, parseBoardFen, parseFen } from 'chessops/fen';
import type { Color, Role } from 'chessops/types';
import type { Square } from 'chessops/types';

/**
 * A start position as an editor holds it: the pieces, the side to move and the castling rights.
 * It may be illegal while a person edits it; `startError` says why.
 */
export interface StartSetup {
  /** the board part of a FEN */
  board: string;
  turn: Color;
  /** standard castling rights, a subset of `KQkq` in that order; empty for none */
  castling: string;
}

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

/** the standard start as a setup */
export const STANDARD: StartSetup = setupOf(INITIAL_FEN);

/** a setup read from a FEN's first three fields; throws on a board that does not parse */
export function setupOf(fen: string): StartSetup {
  const [board = '', turn = 'w', castling = '-'] = fen.trim().split(/\s+/);
  if (parseBoardFen(board).isErr) throw new Error('the board field is malformed');
  if (turn !== 'w' && turn !== 'b') throw new Error(`the side to move is "${turn}"`);
  if (!/^(?:-|[KQkq]{1,4})$/.test(castling)) throw new Error(`the castling field is "${castling}"`);
  const setup: StartSetup = {
    board,
    turn: turn === 'w' ? 'white' : 'black',
    castling: castling === '-' ? '' : castling,
  };
  return withCastling(setup, setup.castling);
}

/** a setup's FEN, with no en passant square and the move counters at their start */
export function fenOf(setup: StartSetup): string {
  return `${setup.board} ${setup.turn === 'white' ? 'w' : 'b'} ${setup.castling || '-'} - 0 1`;
}

/**
 * The castling rights a setup's board allows: a king on e1 or e8 with that rook in its corner.
 * chessops also allows a king elsewhere on the back rank, as Chess960 does, and a standard engine
 * cannot read that castle.
 */
export function allowedCastling(board: string): string {
  const b = parseBoardFen(board).unwrap();
  const is = (sq: Square, color: Color, role: Role) => {
    const p = b.get(sq);
    return p?.color === color && p.role === role;
  };
  let out = '';
  if (is(square('e', 1), 'white', 'king')) {
    if (is(square('h', 1), 'white', 'rook')) out += 'K';
    if (is(square('a', 1), 'white', 'rook')) out += 'Q';
  }
  if (is(square('e', 8), 'black', 'king')) {
    if (is(square('h', 8), 'black', 'rook')) out += 'k';
    if (is(square('a', 8), 'black', 'rook')) out += 'q';
  }
  return out;
}

/** the setup with `rights` kept where its board allows them */
export function withCastling(setup: StartSetup, rights: string): StartSetup {
  const allowed = allowedCastling(setup.board);
  const kept = allowed.split('').filter((r) => rights.includes(r));
  return { ...setup, castling: kept.join('') };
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
  };
  return withCastling(setup, setup.castling);
}

/** whether two setups are the same position */
export const sameSetup = (a: StartSetup, b: StartSetup): boolean =>
  a.board === b.board && a.turn === b.turn && a.castling === b.castling;
