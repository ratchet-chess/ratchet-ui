import { describe, expect, it } from 'vitest';
import { parseCollection } from '../games/pgn.ts';
import { engineName, isForfeitReason, isForfeitTermination, scanHeaders } from './scan.ts';

const PGN = `[Event "t"]
[Round "1.1"]
[White "ratchet-0.3.14"]
[Black "ratchet-0.3.14 #2"]
[Result "1-0"]
[TimeControl "10+0.1"]

1. e4 e5 2. Nf3 {[%clk 0:00:09]
[%eval 0.3]} Nc6 1-0

[Event "t"]
[Round "1.2"]
[White "stash \\"9\\""]
[Black "ratchet-0.3.13"]
[Result "1-0"]
[Termination "rules infraction"]

1. d4 1-0

[Event "t"]
[White "a"]
[Black "b"]
[Result "*"]

1. c4 *

[Event "t"]
[White "a"]
[Black "b"]
[Result "1/2-1/2"]
[Termination "time forfeit"]

1/2-1/2
`;

describe('scanHeaders', () => {
  it('reads players, result, round, control and forfeits from the tags alone', () => {
    const { games, total } = scanHeaders(PGN);
    expect(total).toBe(4);
    expect(games).toEqual([
      {
        white: 'ratchet-0.3.14',
        black: 'ratchet-0.3.14',
        score: 1,
        forfeit: false,
        round: '1.1',
        control: '10+0.1',
        rules: 'standard',
      },
      {
        white: 'stash "9"',
        black: 'ratchet-0.3.13',
        score: 1,
        forfeit: true,
        round: '1.2',
        control: '',
        rules: 'standard',
      },
      // a draw is never a forfeit, whatever the tag says
      {
        white: 'a',
        black: 'b',
        score: 0.5,
        forfeit: false,
        round: '',
        control: '',
        rules: 'standard',
      },
    ]);
  });

  it('counts the games Games counts', () => {
    expect(scanHeaders(PGN).total).toBe(parseCollection(PGN).summaries.length);
  });

  it("strips a tournament's second entry mark from a name", () => {
    expect(engineName('ratchet-0.3.14 #2')).toBe('ratchet-0.3.14');
    expect(engineName('Engine #2b')).toBe('Engine #2b');
  });

  it('handles UTF-8 BOM, leading spaces, and padded Termination values', () => {
    const bom = `\uFEFF[White "a"]\n  [Black "b"]\n[Result "1-0"]\n[Termination " time forfeit "]\n\n1. e4 1-0\n`;
    const { games, total } = scanHeaders(bom);
    expect(total).toBe(1);
    expect(games).toEqual([
      {
        white: 'a',
        black: 'b',
        score: 1,
        forfeit: true,
        round: '',
        control: '',
        rules: 'standard',
      },
    ]);
  });
});

describe('isForfeitReason', () => {
  it('matches both PGN Termination tokens and GameRecord referee prose', () => {
    for (const token of [
      'time forfeit',
      'rules infraction',
      'abandoned',
      'illegal move',
      'stalled connection',
      ' Time Forfeit ',
    ]) {
      expect(isForfeitTermination(token)).toBe(true);
      expect(isForfeitReason(token)).toBe(true);
    }

    for (const prose of [
      'white ran out of time',
      'black ran out of time',
      'stockfish-10 played an illegal move, e2e5',
      'stockfish-10 gave no move in 30 s under a node budget; it may not take go nodes',
      'stockfish-10 failed: unreachable',
      'an engine failed: worker exited',
      'failed: out of memory',
      'stockfish-10 could not start',
    ]) {
      expect(isForfeitTermination(prose)).toBe(false);
      expect(isForfeitReason(prose)).toBe(true);
    }

    for (const normal of [
      'checkmate',
      'stalemate',
      'threefold repetition',
      'fifty-move rule',
      'insufficient material',
      'draw by adjudication',
      'stockfish-10 lost by adjudication',
      'failed lost by adjudication',
      'normal',
      'adjudication',
      '',
    ]) {
      expect(isForfeitReason(normal)).toBe(false);
    }
  });

  it("reads each game's rules, and keeps no game of a variant it does not play", () => {
    const tag = (variant: string, fen: string) =>
      `[White "a"]\n[Black "b"]\n[Result "1-0"]${variant ? `\n[Variant "${variant}"]` : ''}${fen ? `\n[SetUp "1"]\n[FEN "${fen}"]` : ''}\n\n1-0\n\n`;
    const frc = 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1';
    const { games, total } = scanHeaders(
      tag('', '') + tag('Chess960', '') + tag('', frc) + tag('Atomic', '') + tag('Standard', ''),
    );
    expect(total).toBe(5);
    expect(games.map((g) => g.rules)).toEqual(['standard', 'chess960', 'chess960', 'standard']);
  });
});
