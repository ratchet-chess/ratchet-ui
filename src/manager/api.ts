/**
 * A ratchet-bench manager's read API, as this app reads it: `GET /hosts`, `GET /jobs`, `GET /jobs/<id>` and
 * `GET /producers`, plain JSON with no token. The manager picks the fields; the app shows them and computes no outcome. The answers' types
 * are the manager's own, from its wire file (`vendor/ratchet-bench/`).
 */
import type {
  Hours,
  RaceCandidate,
  RaceCurve,
  RacePairing,
  RaceParabola,
  RaceStandings,
  ReadHost,
  ReadHosts,
  ReadJob,
  ReadJobDetail,
  ReadProducer,
  ReadState,
  SeriesPoint,
  Standing,
  Summary,
  Wait,
} from '../../vendor/ratchet-bench/wire.ts';

export type {
  RaceCandidate,
  RaceCurve,
  RaceParabola,
  RaceStandings,
  ReadHost,
  SeriesPoint,
  Standing,
  Summary,
  Wait,
};

/**
 * A job as the app reads it: the wire's, with its kind as text. A manager newer than the copied wire may name a kind
 * the copy does not, and its jobs still list.
 */
export type Job = Omit<ReadJob, 'kind'> & { kind: string };
/** one job as its page reads it, with its kind as text (Job) */
export type JobDetail = Omit<ReadJobDetail, 'kind'> & { kind: string };

/**
 * A run: one producer the manager supervises, with the jobs it submitted, as `GET /producers` lists it. Its state is
 * text, so a state a newer manager names still lists.
 */
export type Run = Omit<ReadProducer, 'state'> & { state: string };

/** one value of an SPSA tune */
export type TunedValue = NonNullable<Summary['values']>[number];

/** a tune's values after its first `pairs` pairs, in the order of its summary's values */
export interface PathPoint {
  pairs: number;
  values: number[];
}

export interface Snapshot {
  /** the manager's clock at the read, in ms */
  at: number;
  hosts: ReadHost[];
  jobs: Job[];
  runs: Run[];
}

const CONDITIONS: ReadonlySet<string> = new Set([
  'open',
  'closed',
  'allocated',
  'retiring',
  'drained',
  'silent',
] satisfies ReadHost['condition'][]);
const STATES: ReadonlySet<string> = new Set([
  'queued',
  'running',
  'done',
  'cancelled',
] satisfies ReadState[]);
const isCondition = (v: unknown): v is ReadHost['condition'] =>
  typeof v === 'string' && CONDITIONS.has(v);
const isJobState = (v: unknown): v is ReadState => typeof v === 'string' && STATES.has(v);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** a text that is there, or undefined for an empty or absent one */
const some = (v: unknown): string | undefined => text(v) || undefined;
const number = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
/** a number that is there, or undefined */
const maybe = (v: unknown): number | undefined => number(v) ?? undefined;
const texts = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];

function fail(what: string): never {
  throw new Error(`the manager's answer has ${what}`);
}

/** a host's hours; null for a value of another shape */
function parseHours(v: unknown): Hours | null {
  if (!isObject(v)) return null;
  const [from, to] = [number(v.from), number(v.to)];
  return from === null || to === null || text(v.zone) === ''
    ? null
    : { from, to, zone: text(v.zone) };
}

/** the hosts of a `GET /hosts` answer; a row that is not a host fails the read, so a wrong address reads as one */
export function parseHosts(body: unknown): ReadHosts {
  if (!isObject(body) || !Array.isArray(body.hosts)) fail('no hosts');
  return {
    at: number(body.at) ?? Date.now(),
    hosts: body.hosts.map((h: unknown): ReadHost => {
      if (!isObject(h) || !text(h.name) || !isCondition(h.condition)) fail('a row that is no host');
      return {
        name: text(h.name),
        condition: h.condition,
        reason: text(h.reason),
        taints: texts(h.taints),
        attrs: texts(h.attrs),
        threads: number(h.threads),
        lastSeen: number(h.lastSeen),
        hours: parseHours(h.hours),
        ratio: number(h.ratio),
        running: (Array.isArray(h.running) ? h.running : []).flatMap((r: unknown) => {
          const job = isObject(r) ? number(r.job) : null;
          const units = isObject(r) ? number(r.units) : null;
          return job === null || units === null ? [] : [{ job, units }];
        }),
      };
    }),
  };
}

