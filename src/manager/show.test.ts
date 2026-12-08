import { describe, expect, it } from 'vitest';
import {
  parseHosts,
  parseJobDetail,
  parseJobs,
  parseRuns,
  parseSummary,
  managerBase,
  tunePath,
  type ReadHost,
  type Job,
  type Run,
  type Standing,
  type Summary,
  type TunedValue,
  type Wait,
} from './api.ts';
import {
  decisionText,
  endText,
  endsText,
  headline,
  jobTitle,
  hoursText,
  listRows,
  notices,
  runAsJob,
  runChips,
  runKind,
  runNotices,
  runTag,
  runTitle,
  outcomeText,
  runningText,
  setupText,
  statusTag,
  testText,
  unitParts,
  unitsNote,
  unitsText,
  unitTimeText,
  unreachableText,
  verdictLlr,
  verdictTag,
  againstAnchors,
  eloOfScore,
  gauntletRow,
  scoreText,
  moveText,
  tunedText,
  tuneOrder,
  waitCell,
  waitingText,
} from './show.ts';

const job = (over: Partial<Job>): Job => ({
  id: 931,
  name: 'pool-nodeclock-a-vs-b',
  label: 'sprt',
  producer: null,
  kind: 'nodeclock',
  priority: 0,
  allocation: false,
  state: 'running',
  hosts: ['alpha', 'beta'],
  units: {},
  created: 0,
  ended: null,
  waiting: null,
  endsAt: null,
  atMost: false,
  exclusive: false,
  summary: null,
  summaryAt: null,
  ...over,
});
const summary = (over: Partial<Summary>): Summary => ({
  run: 'pool-a-vs-b',
  base: 'b.engine',
  candidate: 'a.engine',
  test: 'nElo [0, 10]',
  tc: '6+0.06',
  games: 3692,
  ptnml: [61, 402, 902, 425, 56],
  nelo: { value: 3.1, ci: 4.2 },
  elo: { value: 2.3, ci: 3.1 },
  llr: { value: 1.37, lower: -2.94, upper: 2.94 },
  verdict: 'running',
  speed: 0.998,
  hash: '2',
  book: '8moves_v3.pgn 5835239f',
  forfeits: '0',
  ...over,
});
const host = (over: Partial<ReadHost>): ReadHost => ({
  name: 'alpha',
  condition: 'open',
  reason: '',
  taints: [],
  attrs: [],
  threads: 6,
  lastSeen: 1,
  hours: null,
  ratio: null,
  running: [],
  ...over,
});

