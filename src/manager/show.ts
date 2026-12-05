/** How the manager view writes a host and a job for a reader: shared by Jobs, Hosts and the header. */
import type { ReadHost, Job, Run, Standing, Summary, TunedValue, Wait } from './api.ts';
import { clockText, count, sentence, signed } from '../ui/format.ts';

type Tone = 'accent' | 'live' | 'bad' | 'good' | 'warn';

/** a job's units, less the cancelled ones, which no host will play */
export const unitsPlanned = (j: Job): number =>
  (j.units.queued ?? 0) + (j.units.running ?? 0) + (j.units.done ?? 0) + (j.units.failed ?? 0);

/** a job's bar: units done, failed and in play, as shares of its planned units */
export function unitParts(j: Job): { share: number; tone: Tone }[] {
  const all = unitsPlanned(j);
  if (all === 0) return [];
  const share = (n: number | undefined) => (100 * (n ?? 0)) / all;
  return [
    { share: share(j.units.done), tone: 'accent' as const },
    { share: share(j.units.failed), tone: 'bad' as const },
    { share: share(j.units.running), tone: 'live' as const },
  ].filter((p) => p.share > 0);
}

/** `923 of 6,252 units` */
export const unitsText = (j: Job): string =>
  `${count(j.units.done ?? 0)} of ${count(unitsPlanned(j))} unit${unitsPlanned(j) === 1 ? '' : 's'}`;

/** when a running job should end: `≈ 10:05`, or `by 10:05` when its unit count is a ceiling; '' with no estimate */
export const endText = (j: Job, now: number): string =>
  j.endsAt === null ? '' : `${j.atMost ? 'by' : '≈'} ${clockText(j.endsAt, now)}`;

/**
 * A host's wait in a few words, as a job's line groups the hosts by it: `behind 1087`, `full`. '' when nothing
 * but the job's own units holds it: its next unit starts at the host's next claim, or it runs all it may there.
 */
function waitWords(w: Wait): string {
  switch (w.by) {
    case 'host':
      return w.condition;
    case 'filter':
      return w.filter === 'concurrency' ? '' : w.reason;
    case 'ahead':
      return `behind ${w.job}`;
    case 'heads':
      return w.full === null ? 'busy' : 'full';
    case 'start':
      return '';
  }
}

/** a host's wait as the job page's host table shows it: its few words, and a full host's units against its cap */
export const waitCell = (w: Wait | undefined): string =>
  w === undefined
    ? ''
    : w.by === 'heads' && w.full !== null
      ? `full ${w.full.runs}/${w.full.cap}`
      : waitWords(w);

/** the hosts' waits for a job's queued units, one line per host in the manager's words, for a tooltip */
export const waitingDetail = (j: Job): string =>
  (j.units.queued ?? 0) === 0
    ? ''
    : Object.entries(j.waiting ?? {})
        .map(([host, w]) => `${host}: ${w.text}`)
        .join('\n');

/**
 * Why a job's queued units wait, in one line: each reason with how many hosts give it, `behind 1087 on 6 hosts`,
 * or the host's name when one does.
 */
export function waitingText(j: Job): string {
  // with no unit queued nothing waits, whatever each host says of the job
  if ((j.units.queued ?? 0) === 0) return '';
  const by = new Map<string, string[]>();
  for (const [host, w] of Object.entries(j.waiting ?? {})) {
    const words = waitWords(w);
    if (words !== '') by.set(words, [...(by.get(words) ?? []), host]);
  }
  return [...by]
    .map(
      ([words, hosts]) => `${words} on ${hosts.length === 1 ? hosts[0] : `${hosts.length} hosts`}`,
    )
    .join(' · ');
}

/**
 * what a job plays, as its producer names it: `candidate vs base`, or a race's `Round robin of 3 against base`; any
 * other job keeps its name
 */
export function jobTitle(j: Job): string {
  const s = j.summary;
  if (s?.race && s.base) {
    // a round robin's reads are its fit's, in Elo; a star race's are nElo
    const kind = s.race.unit === 'Elo' ? 'Round robin' : 'Race';
    return `${kind} of ${s.race.candidates.length} against ${s.base}`;
  }
  return s?.candidate && s.base ? `${s.candidate} vs ${s.base}` : j.name;
}