const estimate = (e: unknown): { value: number; ci: number } | undefined => {
  const value = isObject(e) ? number(e.value) : null;
  const ci = isObject(e) ? number(e.ci) : null;
  return value === null || ci === null ? undefined : { value, ci };
};

/** a job's summary as the manager returned it; a part of the wrong type reads as absent */
export function parseSummary(v: unknown): Summary | null {
  if (!isObject(v)) return null;
  const paceGames = isObject(v.pace) ? number(v.pace.games) : null;
  const paceAt = isObject(v.pace) ? number(v.pace.at) : null;
  const counts = Array.isArray(v.ptnml) ? v.ptnml.map(number) : [];
  const ptnml = counts.filter((n) => n !== null);
  const llr = isObject(v.llr)
    ? { value: number(v.llr.value), lower: number(v.llr.lower), upper: number(v.llr.upper) }
    : null;
  const decided = isObject(v.decision)
    ? { pairs: number(v.decision.pairs), llr: number(v.decision.llr) }
    : null;
  const own = isObject(v.ownSpeed) ? v.ownSpeed : null;
  const ownValue = number(own?.value);
  const ownCi = number(own?.ci);
  const ownGames = number(own?.games);
  const ownBy = own?.by === 'nodes' || own?.by === 'time' ? own.by : null;
  return {
    run: text(v.run),
    base: some(v.base),
    candidate: some(v.candidate),
    speed: maybe(v.speed),
    ownSpeed:
      ownValue === null || ownCi === null || ownGames === null || ownBy === null
        ? undefined
        : { value: ownValue, ci: ownCi, by: ownBy, games: ownGames },
    tc: some(v.tc),
    hash: some(v.hash),
    book: some(v.book),
    test: some(v.test),
    games: maybe(v.games),
    ptnml: ptnml.length === 5 && counts.length === 5 ? ptnml : undefined,
    nelo: estimate(v.nelo),
    elo: estimate(v.elo),
    llr:
      llr !== null && llr.value !== null && llr.lower !== null && llr.upper !== null
        ? { value: llr.value, lower: llr.lower, upper: llr.upper }
        : undefined,
    decision:
      decided !== null && decided.pairs !== null && decided.llr !== null
        ? { pairs: decided.pairs, llr: decided.llr }
        : undefined,
    verdict: text(v.verdict),
    pace: paceGames === null || paceAt === null ? undefined : { games: paceGames, at: paceAt },
    forfeits: some(v.forfeits),
    line: some(v.line),
    result: some(v.result),
    role: some(v.role),
    next: Array.isArray(v.next) ? texts(v.next) : undefined,
    values: Array.isArray(v.values) ? v.values.flatMap(tunedValue) : undefined,
    resolution: maybe(v.resolution),
    ...standingsOf(v.standings, v.points),
    race: raceOf(v.race),
  };
}

/** a race's candidate, or none for an entry of the wrong shape */
function raceCandidate(v: unknown): RaceCandidate[] {
  const games = isObject(v) ? number(v.games) : null;
  if (!isObject(v) || text(v.name) === '' || games === null) return [];
  const value = number(v.value);
  return [
    {
      name: text(v.name),
      games,
      read: estimate(v.read),
      gap: number(v.gap),
      out: some(v.out),
      ...(value === null ? {} : { value }),
    },
  ];
}