describe('the manager view, written for a reader', () => {
  it('a job bar is done, failed and in play over the planned units, without the cancelled', () => {
    const j = job({ units: { done: 50, running: 25, queued: 20, failed: 5, cancelled: 900 } });
    expect(unitParts(j)).toEqual([
      { share: 50, tone: 'accent' },
      { share: 5, tone: 'bad' },
      { share: 25, tone: 'live' },
    ]);
    expect(unitsText(j)).toBe('50 of 100 units');
    expect(unitParts(job({ units: {} }))).toEqual([]);
  });

  it('an end is a clock time, and a ceiling reads as a latest time', () => {
    const now = new Date(2026, 10, 20, 9, 0).getTime();
    const at = new Date(2026, 10, 20, 10, 5).getTime();
    expect(endText(job({ endsAt: at }), now)).toBe('≈ 10:05');
    expect(endText(job({ endsAt: at, atMost: true }), now)).toBe('by 10:05');
    expect(endText(job({ endsAt: at + 86_400_000 }), now)).toBe('≈ tomorrow 10:05');
    expect(endText(job({}), now)).toBe('');
  });

  const ahead = (id: number, waits: boolean): Wait => ({
    by: 'ahead',
    job: id,
    waits,
    text: `behind job ${id}`,
  });
  const hours: Wait = { by: 'filter', filter: 'hours', reason: 'outside hours', text: 'hours' };
  const own: Wait = {
    by: 'filter',
    filter: 'concurrency',
    reason: 'at concurrency (5/5)',
    text: 'concurrency',
  };
  const full = (runs: number, cap: number): Wait => ({
    by: 'heads',
    reason: 'kinds',
    full: { runs, cap },
    text: 'kinds',
  });

  it("a job's wait counts the hosts by reason, and names a host that gives a reason alone", () => {
    expect(
      waitingText(
        job({
          units: { queued: 10 },
          waiting: { a: ahead(926, true), b: ahead(926, false), c: ahead(926, true), d: own },
        }),
      ),
    ).toBe('behind 926 on 3 hosts');
    expect(
      waitingText(
        job({
          units: { queued: 10 },
          waiting: {
            alpha: ahead(926, true),
            beta: { by: 'start', text: 'starts' },
            local: { by: 'host', condition: 'closed', text: 'closed' },
          },
        }),
      ),
    ).toBe('behind 926 on alpha · closed on local');
    expect(
      waitingText(
        job({ units: { queued: 10 }, waiting: { a: full(30, 30), b: full(5, 5), c: hours } }),
      ),
    ).toBe('full on 2 hosts · outside hours on c');
    expect(waitingText(job({ units: { queued: 10 }, waiting: null }))).toBe('');
    expect(waitingText(job({ units: { queued: 10 }, waiting: { alpha: own } }))).toBe('');
    expect(waitingText(job({ units: { running: 10 }, waiting: { alpha: hours } }))).toBe('');
  });

  it("a host's cell is its few words, and a full host's units against its cap", () => {
    expect(waitCell(full(30, 30))).toBe('full 30/30');
    expect(waitCell({ by: 'heads', reason: 'kinds', full: null, text: 'kinds' })).toBe('busy');
    expect(waitCell(ahead(1087, false))).toBe('behind 1087');
    expect(waitCell(own)).toBe('');
    expect(waitCell(undefined)).toBe('');
  });

  it('a finishing job says so in one line, in place of what each host says', () => {
    const waiting = { alpha: hours };
    const finishing = job({ units: { done: 85, running: 40 }, waiting });
    expect(waitingText(finishing)).toBe('');
    expect(unitsNote(finishing)).toBe('finishing · 40 units left');
    expect(unitsNote(job({ units: { done: 124, running: 1 }, waiting }))).toBe(
      'finishing · 1 unit left',
    );
    // a job of one unit has no last unit to speak of
    expect(unitsNote(job({ units: { running: 1 }, waiting }))).toBe('');
    expect(unitsNote(job({ units: { queued: 5, running: 40 }, waiting }))).toBe(
      'outside hours on alpha',
    );
  });

  it('a notice names a silent host, a refusing host and a live job with failed units', () => {
    const hosts = [
      host({
        name: 'local',
        condition: 'closed',
        reason: 'outside hours 22:00-10:00',
      }),
      host({
        name: 'delta',
        condition: 'closed',
        reason: 'agent: its own check failed',
      }),
      host({ name: 'beta', condition: 'silent', reason: 'heartbeat expired' }),
      host({ name: 'gamma', condition: 'allocated', reason: 'job 7, exclusive' }),
    ];
    const jobs = [
      job({ units: { failed: 2, running: 1 } }),
      job({ id: 5, state: 'done', units: { failed: 1 } }),
    ];
    expect(notices(hosts, jobs).map((n) => `${n.severity} ${n.where}`)).toEqual([
      'bad job 931',
      'warn delta',
      'bad beta',
    ]);
    expect(headline(hosts, jobs)).toBe('0 of 4 hosts open · 1 job running');
    expect(
      runningText(
        host({
          running: [
            { job: 931, units: 12 },
            { job: 924, units: 18 },
          ],
        }),
      ),
    ).toBe('931×12 924×18');
  });

  it('a page over HTTPS says why it cannot read an http manager', () => {
    expect(unreachableText('http://host:7420', 'https:', 'Failed to fetch')).toContain('HTTPS');
    expect(unreachableText('http://host:7420', 'http:', 'Failed to fetch')).toBe(
      'no answer from http://host:7420',
    );
    expect(
      unreachableText('http://host:7420', 'http:', 'the manager answered 404 for /hosts'),
    ).toBe('the manager answered 404 for /hosts');
  });
});

