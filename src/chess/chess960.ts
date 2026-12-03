/**
 * Chess960's starts by Scharnagl's numbering, and its FEN castling field. Start 518 is standard
 * chess. Every FEN of a Chess960 game is Shredder-FEN: its castling rights are the rooks' files,
 * which every served engine that plays Chess960 reads, where X-FEN's KQkq is read by some as the
 * a and h rooks.
 */
import { makeFen } from 'chessops/fen';
import type { Setup } from 'chessops/setup';
import { SquareSet } from 'chessops/squareSet';
import { COLORS, FILE_NAMES } from 'chessops/types';
import { squareFile } from 'chessops/util';

/** the UCI command that a Chess960 game, and the probe for it, sends before `ucinewgame` */
export const UCI_CHESS960_ON = 'setoption name UCI_Chess960 value true';

/** how many starts Chess960 has, numbered from 0 */
export const CHESS960_STARTS = 960;

/** the free squares of each knight pair, by Scharnagl's table */
const KNIGHTS = [
  [0, 1],
  [0, 2],
  [0, 3],
  [0, 4],
  [1, 2],
  [1, 3],
  [1, 4],
  [2, 3],
  [2, 4],
  [3, 4],
] as const;

/** start `n`'s back rank, a to h, in capitals */
function backRank(n: number): string {
  const rank: string[] = Array.from({ length: 8 }, () => '');
  rank[((n % 4) << 1) + 1] = 'B';
  n = Math.floor(n / 4);
  rank[(n % 4) << 1] = 'B';
  n = Math.floor(n / 4);
  const empty = () => rank.flatMap((p, i) => (p ? [] : [i]));
  rank[empty()[n % 6] ?? 0] = 'Q';
  n = Math.floor(n / 6);
  const free = empty();
  for (const k of KNIGHTS[n] ?? []) rank[free[k] ?? 0] = 'N';
  const [r1 = 0, k = 0, r2 = 0] = empty();
  rank[r1] = 'R';
  rank[k] = 'K';
  rank[r2] = 'R';
  return rank.join('');
}

/** Chess960 start `n` (0 to 959) as Shredder-FEN, both sides free to castle either way */
export function chess960Fen(n: number): string {
  const rank = backRank(n);
  const outer = FILE_NAMES[rank.lastIndexOf('R')] ?? 'h';
  const inner = FILE_NAMES[rank.indexOf('R')] ?? 'a';
  const rights = `${outer.toUpperCase()}${inner.toUpperCase()}${outer}${inner}`;
  return `${rank.toLowerCase()}/pppppppp/8/8/8/8/PPPPPPPP/${rank} w ${rights} - 0 1`;
}

/** a setup's FEN in Shredder-FEN: each castling right is its rook's file, White's in capitals */
export function shredderFen(setup: Setup): string {
  let rights = '';
  for (const color of COLORS) {
    for (const rook of setup.castlingRights.intersect(SquareSet.backrank(color)).reversed()) {
      const file = FILE_NAMES[squareFile(rook)] ?? '';
      rights += color === 'white' ? file.toUpperCase() : file;
    }
  }
  const fields = makeFen(setup).split(' ');
  fields[2] = rights || '-';
  return fields.join(' ');
}

/** each start's first four FEN fields, to its number; built on first use */
let numbers: Map<string, number> | null = null;

/** the number of the Chess960 start a FEN is, by its first four fields; null for any other */
export function chess960Number(fen: string): number | null {
  if (!numbers) {
    numbers = new Map();
    for (let n = 0; n < CHESS960_STARTS; n++) numbers.set(fields4(chess960Fen(n)), n);
  }
  return numbers.get(fields4(fen)) ?? null;
}

const fields4 = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