/** a race's curve, or none for one of the wrong shape; a parabola of the wrong shape is left out and the axis kept */
function raceCurve(v: unknown): RaceCurve | undefined {
  if (!isObject(v) || text(v.axis) === '') return undefined;
  const base = number(v.base);
  if (base === null && v.base !== null) return undefined;
  const parabola = raceParabola(v.parabola);
  return { axis: text(v.axis), base, ...(parabola ? { parabola } : {}) };
}

/** a value with its interval, each bound null where it is open */
const bounded = (v: unknown) =>
  isObject(v) ? { value: number(v.value), lo: number(v.lo), hi: number(v.hi) } : null;

/** a curve's parabola, or none for one of the wrong shape */
function raceParabola(v: unknown): RaceParabola | undefined {
  if (!isObject(v)) return undefined;
  const [center, chi2, df] = [number(v.center), number(v.chi2), number(v.df)];
  const coef = Array.isArray(v.coef) ? v.coef.map(number) : [];
  const cov = Array.isArray(v.cov) ? v.cov.map((r) => (Array.isArray(r) ? r.map(number) : [])) : [];
  const [peak, width] = [bounded(v.peak), bounded(v.width)];
  const edge = v.edge === 'low' || v.edge === 'high' || v.edge === null ? v.edge : undefined;
  const full = (xs: (number | null)[]): xs is [number, number, number] =>
    xs.length === 3 && xs.every((x) => x !== null);
  if (center === null || chi2 === null || df === null || peak === null || width === null)
    return undefined;
  if (!full(coef) || cov.length !== 3 || !cov.every(full) || edge === undefined) return undefined;
  return { center, coef, cov, chi2, df, peak, width, edge };
}

/**
 * A race's standings. Its pairings are kept only when every candidate reads, so after a candidate of the wrong shape
 * is left out no pairing names the wrong one; a pairing that names no candidate is left out too.
 */
function raceOf(v: unknown): RaceStandings | undefined {
  if (!isObject(v) || (v.unit !== 'Elo' && v.unit !== 'nElo') || !Array.isArray(v.candidates))
    return undefined;
  const candidates = v.candidates.flatMap(raceCandidate);
  const games = isObject(v.drop) ? number(v.drop.games) : null;
  const at = isObject(v.drop) ? number(v.drop.at) : null;
  if (games === null || at === null) return undefined;
  const side = (x: number | null): x is number => x !== null && x >= -1 && x < candidates.length;
  const pairing = (p: unknown): RacePairing[] => {
    if (!isObject(p)) return [];
    const [a, b, n] = [number(p.a), number(p.b), number(p.games)];
    return side(a) && side(b) && n !== null
      ? [{ a, b, games: n, own: estimate(p.own), fit: estimate(p.fit) }]
      : [];
  };
  const whole = candidates.length === v.candidates.length;
  const chi2 = isObject(v.fit) ? number(v.fit.chi2) : null;
  const df = isObject(v.fit) ? number(v.fit.df) : null;
  return {
    unit: v.unit,
    candidates,
    drop: { games, at, open: isObject(v.drop) && v.drop.open === true },
    pairings: whole && Array.isArray(v.pairings) ? v.pairings.flatMap(pairing) : undefined,
    fit: chi2 === null || df === null ? undefined : { chi2, df },
    curve: raceCurve(v.curve),
  };
}

/** a row of a run's standings, or none for an entry of the wrong shape */
function standing(v: unknown): Standing[] {
  if (!isObject(v) || text(v.name) === '') return [];
  const [games, wins, draws, losses, points] = [v.games, v.wins, v.draws, v.losses, v.points].map(
    number,
  );
  if (games == null || wins == null || draws == null || losses == null || points == null) return [];
  const row = { games, wins, draws, losses, points };
  return [{ name: text(v.name), anchor: v.anchor === true, ...row, elo: number(v.elo) }];
}

/**
 * A run's standings and their grid. The grid is kept only when it is square over the rows, so its rows and
 * columns still name the standings' rows after a row of the wrong shape is left out.
 */