/** a job's test and clock in its producer's words: `nElo [0, 10] · 6+0.06`; '' when it names neither */
export const testText = (j: Job): string =>
  [j.summary?.test ?? '', j.summary?.tc ?? ''].filter((t) => t !== '').join(' · ');

/** where a job's run stands: its producer's own line, or `nElo +3.1 ± 4.2 · 3,692 games`; '' before its first game */
export function outcomeText(j: Job): string {
  const s = j.summary;
  if (s === null) return '';
  if (s.line) return s.line;
  if (s.games === undefined || s.games === 0) return '';
  const games = `${count(s.games)} game${s.games === 1 ? '' : 's'}`;
  return s.nelo === undefined
    ? games
    : `nElo ${signed(s.nelo.value)} ± ${s.nelo.ci.toFixed(1)} · ${games}`;
}

/** a job kind formatted for a tag: uppercase acronyms (`SPRT`, `SPSA`), else sentence case */
export function kindTag(kind: string): string {
  const lower = kind.toLowerCase();
  if (lower === 'sprt' || lower === 'spsa') return lower.toUpperCase();
  return sentence(kind);
}

/** an ended run's verdict in its producer's word, with its tag's tone; null while it runs, and with no summary */
export const verdictTag = (j: Job): { text: string; tone: string } | null => summaryTag(j.summary);

/** a summary's verdict as verdictTag words it, for a job's summary or a run's own */
function summaryTag(s: Summary | null): { text: string; tone: string } | null {
  const v = s?.verdict ?? '';
  if (v === '' || v === 'running') return null;
  const tone =
    v === 'H1' || v.startsWith('admitted')
      ? 'tone-good'
      : v === 'H0' || v.startsWith('rejected')
        ? 'tone-bad'
        : v === 'interrupted'
          ? 'tone-warn'
          : 'tone-dim';
  return { text: sentence(v), tone };
}

/** a job's one word for a tag: its run's verdict, or else its state, with `Stopped` for a job whose queued units were dropped */
export function statusTag(j: Job): { text: string; tone: string } {
  return (
    verdictTag(j) ?? {
      text: j.state === 'cancelled' ? 'Stopped' : sentence(j.state),
      tone: j.state === 'running' ? 'tone-accent' : 'tone-dim',
    }
  );
}

/** an SPRT's LLR as its verdict reads it: at the decision once there is one, so it stays past the bound it crossed */
export function verdictLlr(s: Summary): NonNullable<Summary['llr']> | null {
  return s.llr && s.decision ? { ...s.llr, value: s.decision.llr } : (s.llr ?? null);
}

/**
 * The LLR card's line once units that ended after the decision added pairs: where the decision was, and the LLR over
 * every pair. `at 798 pairs · 2.70 over all`; '' when the final counts are the decision's.
 */
export function decisionText(s: Summary): string {
  if (!s.llr || !s.decision || s.games === undefined || s.games / 2 <= s.decision.pairs) return '';
  return `at ${count(s.decision.pairs)} pairs · ${s.llr.value.toFixed(2)} over all`;
}

/** a run's setup in one line, from what its producer names: `nElo [0, 10] · 6+0.06 · Hash 2 · 8moves_v3.pgn · SPEED 0.998` */
export const setupText = (s: Summary): string =>
  [
    s.test,
    s.tc,
    s.hash === undefined ? '' : `Hash ${s.hash}`,
    s.book,
    s.speed === undefined ? '' : `SPEED ${s.speed}`,
  ]
    .filter((t) => t !== undefined && t !== '')
    .join(' · ');

/**
 * When a running job should end, for its page: by its SPRT's pace when its producer gives one, and by its units.
 * `≈ 10:05 at the LLR's pace · by 13:40 at the latest`
 */
export function endsText(j: Job, now: number): string {
  const pace = j.summary?.pace;
  const byUnits = j.endsAt === null ? '' : endText(j, now);
  if (j.state !== 'running') return byUnits;
  const byPace = pace === undefined ? '' : `≈ ${clockText(pace.at, now)} (LLR pace)`;
  const maxEnd = j.endsAt === null ? '' : `max ${clockText(j.endsAt, now)}`;
  return [byPace, j.atMost ? maxEnd : byUnits].filter((t) => t !== '').join(' · ');
}