describe("the manager's answers", () => {
  it('reads a host and a job, and drops what is not in the shape', () => {
    const h = parseHosts({
      at: 5,
      hosts: [
        {
          name: 'w',
          condition: 'open',
          reason: '',
          taints: ['unpinned', 3],
          threads: 6,
          lastSeen: 2,
          hours: { from: 1200, to: 360, zone: 'Europe/Amsterdam' },
          ratio: 'fast',
          running: [{ job: 1, units: 2 }, { job: 'x' }],
        },
      ],
    });
    expect(h.hosts[0]).toMatchObject({
      name: 'w',
      taints: ['unpinned'],
      hours: { from: 1200, to: 360, zone: 'Europe/Amsterdam' },
      ratio: null,
      running: [{ job: 1, units: 2 }],
    });
    const j = parseJobs({
      jobs: [
        {
          id: 7,
          name: 'n',
          kind: 'batch',
          exclusive: true,
          state: 'queued',
          hosts: ['w'],
          units: { queued: 3 },
          waiting: {
            w: { by: 'host', condition: 'closed', text: 'the host is closed' },
            x: { by: 'heads', reason: 'kinds', full: { runs: 5, cap: 5 }, text: 'kinds' },
            y: 'a sentence from an older manager',
            z: { by: 'host', condition: 'asleep', text: 'no such condition' },
          },
        },
      ],
    });
    expect(j.jobs[0]).toMatchObject({
      id: 7,
      state: 'queued',
      exclusive: true,
      units: { queued: 3 },
      waiting: {
        w: { by: 'host', condition: 'closed', text: 'the host is closed' },
        x: { by: 'heads', reason: 'kinds', full: { runs: 5, cap: 5 }, text: 'kinds' },
      },
      endsAt: null,
      atMost: false,
    });
    // a wait of no known shape is left out
    expect(Object.keys(j.jobs[0]?.waiting ?? {})).toEqual(['w', 'x']);
  });

  it('refuses an answer that is no manager', () => {
    expect(() => parseHosts({ error: 'no route' })).toThrow('no hosts');
    expect(() => parseHosts({ hosts: [{ name: 'w', condition: 'asleep' }] })).toThrow('no host');
    expect(() => parseJobs({ jobs: [{ id: 'x', state: 'done', kind: 'batch' }] })).toThrow(
      'no job',
    );
    // a kind the copied wire does not name, from a newer manager, still lists, as text
    expect(parseJobs({ jobs: [{ id: 7, state: 'done', kind: 'tourney' }] }).jobs[0]?.kind).toBe(
      'tourney',
    );
  });

  it('reads a summary, and a part of the wrong type as absent', () => {
    const s = parseSummary({
      run: 'r',
      base: 'b',
      candidate: 'a',
      games: 8,
      ptnml: [0, 1, 2, 1, 0],
      nelo: { value: 1.5, ci: 90 },
      llr: { value: 0.1, lower: -2.94 },
      verdict: 'running',
    });
    expect(s).toMatchObject({
      base: 'b',
      games: 8,
      ptnml: [0, 1, 2, 1, 0],
      nelo: { value: 1.5, ci: 90 },
      llr: undefined,
      test: undefined,
      line: undefined,
    });
    expect(
      parseSummary({ ptnml: [1, 2, 'x', 4, 5], nelo: { value: 1 }, ownSpeed: { value: 1 } }),
    ).toMatchObject({
      run: '',
      ptnml: undefined,
      nelo: undefined,
      games: undefined,
      ownSpeed: undefined,
    });
    expect(
      parseSummary({ ownSpeed: { value: 1.02, ci: 0.01, by: 'nodes', games: 40 } })?.ownSpeed,
    ).toEqual({ value: 1.02, ci: 0.01, by: 'nodes', games: 40 });
    expect(parseSummary({ decision: { pairs: 797, llr: 3.31 } })?.decision).toEqual({
      pairs: 797,
      llr: 3.31,
    });
    expect(parseSummary({ decision: { pairs: 797 } })?.decision).toBeUndefined();
    expect(parseSummary(null)).toBeNull();
    const table = parseSummary({
      run: 'calibrate-x',
      verdict: 'running',
      standings: [
        {
          name: 'r',
          anchor: false,
          games: 4,
          wins: 2,
          draws: 1,
          losses: 1,
          points: 2.5,
          elo: 88.7,
        },
        { name: 's', anchor: true, games: 4, wins: 1, draws: 1, losses: 2, points: 1.5, elo: null },
      ],
      points: [
        [0, 2.5],
        [1.5, 0],
      ],
    });
    expect(table?.standings?.map((r) => [r.name, r.anchor, r.points, r.elo])).toEqual([
      ['r', false, 2.5, 88.7],
      ['s', true, 1.5, null],
    ]);
    expect(table?.points).toEqual([
      [0, 2.5],
      [1.5, 0],
    ]);
    // a row of the wrong shape is left out, and the grid with it, since it no longer names the rows
    const broken = parseSummary({
      standings: [
        { name: 'r', games: 'x' },
        { name: 's', games: 0, wins: 0, draws: 0, losses: 0, points: 0 },
      ],
      points: [
        [0, 0],
        [0, 0],
      ],
    });
    expect(broken?.standings?.map((r) => r.name)).toEqual(['s']);
    expect(broken?.points).toBeUndefined();
    expect(
      parseJobs({ jobs: [{ id: 7, state: 'done', kind: 'batch', summary: 'text' }] }).jobs[0]
        ?.summary,
    ).toBe(null);
  });

  it('takes an http address and drops a slash at its end', () => {
    expect(managerBase(' http://host:7420/ ')).toBe('http://host:7420');
    expect(managerBase('host:7420')).toBe('');
  });

  it('refuses an address with a query, a fragment, a space or an invalid port', () => {
    expect(managerBase('http://host:7420/')).toBe('http://host:7420');
    expect(managerBase('https://host:7420/api/')).toBe('https://host:7420/api');
    expect(managerBase('http://host:7420?x=1')).toBe('');
    expect(managerBase('http://host:7420#frag')).toBe('');
    expect(managerBase('http://host:7420 extra')).toBe('');
    expect(managerBase('http://host:99999')).toBe('');
    expect(managerBase('host:7420')).toBe('');
  });
});