function standingsOf(rows: unknown, grid: unknown): Pick<Summary, 'standings' | 'points'> {
  if (!Array.isArray(rows)) return {};
  const standings = rows.flatMap(standing);
  const points =
    Array.isArray(grid) && standings.length === rows.length && grid.length === rows.length
      ? grid.map((r) => (Array.isArray(r) ? r.map(number) : []))
      : [];
  const square = points.every((r) => r.length === rows.length && r.every((x) => x !== null));
  return {
    standings,
    points:
      points.length > 0 && square ? points.map((r) => r.filter((x) => x !== null)) : undefined,
  };
}

/** a tune's value, or none for an entry of the wrong shape */
function tunedValue(v: unknown): TunedValue[] {
  if (!isObject(v)) return [];
  const [start, now, min, max] = [number(v.start), number(v.now), number(v.min), number(v.max)];
  if (text(v.name) === '' || start === null || now === null || min === null || max === null)
    return [];
  return [{ name: text(v.name), start, now, min, max, effect: number(v.effect) }];
}

/** a host's wait; null for a value of no known shape */
function parseWait(v: unknown): Wait | null {
  if (!isObject(v)) return null;
  const t = text(v.text);
  switch (v.by) {
    case 'host':
      return v.condition === 'silent' || v.condition === 'drained' || v.condition === 'closed'
        ? { by: 'host', condition: v.condition, text: t }
        : null;
    case 'filter':
      return { by: 'filter', filter: text(v.filter), reason: text(v.reason), text: t };
    case 'ahead': {
      const job = number(v.job);
      return job === null ? null : { by: 'ahead', job, waits: v.waits === true, text: t };
    }
    case 'heads': {
      const f = isObject(v.full) ? v.full : null;
      const runs = number(f?.runs);
      const cap = number(f?.cap);
      return {
        by: 'heads',
        reason: text(v.reason),
        full: runs === null || cap === null ? null : { runs, cap },
        text: t,
      };
    }
    case 'start':
      return { by: 'start', text: t };
    default:
      return null;
  }
}

/** a job's row; a value that is no job fails the read */
function parseJob(j: unknown): Job {
  const id = isObject(j) ? number(j.id) : null;
  if (!isObject(j) || id === null || !isJobState(j.state)) fail('a row that is no job');
  const units: Record<string, number> = {};
  if (isObject(j.units)) for (const [k, v] of Object.entries(j.units)) units[k] = number(v) ?? 0;
  const waiting: Record<string, Wait> = {};
  if (isObject(j.waiting))
    for (const [k, v] of Object.entries(j.waiting)) {
      const w = parseWait(v);
      if (w !== null) waiting[k] = w;
    }
  return {
    id,
    name: text(j.name),
    label: text(j.label) || null,
    producer: number(j.producer),
    kind: text(j.kind),
    priority: number(j.priority) ?? 0,
    allocation: j.allocation === true,
    exclusive: j.exclusive === true,
    state: j.state,
    hosts: texts(j.hosts),
    units,
    created: number(j.created) ?? 0,
    ended: number(j.ended),
    waiting: isObject(j.waiting) ? waiting : null,
    endsAt: number(j.endsAt),
    atMost: j.atMost === true,
    summary: parseSummary(j.summary),
    summaryAt: number(j.summaryAt),
  };
}

/** the jobs of a `GET /jobs` answer */
export function parseJobs(body: unknown): { at: number; jobs: Job[] } {
  if (!isObject(body) || !Array.isArray(body.jobs)) fail('no jobs');
  return { at: number(body.at) ?? Date.now(), jobs: body.jobs.map(parseJob) };
}

