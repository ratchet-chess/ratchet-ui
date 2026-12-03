import { describe, expect, it } from 'vitest';
import { bookFormat, checkBook, indexBook, openingAt, sanTokens, searchBook } from './opening.ts';

const EPD = [
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - hmvc 0; fmvn 1;',
  '',
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -\r',
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -',
].join('\n');

const PGN = `[Event "?"]
[Result "*"]

1. e4 e5 2. Nf3 *

[Event "?"]
[Result "*"]

1. d4 d5 *
`;

describe('indexBook', () => {
  it('finds each EPD line that holds text, across chunks', async () => {
    const starts = await indexBook(new Blob([EPD]), 'epd');
    expect(starts).toHaveLength(3);
  });

  it('finds each PGN game by its Event tag', async () => {
    expect(await indexBook(new Blob([PGN]), 'pgn')).toHaveLength(2);
  });

  it('skips a byte order mark before the first opening', async () => {
    const book = new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), PGN]);
    const starts = await indexBook(book, 'pgn');
    expect(starts).toHaveLength(2);
    expect((await openingAt(book, 'pgn', starts, 0, 'standard')).label).toBe('e4 e5 Nf3');
    const epd = new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), EPD]);
    await expect(checkBook(epd, 'epd', await indexBook(epd, 'epd'))).resolves.toEqual({
      chess960: false,
    });
  });

  it('skips whitespace-only EPD lines and leading spaces on EPD lines', async () => {
    const epd = [
      '   ',
      '\t\r',
      '  rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
      '    \t  ',
      'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -',
    ].join('\n');
    const book = new Blob([epd]);
    const starts = await indexBook(book, 'epd');
    expect(starts).toHaveLength(2);
    await expect(checkBook(book, 'epd', starts)).resolves.toEqual({ chess960: false });
    expect((await openingAt(book, 'epd', starts, 0, 'standard')).fen).toBe(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    );
  });
});

describe('bookFormat', () => {
  it('reads the format from the extension, in any case', () => {
    expect(bookFormat('book.EPD')).toBe('epd');
    expect(bookFormat('lines.pgn')).toBe('pgn');
    expect(bookFormat('book.pgn.zip')).toBeUndefined();
    expect(bookFormat('notes.txt')).toBeUndefined();
  });
});

describe('checkBook', () => {
  const check = async (text: string, format: 'epd' | 'pgn') => {
    const book = new Blob([text]);
    const seen: number[] = [];
    await checkBook(book, format, await indexBook(book, format), (n) => seen.push(n));
    return seen;
  };

  it('passes a book whose every opening reads, and reports them all checked', async () => {
    expect((await check(EPD, 'epd')).at(-1)).toBe(3);
    expect((await check(PGN, 'pgn')).at(-1)).toBe(2);
  });

  it('names the first EPD line that is not a legal position', async () => {
    const bad = `${EPD}\nrnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq -\n`;
    await expect(check(bad, 'epd')).rejects.toThrow(/^opening 4: it is not a legal position/);
    await expect(check('hello world\n', 'epd')).rejects.toThrow('opening 1');
  });

  it('names the first PGN move that is not legal', async () => {
    const bad = `${PGN}\n[Event "?"]\n\n1. e4 e5 2. Ke3 *\n`;
    await expect(check(bad, 'pgn')).rejects.toThrow('opening 3: Ke3 is not legal');
  });

  it('refuses a PGN game that does not start with an Event tag, which the index would lose', async () => {
    const tagged = `${PGN}\n[White "x"]\n\n1. c4 *\n`;
    await expect(check(tagged, 'pgn')).rejects.toThrow('opening 2 runs into a game');
    await expect(check(`${PGN}\n1. c4 *\n`, 'pgn')).rejects.toThrow('opening 2 runs into a game');
    await expect(check(`1. c4 *\n\n${PGN}`, 'pgn')).rejects.toThrow('before the first [Event tag');
  });

  it('passes comments and stray text between PGN games', async () => {
    const book = `; my book\n{ lines }\n\n${PGN}\nsome words\n`;
    expect((await check(book, 'pgn')).at(-1)).toBe(2);
  });

  it('names a PGN game whose FEN tag is not a legal position', async () => {
    const bad = `[Event "?"]\n[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n*\n`;
    await expect(check(bad, 'pgn')).rejects.toThrow('opening 1: its FEN tag');
  });
});