describe("a job's outcome", () => {
  it('names a match by its two sides, and any other job by its name', () => {
    expect(jobTitle(job({ summary: summary({}) }))).toBe('a.engine vs b.engine');
    expect(jobTitle(job({ summary: summary({ candidate: '' }) }))).toBe('pool-nodeclock-a-vs-b');
    expect(jobTitle(job({}))).toBe('pool-nodeclock-a-vs-b');
  });

  it("words the test, and the standing from the producer's numbers", () => {
    const j = job({ summary: summary({}) });
    expect(testText(j)).toBe('nElo [0, 10] · 6+0.06');
    expect(outcomeText(j)).toBe('nElo +3.1 ± 4.2 · 3,692 games');
    expect(testText(job({}))).toBe('');
    expect(outcomeText(job({}))).toBe('');
  });

  it("says nothing before the first game, and shows a producer's own line as it is", () => {
    expect(outcomeText(job({ summary: summary({ games: 0, nelo: undefined }) }))).toBe('');
    expect(outcomeText(job({ summary: summary({ line: 'x 80g 1.0+/-9.0' }) }))).toBe(
      'x 80g 1.0+/-9.0',
    );
  });

  it('tags an ended run with its verdict, and a running one with none', () => {
    expect(verdictTag(job({ summary: summary({}) }))).toBeNull();
    expect(verdictTag(job({}))).toBeNull();
    expect(verdictTag(job({ summary: summary({ verdict: 'H1' }) }))).toEqual({
      text: 'H1',
      tone: 'tone-good',
    });
    expect(verdictTag(job({ summary: summary({ verdict: 'rejected by loss' }) }))?.tone).toBe(
      'tone-bad',
    );
    expect(verdictTag(job({ summary: summary({ verdict: 'interrupted' }) }))?.tone).toBe(
      'tone-warn',
    );
    expect(verdictTag(job({ summary: summary({ verdict: 'fixed' }) }))?.tone).toBe('tone-dim');
  });
});

describe("a job's page", () => {
  it('reads one job, and leaves out a row or a point of the wrong shape', () => {
    const j = parseJobDetail({
      job: {
        id: 7,
        state: 'running',
        kind: 'wallclock',
        summaryAt: 5,
        byHost: [
          { host: 'alpha', done: 3, running: 1, failed: 0, concurrency: 5, unitMs: 90500 },
          4,
        ],
        failed: [{ seq: '12', host: 'alpha', exit: 137 }],
        series: [
          { pairs: 8, llr: 0.1, nelo: { value: 1, ci: 90 }, elo: { value: 1, ci: 40 } },
          { pairs: 16, nelo: { value: 2, ci: 60 }, elo: { value: 1, ci: 30 } },
          { pairs: 24, nelo: { value: 2 } },
        ],
      },
    });
    expect(j.id).toBe(7);
    expect(j.summaryAt).toBe(5);
    expect(j.byHost).toEqual([
      { host: 'alpha', done: 3, running: 1, failed: 0, concurrency: 5, unitMs: 90500 },
    ]);
    expect(j.failed).toEqual([{ seq: '12', host: 'alpha', exit: 137 }]);
    expect(j.series.map((p) => [p.pairs, p.llr, p.nelo])).toEqual([
      [8, 0.1, { value: 1, ci: 90 }],
      [16, undefined, { value: 2, ci: 60 }],
      [24, undefined, undefined],
    ]);
    expect(() => parseJobDetail({ error: 'no route' })).toThrow('no job');
  });

  it('words the setup from what the producer names', () => {
    expect(setupText(summary({}))).toBe(
      'nElo [0, 10] · 6+0.06 · Hash 2 · 8moves_v3.pgn 5835239f · SPEED 0.998',
    );
    expect(setupText(summary({ hash: undefined, book: undefined, speed: undefined }))).toBe(
      'nElo [0, 10] · 6+0.06',
    );
  });

  it("says when a running job should end, by its SPRT's pace and by its units", () => {
    const now = new Date(2026, 10, 20, 9, 0).getTime();
    const at = (h: number, m: number) => new Date(2026, 10, 20, h, m).getTime();
    const j = job({
      endsAt: at(13, 40),
      atMost: true,
      summary: summary({ pace: { games: 4250, at: at(10, 5) } }),
    });
    expect(endsText(j, now)).toBe('≈ 10:05 (LLR pace) · max 13:40');
    expect(endsText(job({ endsAt: at(9, 20), summary: summary({}) }), now)).toBe('≈ 09:20');
    expect(endsText(job({ summary: null }), now)).toBe('');
  });

  it("writes a unit's mean time, and a dash before a host has played one", () => {
    expect(unitTimeText(null)).toBe('—');
    expect(unitTimeText(45_200)).toBe('45 s');
    expect(unitTimeText(110_000)).toBe('1 min 50 s');
    expect(unitTimeText(120_000)).toBe('2 min');
  });

  it("tags a job with its run's verdict, or else with its state", () => {
    expect(statusTag(job({ summary: summary({ verdict: 'H0' }) }))).toEqual({
      text: 'H0',
      tone: 'tone-bad',
    });
    expect(statusTag(job({}))).toEqual({ text: 'Running', tone: 'tone-accent' });
    expect(statusTag(job({ state: 'cancelled' }))).toEqual({ text: 'Stopped', tone: 'tone-dim' });
  });
});