/** a unit's mean time on a host: `1 min 50 s`, `45 s`; a dash before the host has played one */
export function unitTimeText(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * That a running job is finishing, once every unit has started and only those in play are left; else ''. A job of
 * one unit says nothing of its last unit.
 */
export function finishingText(j: Job): string {
  const inPlay = j.units.running ?? 0;
  if (j.state === 'running' && (j.units.queued ?? 0) === 0 && inPlay > 0 && unitsPlanned(j) > 1)
    return inPlay === 1 ? 'finishing · 1 unit left' : `finishing · ${count(inPlay)} units left`;
  return '';
}

/** the line under a running job's units in a list: that it is finishing, else why its queued units wait */
export const unitsNote = (j: Job): string => finishingText(j) || waitingText(j);

/** a host's units in play, by job: `931×12 924×18` */
export const runningText = (h: ReadHost): string =>
  h.running.map((r) => `${r.job}×${r.units}`).join(' ');

/** how many units a host runs now */
export const runningUnits = (h: ReadHost): number => h.running.reduce((n, r) => n + r.units, 0);

/** a host's daily hours as `22:00–10:00`; empty for a host with none */
export function hoursText(h: ReadHost): string {
  if (!h.hours) return '';
  const at = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return `${at(h.hours.from)}–${at(h.hours.to)}`;
}

export interface Notice {
  severity: 'bad' | 'warn';
  where: string;
  to?: string;
  text: string;
}

/** what wants a look: a host that takes no work and says why, and a job's failed units */
export function notices(hosts: readonly ReadHost[], jobs: readonly Job[]): Notice[] {
  const out: Notice[] = [];
  for (const j of jobs) {
    const failed = j.units.failed ?? 0;
    if (failed > 0 && j.state !== 'done' && j.state !== 'cancelled')
      out.push({
        severity: 'bad',
        where: `job ${j.id}`,
        to: `/jobs/${j.id}`,
        text: `${count(failed)} unit${failed === 1 ? '' : 's'} failed`,
      });
  }
  for (const h of hosts) {
    if (h.condition === 'silent')
      out.push({ severity: 'bad', where: h.name, to: '/hosts', text: `silent: ${h.reason}` });
    // a host closed by its own hours is on schedule, so it is no notice
    else if (
      h.condition !== 'open' &&
      h.condition !== 'allocated' &&
      !h.reason.startsWith('outside hours')
    )
      out.push({
        severity: 'warn',
        where: h.name,
        to: '/hosts',
        text: `${h.condition}: ${h.reason}`,
      });
  }
  return out;
}

/** the header's line: `6 of 7 hosts open · 3 jobs running` */
export function headline(hosts: readonly ReadHost[], jobs: readonly Job[]): string {
  const open = hosts.filter((h) => h.condition === 'open').length;
  const running = jobs.filter((j) => j.state === 'running' && !j.allocation).length;
  return `${open} of ${hosts.length} hosts open · ${running} job${running === 1 ? '' : 's'} running`;
}

/**
 * Why a read failed, for a reader. A page served over HTTPS cannot read an http address: the browser blocks it
 * before the request leaves, so the app says that and not "no answer".
 */
export function unreachableText(url: string, pageProtocol: string, error: string): string {
  if (pageProtocol === 'https:' && url.startsWith('http://'))
    return 'Browser blocks HTTP requests from an HTTPS page. Open the app over HTTP on your LAN.';
  return error.startsWith('the manager') ? error : `no answer from ${url}`;
}

/** where a number sits between two bounds, in percent, held to the track */
export const placeAt = (x: number, lo: number, hi: number): number =>
  hi > lo ? (100 * (Math.min(hi, Math.max(lo, x)) - lo)) / (hi - lo) : 50;

/** a tune's value as its table shows it: whole, or to a tenth while it sits between two */
export const tunedText = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));

/** how far a tune's value has moved from its start: `+170`, `-12.4` */
export function moveText(v: TunedValue): string {
  const d = Math.round((v.now - v.start) * 10) / 10;
  return signed(d, Number.isInteger(d) ? 0 : 1);
}

/**
 * The indexes of a tune's values in the order its table lists them: by how far each has moved as a share of its
 * range, or by the size of its effect, the largest first. A value without an effect goes last.
 */
