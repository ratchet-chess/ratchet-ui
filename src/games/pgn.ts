import { parsePgn, type Game as PgnGame, type PgnNodeData } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { Game, type Rules } from '../chess/game.ts';

/** One game of a collection, as its list shows it. */
interface GameSummary {
  /** the game's place in its collection, from 0 */
  index: number;
  tags: Record<string, string>;
  /** half-moves in the main line */
  plies: number;
}

/** A collection's games, parsed once when it is opened. */
export interface Parsed {
  summaries: GameSummary[];
  games: PgnGame<PgnNodeData>[];
}

export function parseCollection(text: string): Parsed {
  const games = parsePgn(text);
  const summaries = games.map((g, index) => {
    let plies = 0;
    for (const _ of g.moves.mainline()) plies++;
    return { index, tags: Object.fromEntries(g.headers), plies };
  });
  return { summaries, games };
}

/** Parses one sliced PGN game, returning null when the text holds no game. */
export function parseSingleGame(text: string): PgnGame<PgnNodeData> | null {
  return parsePgn(text)[0] ?? null;
}

/** One position of a replay: the start, or the position after a move. */
interface Step {
  fen: string;
  /** the move that led here; empty at the start */
  san: string;
  lastMove: [string, string] | undefined;
  check: boolean;
  /** the comments after the move, such as an engine's evaluation and time */
  comments: string[];
}

/** A game's main line as positions, up to its first move that cannot be played. */
export interface Replay {
  /** the rules its Variant tag names; standard chess without one */
  rules: Rules;
  steps: Step[];
  /** why the replay stopped early, if it did */
  error: string;
}

/** the rules a PGN Variant tag names, as other programs write it; undefined for any other */
export function rulesOfVariant(variant: string | undefined): Rules | undefined {
  if (variant === undefined || /^(standard|chess)$/i.test(variant)) return 'standard';
  if (/^(chess ?960|fischerandom|fischer ?random)$/i.test(variant)) return 'chess960';
  return undefined;
}

/** a Chess960 game from `fen`, or null when it is no legal position */
function startOrNull(fen: string | undefined): Game | null {
  try {
    return new Game(fen, 'chess960');
  } catch {
    return null;
  }
}

export function replay(game: PgnGame<PgnNodeData>): Replay {
  const variant = game.headers.get('Variant');
  const named = rulesOfVariant(variant);
  if (named === undefined) {
    return { rules: 'standard', steps: [], error: `the variant ${variant} is not supported` };
  }
  const fen = game.headers.get('FEN');
  let g: Game;
  try {
    g = new Game(fen, named);
  } catch (e) {
    // a game with no Variant tag that starts with Chess960's castling rights is Chess960
    const chess960 = variant === undefined ? startOrNull(fen) : null;
    if (!chess960) {
      const why = e instanceof Error && e.message.startsWith('its ') ? e.message : '';
      return {
        rules: named,
        steps: [],
        error: `the FEN tag is not a legal position${why ? `: ${why}` : ''}`,
      };
    }
    g = chess960;
  }
  const rules = g.rules;
  const steps: Step[] = [
    {
      fen: g.fen,
      san: '',
      lastMove: undefined,
      check: g.pos.isCheck(),
      comments: game.comments ?? [],
    },
  ];
  for (const node of game.moves.mainline()) {
    const move = parseSan(g.pos, node.san);
    if (!move || !g.play(makeUci(move))) {
      return {
        rules,
        steps,
        error: `move ${g.pos.fullmoves}, ${node.san}, is not legal here`,
      };
    }
    steps.push({
      fen: g.fen,
      san: node.san,
      lastMove: g.lastMove(),
      check: g.pos.isCheck(),
      comments: node.comments ?? [],
    });
  }
  return { rules, steps, error: '' };
}