describe('openingAt', () => {
  it('reads an EPD line as a start position', async () => {
    const book = new Blob([EPD]);
    const o = await openingAt(book, 'epd', await indexBook(book, 'epd'), 1, 'standard');
    expect(o.fen).toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1');
    expect(o.moves).toEqual([]);
  });

  it('reads a PGN game as moves from the start', async () => {
    const book = new Blob([PGN]);
    const o = await openingAt(book, 'pgn', await indexBook(book, 'pgn'), 0, 'standard');
    expect(o).toEqual({ fen: undefined, moves: ['e2e4', 'e7e5', 'g1f3'], label: 'e4 e5 Nf3' });
  });
});

describe('a Chess960 book', () => {
  const FRC = [
    'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w KQkq -',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
  ].join('\n');

  it('reads under Chess960 in Shredder-FEN, and is refused under standard rules', async () => {
    const book = new Blob([FRC]);
    const starts = await indexBook(book, 'epd');
    expect((await openingAt(book, 'epd', starts, 0, 'chess960')).fen).toBe(
      'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1',
    );
    await expect(openingAt(book, 'epd', starts, 0, 'standard')).rejects.toThrow(
      'opening 1: its castling rights are Chess960’s',
    );
    expect((await openingAt(book, 'epd', starts, 1, 'standard')).fen).toBe(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    );
  });

  it('passes the check, which reads a book as Chess960, and says only Chess960 plays it', async () => {
    const book = new Blob([FRC]);
    await expect(checkBook(book, 'epd', await indexBook(book, 'epd'))).resolves.toEqual({
      chess960: true,
    });
  });
});

describe('searchBook', () => {
  const BOOK = `[Event "?"]
[Eco "A07"]

1. Nf3 d5 2. g3 c6 3. Bg2 Nf6 4. d3 Bg4 5. h3 Bh5 6. b3 e6 7. Bb2 Qa5+ 8.
Qd2 Qxd2+ 1/2-1/2

[Event "?"]

1. d4 Nf6 2. c4 e6 {a comment} 3. Nf3 (3. Nc3 Bb4) b6 1/2-1/2

[Event "?"]

1. d4 d5 *
`;
  const search = async (query: string, limit = 10) => {
    const book = new Blob([BOOK]);
    const found = await searchBook(
      book,
      'pgn',
      await indexBook(book, 'pgn'),
      query,
      limit,
      'standard',
    );
    return found && { indexes: found.hits.map((h) => h.index), more: found.more };
  };

  it('reads bare moves from wrapped movetext, without numbers, marks, comments or variations', () => {
    expect(sanTokens('7. Bb2 Qa5+ 8.\nQd2 Qxd2+ 1/2-1/2')).toEqual(['Bb2', 'Qa5', 'Qd2', 'Qxd2']);
    expect(sanTokens('1. d4 {x} Nf6 (1... d5 (2. c4)) 2. c4!? $1 *')).toEqual(['d4', 'Nf6', 'c4']);
  });

  it('finds the lines that start with the moves, numbered or not', async () => {
    expect(await search('d4')).toEqual({ indexes: [1, 2], more: false });
    expect(await search('1. d4 Nf6 2. c4')).toEqual({ indexes: [1], more: false });
    expect(await search('1. d4 Nf6 2')).toEqual({ indexes: [1], more: false });
    expect(await search('Nf6')).toEqual({ indexes: [], more: false });
  });

  it('matches a move across a wrapped line and past a check mark', async () => {
    expect(await search('Nf3 d5 g3 c6 Bg2 Nf6 d3 Bg4 h3 Bh5 b3 e6 Bb2 Qa5+ Qd2')).toEqual({
      indexes: [0],
      more: false,
    });
  });

  it('takes the last move in part, as it is typed', async () => {
    expect(await search('d4 N')).toEqual({ indexes: [1], more: false });
  });

  it('finds an opening by its number, and says when more match than it lists', async () => {
    expect(await search('#3')).toEqual({ indexes: [2], more: false });
    expect(await search('#9')).toEqual({ indexes: [], more: false });
    expect(await search('', 2)).toEqual({ indexes: [0, 1], more: true });
  });

  it('gives each hit its opening, as a game would start from it', async () => {
    const book = new Blob([BOOK]);
    const found = await searchBook(
      book,
      'pgn',
      await indexBook(book, 'pgn'),
      'd4 d5',
      5,
      'standard',
    );
    expect(found?.hits[0]?.opening).toMatchObject({ moves: ['d2d4', 'd7d5'], label: 'd4 d5' });
  });

  it('gives up once a newer search has begun', async () => {
    const book = new Blob([BOOK]);
    const starts = await indexBook(book, 'pgn');
    expect(await searchBook(book, 'pgn', starts, 'd4', 5, 'standard', () => true)).toBe(null);
  });
});