export function tuneOrder(values: TunedValue[], by: 'move' | 'effect'): number[] {
  const key = (v: TunedValue) =>
    by === 'move'
      ? v.max > v.min
        ? Math.abs(v.now - v.start) / (v.max - v.min)
        : 0
      : v.effect === null
        ? -1
        : Math.abs(v.effect);
  const keys = values.map(key);
  return keys.map((_, i) => i).toSorted((a, b) => (keys[b] ?? 0) - (keys[a] ?? 0));
}

/** the Elo difference that a score implies: `points` of `games` against the same opponents; null at 0%, 100% or no games */
export function eloOfScore(points: number, games: number): number | null {
  const x = games > 0 ? points / games : 0;
  // + 0 turns an even score's -0 into 0
  return x > 0 && x < 1 ? -400 * Math.log10(1 / x - 1) + 0 : null;
}

/** a score as a share: `47.8%`; a dash with no games */
export const scoreText = (points: number, games: number): string =>
  games > 0 ? `${((100 * points) / games).toFixed(1)}%` : '—';

/**
 * The row of a gauntlet's rated player in a run's standings: the one player that is not an anchor, so every game
 * is between it and an anchor. Null for any other run, and without the points grid, which its results come from.
 */
export function gauntletRow(
  standings: readonly Standing[],
  points: readonly number[][] | undefined,
): number | null {
  const players = standings.flatMap((r, i) => (r.anchor ? [] : [i]));
  return players.length === 1 && standings.length > 1 && points?.length === standings.length
    ? (players[0] ?? null)
    : null;
}

/** one anchor's part of a gauntlet: the rated player's points against it, of the anchor's games, which are all against that player */
export interface AgainstAnchor {
  name: string;
  games: number;
  points: number;
  elo: number | null;
}

/** the rated player's result against each anchor, in the standings' order (gauntletRow) */
export function againstAnchors(
  standings: readonly Standing[],
  points: readonly number[][],
  rated: number,
): AgainstAnchor[] {
  return standings.flatMap((r, j) => {
    if (j === rated) return [];
    const p = points[rated]?.[j] ?? 0;
    return [{ name: r.name, games: r.games, points: p, elo: eloOfScore(p, r.games) }];
  });
}

// ─── Runs ───────────────────────────────────────────────────────────────────

/**
 * A row of the Jobs list: a run with the jobs of it that the jobs read holds, in the run's order; or a job of no
 * listed run, with the like jobs folded into its row (`folded`, the row's job first).
 */
export type ListRow =
  | { kind: 'run'; run: Run; jobs: Job[]; at: number }
  | { kind: 'job'; job: Job; folded: Job[]; at: number };

const RUNNING_RUN = new Set(['running', 'stopping']);
/** that a run still runs: it shows under Running, and its state words its tag */
export const runRunning = (r: Run): boolean => RUNNING_RUN.has(r.state);

/**
 * A run that the list shows as its one job's row: one job, and no summary of its own, as a match or a tune has.
 * Its job's summary then says all the run's own would.
 */
export const runAsJob = (row: ListRow & { kind: 'run' }): Job | null =>
  row.jobs.length === 1 && row.run.summary === null ? (row.jobs[0] ?? null) : null;

/** jobs that read the same in a list, so one row stands for them all: like name, kind and state, no summary and no failed unit */
const foldKey = (j: Job): string | null =>
  j.summary === null && (j.units.failed ?? 0) === 0 ? `${j.name}\n${j.kind}\n${j.state}` : null;

/**
 * The Jobs list's panels from one read. Running: the runs that run and the running jobs of no run, oldest first.
 * Queued: every queued job, in the queue's order, since the queue orders jobs and not runs. Done: the ended runs
 * and the ended jobs of no run, newest first, with like jobs folded. A run of one job that is queued waits under
 * Queued alone.
 */
