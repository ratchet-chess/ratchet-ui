import { Chess, castlingSide, normalizeMove } from 'chessops/chess';
import { chessgroundDests } from 'chessops/compat';
import { INITIAL_FEN, makeBoardFen, makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import type { Color, Move, SquareName } from 'chessops/types';
import { kingCastlesTo, makeSquare, makeUci, opposite, parseUci } from 'chessops/util';
import { shredderFen } from './chess960.ts';

/** the rules a game is played under: standard chess, or Chess960 from any of its starts */
export type Rules = 'standard' | 'chess960';

/** How a game ended. */
export interface Outcome {
  result: '1-0' | '0-1' | '1/2-1/2';
  /** in words, such as "checkmate" or "threefold repetition" */
  reason: string;
  /** PGN's Termination value */
  termination: 'normal' | 'time forfeit' | 'rules infraction' | 'adjudication';
}

const win = (color: Color): Outcome['result'] => (color === 'white' ? '1-0' : '0-1');

/** whether each castling right of `pos` has its king on e1 or e8 and its rook in that corner */
function standardCastling(pos: Chess): boolean {
  for (const color of ['white', 'black'] as const) {
    const back = color === 'white' ? 0 : 56;
    for (const side of ['a', 'h'] as const) {
      const rook = pos.castles.rook[color][side];
      if (rook === undefined) continue;
      if (pos.board.kingOf(color) !== back + 4 || rook !== back + (side === 'a' ? 0 : 7))
        return false;
    }
  }
  return true;
}

/**
 * One game from a start position, under standard or Chess960 rules: its moves, as UCI and as SAN,
 * and its outcome. chessops judges legality; this adds the draws a position alone cannot see, and
 * the outcomes that come from outside the board (time, resignation, an engine's illegal move).
 */
export class Game {
  /** the start position; Shredder-FEN under Chess960 */
  readonly startFen: string;
  readonly rules: Rules;
  /** whether the start has castling rights only Chess960 has: a king or rook off its square */
  readonly chess960Castling: boolean;
  pos: Chess;
  /**
   * the moves in UCI as engines write them: castling is the king's move to its target square, or
   * under Chess960 the king taking its own rook
   */
  readonly uci: string[] = [];
  readonly san: string[] = [];
  /** each move's PGN comment, such as an engine's score, depth and time; empty for none */
  readonly comments: string[] = [];
  /** normalized FEN after each ply (`fens[0]` is the start position, `fens[n]` is after ply `n`) */
  readonly fens: string[] = [];
  outcome: Outcome | null = null;
  /** how often each position has occurred, keyed as the repetition rule compares positions */
  private readonly seen = new Map<string, number>();

  /**
   * Starts from `fen` under `rules`. Throws on a FEN that is not a legal position, and under
   * standard rules on castling rights only Chess960 has, which a standard engine cannot read.
   */
  constructor(fen: string = INITIAL_FEN, rules: Rules = 'standard') {
    this.rules = rules;
    this.pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
    this.chess960Castling = !standardCastling(this.pos);
    if (rules === 'standard' && this.chess960Castling)
      throw new Error(
        'its castling rights are Chess960’s: standard chess castles only with the king on e1 or e8 and a rook in its corner',
      );
    this.startFen = rules === 'chess960' ? this.fen : fen;
    this.fens.push(this.fen);
    this.count();
  }

  get turn(): Color {
    return this.pos.turn;
  }

  get fen(): string {
    return this.fenOf(this.pos);
  }

  /** the legal moves, as chessground takes them; empty once the game is over */
  dests(): Map<SquareName, SquareName[]> {
    return this.outcome
      ? new Map<SquareName, SquareName[]>()
      : chessgroundDests(this.pos, { chess960: this.rules === 'chess960' });
  }

  /** the last move's squares, for chessground's highlight */
  lastMove(): [SquareName, SquareName] | undefined {
    const last = this.uci.at(-1);
    const move = last === undefined ? undefined : parseUci(last);
    return move && 'from' in move ? [makeSquare(move.from), makeSquare(move.to)] : undefined;
  }

  /** board snapshot after `ply` half-moves (0 is `startFen`), for stepping through played moves */
  positionAt(ply: number): {
    fen: string;
    turn: Color;
    lastMove: [SquareName, SquareName] | undefined;
    check: boolean;
  } {
    const target = Math.max(0, Math.min(ply, this.uci.length));
    if (target === this.uci.length) {
      return {
        fen: this.fen,
        turn: this.turn,
        lastMove: this.lastMove(),
        check: this.pos.isCheck(),
      };
    }
    const pos = Chess.fromSetup(parseFen(this.startFen).unwrap()).unwrap();
    let last: [SquareName, SquareName] | undefined;
    for (let i = 0; i < target; i++) {
      const move = this.moveIn(pos, this.uci[i] ?? '');
      if (!move) break;
      pos.play(move);
      last = 'from' in move ? [makeSquare(move.from), makeSquare(move.to)] : undefined;
    }
    return {
      fen: this.fenOf(pos),
      turn: pos.turn,
      lastMove: last,
      check: pos.isCheck(),
    };
  }

  /** whether a move from `orig` to `dest` is a pawn reaching the last rank, so it needs a piece */
  isPromotion(orig: string, dest: string): boolean {
    const move = parseUci(orig + dest);
    if (!move || !('from' in move)) return false;
    const piece = this.pos.board.get(move.from);
    return piece?.role === 'pawn' && (dest[1] === '8' || dest[1] === '1');
  }

  /**
   * Plays a move given in UCI, from a person or an engine, and settles the outcome it brings.
   * @returns false, with nothing played, when the move is not legal here or the game is over
   */
  play(uci: string): boolean {
    if (this.outcome) return false;
    const move = this.moveIn(this.pos, uci);
    if (!move || !this.pos.isLegal(move)) return false;
    const written = this.rules === 'chess960' ? makeUci(move) : this.standardUci(move);
    this.san.push(makeSanAndPlay(this.pos, move));
    this.uci.push(written);
    this.comments.push('');
    this.fens.push(this.fen);
    this.settle();
    return true;
  }

  /**
   * Takes back up to `plies` half-moves, rebuilding the live position and repetition counts.
   * @returns the number of half-moves actually removed
   */
  undo(plies = 1): number {
    const count = Math.max(0, Math.min(Math.floor(plies), this.uci.length));
    if (count === 0) return 0;
    const keep = this.uci.length - count;
    this.uci.length = keep;
    this.san.length = keep;
    this.comments.length = keep;
    this.fens.length = keep + 1;
    this.outcome = null;
    this.pos = Chess.fromSetup(parseFen(this.startFen).unwrap()).unwrap();
    this.seen.clear();
    this.count();
    for (const u of this.uci) {
      const move = this.moveIn(this.pos, u);
      if (!move) break;
      this.pos.play(move);
      this.count();
    }
    return count;
  }

  /** ends the game on the engines' scores: a draw, or a win for `winner` */
  adjudicate(winner: Color | 'draw', reason: string): void {
    if (this.outcome) return;
    const result = winner === 'draw' ? '1/2-1/2' : win(winner);
    this.outcome = { result, reason, termination: 'adjudication' };
  }

  /** sets the last move's PGN comment */
  annotate(text: string): void {
    if (this.comments.length > 0) this.comments[this.comments.length - 1] = text;
  }

  /** ends the game against `color`, for a fallen flag; a draw if the other side cannot mate */
  flag(color: Color): void {
    if (this.outcome) return;
    this.outcome = this.pos.hasInsufficientMaterial(opposite(color))
      ? {
          result: '1/2-1/2',
          reason: `${color} ran out of time, and ${opposite(color)} cannot mate`,
          termination: 'time forfeit',
        }
      : {
          result: win(opposite(color)),
          reason: `${color} ran out of time`,
          termination: 'time forfeit',
        };
  }

  /** ends the game against `color`, for a resignation or a fault such as an illegal move */
  forfeit(color: Color, reason: string, termination: Outcome['termination'] = 'normal'): void {
    if (this.outcome) return;
    this.outcome = { result: win(opposite(color)), reason, termination };
  }

  /** an engine's line from the current position, in SAN, up to its first move that is not legal */
  lineSan(uci: string[], limit = 10): string[] {
    const pos = this.pos.clone();
    const out: string[] = [];
    for (const u of uci.slice(0, limit)) {
      const move = this.moveIn(pos, u);
      if (!move || !pos.isLegal(move)) break;
      out.push(makeSanAndPlay(pos, move));
    }
    return out;
  }

  /** the game in PGN, with the seven tag roster and any extra tags */
  pgn(tags: Record<string, string>): string {
    const result = this.outcome?.result ?? '*';
    const all: Record<string, string> = {
      Event: '?',
      Site: '?',
      Date: '????.??.??',
      Round: '?',
      White: '?',
      Black: '?',
      ...tags,
      Result: result,
    };
    if (this.rules === 'chess960') all.Variant = 'Chess960';
    // a Chess960 game always names its start, since start 518 is the standard position
    if (this.rules === 'chess960' || this.startFen !== INITIAL_FEN) {
      all.SetUp = '1';
      all.FEN = this.startFen;
    }
    if (this.outcome) all.Termination = this.outcome.termination;
    const head = Object.entries(all).map(
      ([k, v]) =>
        `[${k} "${v
          .replaceAll(/[\r\n]+/g, ' ')
          .replaceAll('\\', '\\\\')
          .replaceAll('"', '\\"')}"]`,
    );
    const safeComment = (s: string) =>
      s
        .replaceAll(/[\r\n]+/g, ' ')
        .replaceAll(/[{}]/g, '')
        .trim();

    const start = Chess.fromSetup(parseFen(this.startFen).unwrap()).unwrap();
    let n = start.fullmoves;
    let white = start.turn === 'white';
    const words: string[] = [];
    // a comment's words wrap as moves do, since a brace comment may span lines; a word that opens
    // with [ keeps to the word before it, so no line opens like a tag
    const comment = (text: string) => {
      const ws: string[] = [];
      for (const w of safeComment(text).split(/\s+/).filter(Boolean)) {
        if (w.startsWith('[') && ws.length > 0) ws[ws.length - 1] += ` ${w}`;
        else ws.push(w);
      }
      if (ws.length === 0) return;
      ws[0] = `{${ws[0]}`;
      ws[ws.length - 1] += '}';
      words.push(...ws);
    };
    this.san.forEach((san, i) => {
      if (white) words.push(`${n}.`);
      else if (i === 0) words.push(`${n}...`);
      words.push(san);
      comment(this.comments[i] ?? '');
      if (!white) n++;
      white = !white;
    });
    if (this.outcome) comment(this.outcome.reason);
    words.push(result);
    const lines: string[] = [];
    let line = '';
    for (const w of words) {
      if (line && line.length + w.length + 1 > 79) {
        lines.push(line);
        line = w;
      } else line = line ? `${line} ${w}` : w;
    }
    lines.push(line);
    return `${head.join('\n')}\n\n${lines.join('\n')}\n`;
  }

  /** a position's FEN in the dialect of these rules */
  private fenOf(pos: Chess): string {
    const setup = pos.toSetup();
    return this.rules === 'chess960' ? shredderFen(setup) : makeFen(setup);
  }

  /**
   * A move in UCI as these rules read it; undefined for one they do not take. Standard chess takes
   * castling in either form. Chess960 takes it only as the king taking its own rook: chessops,
   * even in `isLegal`, reads a king's move of two files as a castle, and in Chess960 that castle
   * may be one the engine did not mean.
   */
  private moveIn(pos: Chess, uci: string): Move | undefined {
    const parsed = parseUci(uci);
    if (!parsed) return undefined;
    if (this.rules === 'standard') return normalizeMove(pos, parsed);
    return 'from' in parsed && pos.dests(parsed.from).has(parsed.to) ? parsed : undefined;
  }

  /** a move's UCI as an engine writes it in standard chess: castling as the king's move to its target */
  private standardUci(move: Move): string {
    const side = castlingSide(this.pos, move);
    if (side && 'from' in move)
      return makeSquare(move.from) + makeSquare(kingCastlesTo(this.pos.turn, side));
    return makeUci(move);
  }

  /**
   * The repetition key: placement, side to move, castling rights and a capture en passant only
   * when one is legal, as FIDE's rule 9.2 compares positions.
   */
  private key(): string {
    const ep = this.pos.epSquare;
    const epLegal =
      ep !== undefined &&
      [...this.pos.allDests()].some(
        ([from, to]) => to.has(ep) && this.pos.board.get(from)?.role === 'pawn',
      );
    const setup = this.pos.toSetup();
    return `${makeBoardFen(setup.board)} ${this.pos.turn} ${[...setup.castlingRights].join(',')} ${epLegal ? ep : '-'}`;
  }

  private count(): number {
    const k = this.key();
    const n = (this.seen.get(k) ?? 0) + 1;
    this.seen.set(k, n);
    return n;
  }

  private settle(): void {
    const repeats = this.count();
    if (this.pos.isCheckmate())
      this.outcome = {
        result: win(opposite(this.pos.turn)),
        reason: 'checkmate',
        termination: 'normal',
      };
    else if (this.pos.isStalemate())
      this.outcome = { result: '1/2-1/2', reason: 'stalemate', termination: 'normal' };
    else if (this.pos.isInsufficientMaterial())
      this.outcome = { result: '1/2-1/2', reason: 'insufficient material', termination: 'normal' };
    else if (repeats >= 3)
      this.outcome = { result: '1/2-1/2', reason: 'threefold repetition', termination: 'normal' };
    else if (this.pos.halfmoves >= 100)
      this.outcome = { result: '1/2-1/2', reason: 'fifty-move rule', termination: 'normal' };
  }
}