describe("a tune's page", () => {
  const value = (over: Partial<TunedValue>): TunedValue => ({
    name: 'V',
    start: 100,
    now: 100,
    min: 0,
    max: 200,
    effect: null,
    ...over,
  });

  it("reads a tune's values and path, and leaves out a value or a point of the wrong shape", () => {
    const j = parseJobDetail({
      job: {
        id: 1,
        state: 'running',
        kind: 'nodeclock',
        summary: {
          verdict: 'running',
          values: [
            { name: 'A', start: 10, now: 12.5, min: 0, max: 20, effect: 1.5 },
            { name: 'B', start: 5, now: 5, min: 0, max: 10, effect: null },
            { name: 'C', start: 'x' },
          ],
          resolution: 2.5,
        },
        series: [
          { pairs: 0, values: [10, 5] },
          { pairs: 8, values: [11, null] },
          { pairs: 16, nelo: { value: 1, ci: 2 }, elo: { value: 1, ci: 2 } },
        ],
      },
    });
    expect(j.summary?.values).toEqual([
      { name: 'A', start: 10, now: 12.5, min: 0, max: 20, effect: 1.5 },
      { name: 'B', start: 5, now: 5, min: 0, max: 10, effect: null },
    ]);
    expect(j.summary?.resolution).toBe(2.5);
    expect(tunePath(j.series)).toEqual([{ pairs: 0, values: [10, 5] }]);
    expect(j.series.map((p) => p.pairs)).toEqual([0, 8, 16]);
  });

  it('orders the values by their move in their range, or by the size of their effect', () => {
    const values = [
      value({ name: 'small', now: 110, effect: -3 }),
      value({ name: 'wide', now: 150, max: 2000, effect: 1 }),
      value({ name: 'far', now: 160, effect: null }),
    ];
    expect(tuneOrder(values, 'move')).toEqual([2, 0, 1]);
    expect(tuneOrder(values, 'effect')).toEqual([0, 1, 2]);
    expect(moveText(value({ now: 270 }))).toBe('+170');
    expect(moveText(value({ now: 87.6 }))).toBe('-12.4');
    expect(tunedText(1114.3)).toBe('1114.3');
    expect(tunedText(61)).toBe('61');
  });
});

describe('the LLR at the decision', () => {
  const ended = summary({
    verdict: 'H1',
    games: 2136,
    llr: { value: 2.7, lower: -2.94, upper: 2.94 },
    decision: { pairs: 797, llr: 3.31 },
  });

  it('reads the verdict from the decision, which stays past its bound', () => {
    expect(verdictLlr(ended)).toEqual({ value: 3.31, lower: -2.94, upper: 2.94 });
    expect(verdictLlr(summary({}))).toEqual({ value: 1.37, lower: -2.94, upper: 2.94 });
    expect(verdictLlr(summary({ llr: undefined, decision: { pairs: 5, llr: 1 } }))).toBeNull();
  });

  it('says where the decision was only when later units added pairs', () => {
    expect(decisionText(ended)).toBe('at 797 pairs · 2.70 over all');
    expect(decisionText(summary({ games: 1594, decision: { pairs: 797, llr: 3.31 } }))).toBe('');
    expect(decisionText(summary({}))).toBe('');
  });
});