export function listRows(
  runs: readonly Run[],
  jobs: readonly Job[],
): { running: ListRow[]; queued: Job[]; done: ListRow[] } {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const listed = new Set(runs.map((r) => r.id));
  const rows = runs.map((run): ListRow & { kind: 'run' } => ({
    kind: 'run',
    run,
    jobs: run.jobs.flatMap((id) => byId.get(id) ?? []),
    at: run.ended ?? run.started,
  }));
  const own = jobs.filter((j) => j.producer === null || !listed.has(j.producer));
  const running: ListRow[] = [
    ...rows.filter((r) => runRunning(r.run) && runAsJob(r)?.state !== 'queued'),
    ...own
      .filter((j) => j.state === 'running')
      .map((j): ListRow => ({ kind: 'job', job: j, folded: [j], at: j.created })),
  ].toSorted((a, b) => a.at - b.at);
  const folds = new Map<string, Job[]>();
  const ended: ListRow[] = [];
  const endedOwn = own
    .filter((j) => j.state === 'done' || j.state === 'cancelled')
    .toSorted((a, b) => (b.ended ?? 0) - (a.ended ?? 0));
  for (const j of endedOwn) {
    const key = foldKey(j);
    const fold = key === null ? undefined : folds.get(key);
    if (fold) fold.push(j);
    else {
      const row: ListRow = { kind: 'job', job: j, folded: [j], at: j.ended ?? 0 };
      if (key !== null) folds.set(key, row.folded);
      ended.push(row);
    }
  }
  return {
    running,
    queued: jobs.filter((j) => j.state === 'queued'),
    done: [...rows.filter((r) => !runRunning(r.run)), ...ended].toSorted((a, b) => b.at - a.at),
  };
}

/** what a run plays, as its own summary or its first job that names two sides puts it; else its label */
export function runTitle(r: Run, jobs: readonly Job[]): string {
  const s = r.summary;
  if (s?.candidate && s.base) return `${s.candidate} vs ${s.base}`;
  const named = jobs.find((j) => j.summary?.candidate && j.summary.base);
  return named ? jobTitle(named) : r.label;
}

const TOOLS: Record<string, string> = {
  admit: 'Admission',
  calibrate: 'Rating',
  batch: 'Batch',
  datagen: 'Data generation',
  'tb-suite': 'Tablebase suite',
  'mate-suite': 'Conversion suite',
};

/** a run's kind for its tag, from its tool: `Admission`, `Race`, `Tune` */
export function runKind(r: Run): string {
  if (r.tool === 'pool') return r.label.startsWith('race-') ? 'Race' : 'Match';
  if (r.tool === 'spsa') return r.label.startsWith('screen-') ? 'Screen' : 'Tune';
  return TOOLS[r.tool] ?? sentence(r.tool);
}

/**
 * A run's one word for its tag. Its state holds while it runs, after a restart, and once it stopped or failed,
 * whatever its summary still says; a run that ended well shows its own verdict, or its one job's.
 */
export function runTag(r: Run, jobs: readonly Job[]): { text: string; tone: string } {
  switch (r.state) {
    case 'running':
      return r.attempts > 0
        ? { text: `Restarted ${r.attempts}`, tone: 'tone-warn' }
        : { text: 'Running', tone: 'tone-accent' };
    case 'stopping':
      return { text: 'Stopping', tone: 'tone-warn' };
    case 'stopped':
      return { text: 'Stopped', tone: 'tone-warn' };
    case 'failed':
      return { text: 'Failed', tone: 'tone-bad' };
  }
  const own = summaryTag(r.summary);
  if (own) return own;
  const one = jobs.length === 1 ? jobs[0] : undefined;
  return one ? statusTag(one) : { text: sentence(r.state), tone: 'tone-dim' };
}

/** that a run ended and its outputs and rows are still in the manager's folder, for tools/queue.ts collect */
export const notCollected = (r: Run): boolean => !runRunning(r) && !r.collected;

/** the job of a run that plays now, whose bar and LLR the run's row shows; null when none plays */
export const liveJob = (jobs: readonly Job[]): Job | null =>
  jobs.find((j) => j.state === 'running') ?? null;

/** a run's time on its row: when its job in play should end, or when it ended */
export function runEndText(r: Run, jobs: readonly Job[], now: number): string {
  if (runRunning(r)) {
    const live = liveJob(jobs);
    return live ? endText(live, now) : '';
  }
  return r.ended === null ? '' : clockText(r.ended, now);
}

/** a chip on a run's row: one job, or several of one role side by side, or a role still to come */
export interface Chip {
  role: string;
  /** the jobs it stands for, each with a page; none for a role still to come */
  jobs: Job[];
  text: string;
  tone: 'good' | 'bad' | 'live' | 'dim' | 'next' | '';
}