/** the runs of a `GET /producers` answer; a row that is no run is left out */
export function parseRuns(body: unknown): Run[] {
  if (!isObject(body) || !Array.isArray(body.producers)) fail('no producers');
  return body.producers.flatMap((p: unknown): Run[] => {
    const id = isObject(p) ? number(p.id) : null;
    if (!isObject(p) || id === null || text(p.state) === '') return [];
    return [
      {
        id,
        tool: text(p.tool),
        label: text(p.label),
        state: text(p.state),
        attempts: number(p.attempts) ?? 0,
        note: text(p.note) || null,
        started: number(p.started) ?? 0,
        ended: number(p.ended),
        collected: p.collected === true,
        jobs: (Array.isArray(p.jobs) ? p.jobs.map(number) : []).filter((n) => n !== null),
        summary: parseSummary(p.summary),
        summaryAt: number(p.summaryAt),
      },
    ];
  });
}

/** a point of a job's series; null without its pairs */
function seriesPoint(p: unknown): SeriesPoint | null {
  const pairs = isObject(p) ? number(p.pairs) : null;
  if (!isObject(p) || pairs === null) return null;
  const values = Array.isArray(p.values) ? p.values.map(number) : [];
  return {
    pairs,
    llr: maybe(p.llr),
    nelo: estimate(p.nelo),
    elo: estimate(p.elo),
    values:
      values.length === 0 || values.some((x) => x === null)
        ? undefined
        : values.filter((x) => x !== null),
  };
}

/** the job of a `GET /jobs/<id>` answer; a row or a point of the wrong shape is left out */
export function parseJobDetail(body: unknown): JobDetail {
  if (!isObject(body) || !isObject(body.job)) fail('no job');
  const j = body.job;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return {
    ...parseJob(j),
    byHost: list(j.byHost).flatMap((h): ReadJobDetail['byHost'] =>
      isObject(h) && text(h.host) !== ''
        ? [
            {
              host: text(h.host),
              done: number(h.done) ?? 0,
              running: number(h.running) ?? 0,
              failed: number(h.failed) ?? 0,
              concurrency: number(h.concurrency),
              unitMs: number(h.unitMs),
            },
          ]
        : [],
    ),
    failed: list(j.failed).flatMap((f): ReadJobDetail['failed'] =>
      isObject(f) ? [{ seq: text(f.seq), host: text(f.host) || null, exit: number(f.exit) }] : [],
    ),
    series: list(j.series).flatMap((p) => seriesPoint(p) ?? []),
  };
}

/** a tune's values over its run, from the points of its series that hold them */
export const tunePath = (series: readonly SeriesPoint[]): PathPoint[] =>
  series.flatMap((p) => (p.values === undefined ? [] : [{ pairs: p.pairs, values: p.values }]));

/** `url` with no slash at its end, or '' when it is no valid http(s) base address */
export function managerBase(url: string): string {
  const u = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u) || /\s/.test(u)) return '';
  try {
    const parsed = new URL(u);
    if (parsed.search || parsed.hash) return '';
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * One read of the manager: its hosts, its jobs and its runs. It throws when one fails, except that a manager with no
 * runs route reads as one with no runs, so its jobs list as before.
 */
export async function readManager(url: string, signal?: AbortSignal): Promise<Snapshot> {
  const get = async (path: string): Promise<unknown> => {
    const r = await fetch(`${url}${path}`, { signal, cache: 'no-store' });
    if (path === '/producers' && r.status === 404) return { producers: [] };
    if (!r.ok) throw new Error(`the manager answered ${r.status} for ${path}`);
    return r.json() as Promise<unknown>;
  };
  const [h, j, p] = await Promise.all([get('/hosts'), get('/jobs'), get('/producers')]);
  const hosts = parseHosts(h);
  return { at: hosts.at, hosts: hosts.hosts, jobs: parseJobs(j).jobs, runs: parseRuns(p) };
}

/** one read of one job; null when the manager has no such job */
export async function readJob(
  url: string,
  id: number,
  signal?: AbortSignal,
): Promise<JobDetail | null> {
  const r = await fetch(`${url}/jobs/${id}`, { signal, cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`the manager answered ${r.status} for job ${id}`);
  return parseJobDetail(await (r.json() as Promise<unknown>));
}