describe("a race's standings", () => {
  const race = {
    unit: 'Elo',
    candidates: [
      { name: 'a', games: 9224, read: { value: 4.3, ci: 4.6 }, gap: null },
      { name: 'b', games: 9224, read: { value: 2.4, ci: 4.6 }, gap: 0.8 },
      {
        name: 'c',
        games: 4000,
        read: { value: -9, ci: 6 },
        gap: null,
        out: 'dropped at 4000 games',
      },
    ],
    drop: { games: 1000, at: 2.77, open: true },
    pairings: [
      { a: 0, b: -1, games: 3080, own: { value: 1.9, ci: 6.6 }, fit: { value: 4.3, ci: 4.6 } },
      { a: 0, b: 1, games: 3072, own: { value: 2.8, ci: 6.5 } },
      { a: 0, b: 7, games: 10 },
    ],
    fit: { chi2: 1.9, df: 3 },
  };

  it('reads its candidates, drop rule, pairings and fit', () => {
    const r = parseSummary({ race })?.race;
    expect(r?.candidates.map((c) => [c.name, c.read?.value, c.gap, c.out])).toEqual([
      ['a', 4.3, null, undefined],
      ['b', 2.4, 0.8, undefined],
      ['c', -9, null, 'dropped at 4000 games'],
    ]);
    expect(r?.drop).toEqual({ games: 1000, at: 2.77, open: true });
    // a pairing that names no candidate is left out
    expect(r?.pairings?.map((p) => [p.a, p.b, p.own?.value, p.fit?.value])).toEqual([
      [0, -1, 1.9, 4.3],
      [0, 1, 2.8, undefined],
    ]);
    expect(r?.fit).toEqual({ chi2: 1.9, df: 3 });
  });

  it('keeps no pairing once a candidate is left out, and no race without its unit or rule', () => {
    const torn = parseSummary({
      race: { ...race, candidates: [...race.candidates, { name: 'd' }] },
    });
    expect(torn?.race?.candidates).toHaveLength(3);
    expect(torn?.race?.pairings).toBeUndefined();
    expect(parseSummary({ race: { ...race, unit: 'cp' } })?.race).toBeUndefined();
    expect(parseSummary({ race: { ...race, drop: {} } })?.race).toBeUndefined();
    expect(parseSummary({ line: 'a 3008g Elo -5.2+/-9.5' })?.race).toBeUndefined();
  });

  it('reads the values and the curve, and leaves out a parabola of the wrong shape', () => {
    const parabola = {
      center: 64,
      coef: [0, 0.026, 0.0037],
      cov: [
        [0, 0, 0],
        [0, 0.007, -0.0002],
        [0, -0.0002, 0.00001],
      ],
      chi2: 0.79,
      df: 1,
      peak: { value: null, lo: null, hi: null },
      width: { value: null, lo: 18.5, hi: null },
      edge: 'high',
    };
    const valued = {
      ...race,
      candidates: race.candidates.map((c, i) => (i === 2 ? c : { ...c, value: 80 + 16 * i })),
      curve: { axis: 'NMP_DEPTH_MUL', base: 64, parabola },
    };
    const r = parseSummary({ race: valued })?.race;
    expect(r?.candidates.map((c) => c.value)).toEqual([80, 96, undefined]);
    expect(r?.curve).toEqual({ axis: 'NMP_DEPTH_MUL', base: 64, parabola });
    const torn = { ...valued, curve: { ...valued.curve, parabola: { ...parabola, coef: [0, 1] } } };
    expect(parseSummary({ race: torn })?.race?.curve).toEqual({ axis: 'NMP_DEPTH_MUL', base: 64 });
    const off = { ...valued, curve: { axis: 'K', base: null } };
    expect(parseSummary({ race: off })?.race?.curve).toEqual({ axis: 'K', base: null });
    const bad = { ...valued, curve: { axis: 'K', base: 'x' } };
    expect(parseSummary({ race: bad })?.race?.curve).toBeUndefined();
  });

  it('titles a race by its kind, its size and its base', () => {
    const read = parseSummary({ run: 'r', base: 'base', verdict: 'running', race });
    expect(jobTitle(job({ summary: read }))).toBe('Round robin of 3 against base');
    const star = read?.race && { ...read, race: { ...read.race, unit: 'nElo' as const } };
    expect(jobTitle(job({ summary: star ?? null }))).toBe('Race of 3 against base');
  });
});

describe("a run's standings", () => {
  const row = (name: string, anchor: boolean, games: number, points: number): Standing => ({
    name,
    anchor,
    games,
    wins: 0,
    draws: 0,
    losses: 0,
    points,
    elo: null,
  });
  const gauntlet = [row('r', false, 12, 11.5), row('s25', true, 4, 0.5), row('s19', true, 4, 0)];
  const grid = [
    [0, 3.5, 4],
    [0.5, 0, 0],
    [0, 0, 0],
  ];

  it('finds a gauntlet by its one player that is not an anchor, and no other run', () => {
    expect(gauntletRow(gauntlet, grid)).toBe(0);
    expect(gauntletRow(gauntlet, undefined)).toBeNull();
    expect(gauntletRow([row('a', false, 4, 2), row('b', false, 4, 2)], grid)).toBeNull();
    expect(gauntletRow([row('a', true, 4, 2), row('b', true, 4, 2)], grid)).toBeNull();
  });

  it("reads the rated player's points against each anchor from the grid", () => {
    expect(againstAnchors(gauntlet, grid, 0)).toEqual([
      { name: 's25', games: 4, points: 3.5, elo: eloOfScore(3.5, 4) },
      { name: 's19', games: 4, points: 4, elo: null },
    ]);
    expect(eloOfScore(2, 4)).toBe(0);
    expect(eloOfScore(0, 0)).toBeNull();
    expect(scoreText(11.5, 12)).toBe('95.8%');
    expect(scoreText(0, 0)).toBe('—');
  });
});