/** a job's result on its chip: an SPRT's verdict and nElo, or its LLR while it plays; else its producer's line */
function chipValue(j: Job): string {
  const s = j.summary;
  if (j.state === 'queued') return 'queued';
  // a job cancelled while it ran keeps its last summary, which still says it runs
  if (j.state === 'cancelled' && (s?.verdict ?? 'running') === 'running') return 'Stopped';
  if (s?.llr && (s.verdict === 'running' || s.verdict === ''))
    return `LLR ${verdictLlr(s)?.value.toFixed(2) ?? ''}`;
  if (s?.nelo && (s.verdict === 'H1' || s.verdict === 'H0'))
    return `${s.verdict} ${signed(s.nelo.value)}`;
  if (s?.result) return s.result;
  if (s?.line) return s.line;
  if (j.state === 'running') return unitsText(j);
  return s?.verdict ? sentence(s.verdict) : j.state === 'cancelled' ? 'Stopped' : sentence(j.state);
}

/** how a job's chip is toned: in play, by its verdict's word, or dim once stopped with none */
function chipTone(j: Job): Chip['tone'] {
  if (j.state === 'running' || j.state === 'queued') return 'live';
  const v = (j.summary?.verdict ?? '').toLowerCase();
  if (v === 'h1' || v.startsWith('admitted') || v === 'passed') return 'good';
  if (v === 'h0' || v.startsWith('rejected') || v === 'failed' || (j.units.failed ?? 0) > 0)
    return 'bad';
  return j.state === 'cancelled' && (v === '' || v === 'running') ? 'dim' : '';
}

/** a group of this many jobs of one role or more shows counts, not each job's result */
const COUNTED = 4;

/**
 * A run's chips, in its jobs' order: each job by its role, which its producer posts, else by its id. Neighbors of one
 * role share a chip, as a run's two speed reads do; a role still to come follows, faint, while the run runs.
 */
export function runChips(r: Run, jobs: readonly Job[]): Chip[] {
  const groups: { role: string; jobs: Job[] }[] = [];
  for (const j of jobs) {
    const role = j.summary?.role;
    const last = groups.at(-1);
    if (role !== undefined && last?.role === role) last.jobs.push(j);
    else groups.push({ role: role ?? String(j.id), jobs: [j] });
  }
  const chips = groups.map(({ role, jobs: js }): Chip => {
    const tones = js.map(chipTone);
    const tone = tones.includes('live')
      ? 'live'
      : tones.includes('bad')
        ? 'bad'
        : tones.every((t) => t === 'good')
          ? 'good'
          : tones.every((t) => t === 'dim')
            ? 'dim'
            : '';
    // two jobs with one value, as two queued reads, show it once
    if (js.length < COUNTED)
      return { role, jobs: js, text: [...new Set(js.map(chipValue))].join(' · '), tone };
    // counted by verdict, since each job's line is its own (a probe's is its host)
    const counts = new Map<string, number>();
    for (const j of js) {
      const v = j.summary?.verdict ? sentence(j.summary.verdict) : chipValue(j);
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return { role, jobs: js, text: [...counts].map(([v, n]) => `${n} ${v}`).join(' · '), tone };
  });
  const next = runRunning(r) ? (r.summary?.next ?? []) : [];
  return [...chips, ...next.map((role): Chip => ({ role, jobs: [], text: '', tone: 'next' }))];
}

/** what wants a look in the runs: one that restarted after a failure, one that failed, and one that ended uncollected */
export function runNotices(runs: readonly Run[]): Notice[] {
  const out: Notice[] = [];
  for (const r of runs) {
    const last = r.jobs.at(-1);
    const to = last === undefined ? undefined : `/jobs/${last}`;
    const where = `run ${r.id}`;
    if (r.state === 'failed')
      out.push({ severity: 'bad', where, to, text: `failed${r.note ? `: ${r.note}` : ''}` });
    else if (runRunning(r) && r.attempts > 0)
      out.push({
        severity: 'warn',
        where,
        to,
        text: `restarted ${r.attempts}×${r.note ? `: ${r.note}` : ''}`,
      });
    if (notCollected(r))
      out.push({ severity: 'warn', where, to, text: `${r.state}, not collected` });
  }
  return out;
}