const run = (over: Partial<Run>): Run => ({
  id: 7,
  tool: 'admit',
  label: 'admit-a-vs-b-1',
  state: 'running',
  attempts: 0,
  note: null,
  started: 100,
  ended: null,
  collected: false,
  jobs: [],
  summary: null,
  summaryAt: null,
  ...over,
});

describe("the manager's runs", () => {
  it('reads a run, and leaves out a row that is none', () => {
    const runs = parseRuns({
      producers: [
        {
          id: 7,
          tool: 'admit',
          label: 'l',
          state: 'done',
          attempts: 1,
          note: 'exit 1',
          started: 5,
          ended: 9,
          collected: true,
          jobs: [3, 'x', 4],
          summary: { run: 'l', verdict: 'admitted', line: 'admitted at LTC', next: ['LTC', 2] },
          summaryAt: 9,
        },
        { id: 'no' },
      ],
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: 7,
      state: 'done',
      attempts: 1,
      collected: true,
      jobs: [3, 4],
    });
    expect(runs[0]?.summary).toMatchObject({ verdict: 'admitted', next: ['LTC'] });
    expect(parseSummary({ run: 'r', verdict: 'running', role: 'STC' })?.role).toBe('STC');
    expect(parseJobs({ jobs: [{ id: 1, state: 'done', producer: 7 }] }).jobs[0]?.producer).toBe(7);
    expect(parseJobs({ jobs: [{ id: 1, state: 'done' }] }).jobs[0]?.producer).toBeNull();
  });

  it('lists a run once, with its jobs, and a job of no run on its own', () => {
    const jobs = [
      job({ id: 1, producer: 7, state: 'done', ended: 50 }),
      job({ id: 2, producer: 7, state: 'running' }),
      job({ id: 3, producer: null, state: 'running', created: 200 }),
      job({ id: 4, producer: 9, state: 'done', ended: 60 }),
    ];
    const rows = listRows([run({ jobs: [1, 2, 8] })], jobs);
    expect(rows.running.map((r) => (r.kind === 'run' ? `run ${r.run.id}` : r.job.id))).toEqual([
      'run 7',
      3,
    ]);
    const first = rows.running[0];
    expect(first?.kind === 'run' ? first.jobs.map((j) => j.id) : []).toEqual([1, 2]);
    // a job whose run the list does not hold stands on its own
    expect(rows.done.map((r) => (r.kind === 'job' ? r.job.id : 0))).toEqual([4]);
  });

  it('folds like jobs of no run, but not one with a summary or a failed unit', () => {
    const like = (id: number, over: Partial<Job> = {}) =>
      job({ id, name: 'screen', kind: 'batch', state: 'done', ended: id, ...over });
    const rows = listRows(
      [],
      [
        like(1),
        like(2),
        like(3, { units: { failed: 1 } }),
        like(4, { summary: summary({}) }),
        like(5),
      ],
    );
    expect(rows.done.map((r) => (r.kind === 'job' ? r.folded.map((j) => j.id) : []))).toEqual([
      [5, 2, 1],
      [4],
      [3],
    ]);
  });

  it('puts a run of one queued job under Queued alone, and every queued job there', () => {
    const queued = job({ id: 5, producer: 7, state: 'queued' });
    const rows = listRows([run({ jobs: [5] })], [queued]);
    expect(rows.running).toEqual([]);
    expect(rows.queued).toEqual([queued]);
  });

  it("shows a run of one job and no summary as its job's row", () => {
    const one = job({ id: 5, producer: 7 });
    expect(runAsJob({ kind: 'run', run: run({ jobs: [5] }), jobs: [one], at: 0 })).toBe(one);
    const own = run({ jobs: [5], summary: summary({ verdict: 'running' }) });
    expect(runAsJob({ kind: 'run', run: own, jobs: [one], at: 0 })).toBeNull();
  });

  it("names a run by its summary's sides, then a job's, then its label, and its kind by its tool", () => {
    const named = job({ summary: summary({ candidate: 'c.engine', base: 'd.engine' }) });
    expect(runTitle(run({ summary: summary({}) }), [])).toBe('a.engine vs b.engine');
    expect(runTitle(run({}), [named])).toBe('c.engine vs d.engine');
    expect(runTitle(run({}), [job({ summary: null })])).toBe('admit-a-vs-b-1');
    expect(runKind(run({}))).toBe('Admission');
    expect(runKind(run({ tool: 'pool', label: 'race-x' }))).toBe('Race');
    expect(runKind(run({ tool: 'spsa', label: 'spsa-1' }))).toBe('Tune');
  });

  it('tags a run by its state over a stale verdict, and by its own verdict once done', () => {
    const stale = summary({ verdict: 'running' });
    expect(runTag(run({ state: 'stopped', summary: stale }), []).text).toBe('Stopped');
    expect(runTag(run({ state: 'running', attempts: 2 }), []).text).toBe('Restarted 2');
    expect(runTag(run({ state: 'failed' }), []).tone).toBe('tone-bad');
    expect(runTag(run({ state: 'done', summary: summary({ verdict: 'admitted' }) }), [])).toEqual({
      text: 'Admitted',
      tone: 'tone-good',
    });
    expect(
      runTag(run({ state: 'done' }), [job({ state: 'done', summary: summary({ verdict: 'H0' }) })])
        .text,
    ).toBe('H0');
  });

  it('chips a run by role, sharing a chip among neighbors of one role, then its roles to come', () => {
    const r = run({ summary: summary({ verdict: 'running', next: ['LTC'] }) });
    const chips = runChips(r, [
      job({
        id: 1,
        state: 'done',
        summary: summary({
          role: 'Speed',
          llr: undefined,
          nelo: undefined,
          verdict: 'done',
          line: 'SPEED 1.009',
        }),
      }),
      job({
        id: 2,
        state: 'done',
        summary: summary({
          role: 'Speed',
          llr: undefined,
          nelo: undefined,
          verdict: 'done',
          line: 'SPEED 1.000',
        }),
      }),
      job({ id: 3, state: 'running', summary: summary({ role: 'STC', verdict: 'running' }) }),
    ]);
    expect(chips.map((c) => [c.role, c.text, c.tone])).toEqual([
      ['Speed', 'SPEED 1.009 · SPEED 1.000', ''],
      ['STC', 'LLR 1.37', 'live'],
      ['LTC', '', 'next'],
    ]);
    // a job with no role is named by its id; an ended run shows no role to come
    const ended = runChips(
      run({ state: 'done', summary: summary({ verdict: 'rejected', next: ['LTC'] }) }),
      [
        job({
          id: 4,
          state: 'cancelled',
          summary: summary({ verdict: 'H0', nelo: { value: -3, ci: 4 } }),
        }),
      ],
    );
    expect(ended.map((c) => [c.role, c.text, c.tone])).toEqual([['4', 'H0 -3.0', 'bad']]);
  });

  it('counts a long group of one role instead of listing each result', () => {
    const probe = (id: number, verdict: string) =>
      job({ id, state: 'done', summary: { run: 'r', role: 'Probe', verdict, line: `host${id}` } });
    const chips = runChips(run({}), [
      probe(1, 'passed'),
      probe(2, 'passed'),
      probe(3, 'failed'),
      probe(4, 'passed'),
    ]);
    expect(chips.map((c) => [c.text, c.tone])).toEqual([['3 Passed · 1 Failed', 'bad']]);
  });

  it('notes a run that failed, one that restarted, and one that ended uncollected', () => {
    const texts = runNotices([
      run({ id: 1, state: 'failed', note: 'exit 1', jobs: [10], collected: true }),
      run({ id: 2, state: 'running', attempts: 1, note: 'exit SIGKILL, restarting' }),
      run({ id: 3, state: 'done', collected: false }),
      run({ id: 4, state: 'done', collected: true }),
    ]).map((n) => `${n.where}: ${n.text}`);
    expect(texts).toEqual([
      'run 1: failed: exit 1',
      'run 2: restarted 1×: exit SIGKILL, restarting',
      'run 3: done, not collected',
    ]);
  });
});

describe("a run's chips and a host's columns", () => {
  it("shows a job's short result on its chip over its line", () => {
    const s = parseSummary({
      run: 'r',
      role: 'Speed',
      verdict: 'done',
      line: 'node SPEED 1.009 on alpha',
      result: 'node 1.009',
    });
    expect(s?.result).toBe('node 1.009');
    expect(
      runChips(run({}), [job({ id: 1, state: 'done', summary: s })]).map((c) => c.text),
    ).toEqual(['node 1.009']);
    const queued = (id: number) =>
      job({ id, state: 'queued', summary: { run: 'r', role: 'Speed', verdict: 'running' } });
    expect(runChips(run({}), [queued(2), queued(3)]).map((c) => c.text)).toEqual(['queued']);
  });

  it("writes a host's hours as a window, and nothing for none", () => {
    expect(hoursText(host({ hours: { from: 22 * 60, to: 10 * 60 + 5, zone: 'UTC' } }))).toBe(
      '22:00–10:05',
    );
    expect(hoursText(host({ hours: null }))).toBe('');
  });
});
