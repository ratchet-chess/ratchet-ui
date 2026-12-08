/**
 * The queue's wire: every value that crosses a socket between the manager (tools/queue/manager.ts), its agents
 * (tools/queue/agent.ts), the tools and the CLI (tools/queue/client.ts, tools/queue.ts), and the read API that
 * ratchet-ui's manager view reads. Types only, with no import and no runtime code, so a copy of this file is all
 * another program needs to speak to the manager. Import it with `import type`: the manager's image holds manager.ts
 * alone, and type imports are erased.
 */

/** what decides which work a job may share a host with, and whether a host's hours bound it */
export type Kind = "wallclock" | "nodeclock" | "batch" | "measurement";

/** a host's values for one job: its concurrency, its runners' limits, and template values */
export interface Params {
  /** units of this job the host runs at once; a wall-clock job's also cap the whole host while one of its units runs there; 0: none here, though its setup runs */
  concurrency?: number;
  memory?: string;
  cpuShares?: number;
  cpuset?: string;
  [value: string]: unknown;
}

/** a host's hours: the daily window in which it starts games, as minutes of the day in a time zone; `to` below `from` passes midnight */
export interface Hours { from: number; to: number; zone: string }

/** an image as every host runs it: its name in the registry (tools/ws.ts) */
export interface Image { ref: string }

/** what submitJob (tools/queue/client.ts) sends */
export interface JobSpec {
  name: string;
  /** the supervised producer that submitted it, so a producer started afresh can cancel what it left */
  producer?: number;
  /** names runs of like size, its budget included, so an estimate can use past runs */
  label?: string;
  /** true when the job usually stops early, as an SPRT does, so its units are only a ceiling */
  ceiling?: boolean;
  /** true for an allocation (tools/queue.ts alloc): one unit that holds its host until released */
  allocation?: boolean;
  /** true when the job has each host to itself while its units run there, whatever its kind */
  exclusive?: boolean;
  kind: Kind;
  priority?: number;
  /** a tree by its name, its path under the code export, published by tools/queue.ts or tools/engine.ts */
  tree: string;
  /** further trees the units need, such as a ladder's players from other commits */
  trees?: string[];
  /** per host, or "*" for every host without its own */
  images: Record<string, Image>;
  /** store paths mounted read-only in every runner, by their mount point */
  pins?: Record<string, string>;
  /**
   * a folder under each host's returns that holds this job's outputs instead of the returns themselves, so a
   * sandboxed run's outputs can be mounted into it apart from every other job's; one word of [a-z0-9-]
   */
  folder?: string;
  hosts: string[];
  /** attributes a host must carry for the job's units to run there */
  requires?: string[];
  /** taints the job accepts; submitJob (tools/queue/client.ts) adds those of every host the job names */
  tolerates?: string[];
  /**
   * argv run in the runner; {name} takes a param, a unit arg, or job, seq, host,
   * out, tree. A value may itself name another, once: a unit arg "tc={tc}" takes
   * the claiming host's tc.
   */
  argv: string[];
  /** argv run once per host, alone there, before the job's units */
  setup?: string[];
  /** per host, or "*" for every host; a host's posted params replace these */
  params?: Record<string, Params>;
  units: Record<string, unknown>[];
}

/**
 * A producer's running summary of its job, which a list of jobs shows beside the units. A match's is its run index
 * row (tools/runs.ts) with numbers as numbers, and the LLR for an SPRT. The read API serves it with no token, so it
 * names players as the index does and holds no command.
 *
 * A supervised producer may also post one of its own (ReadProducer's summary), when its outcome is no one job's, as an
 * admission chain's is. A producer of one job leaves it to that job's.
 */
export interface Summary {
  /** the run's name in the run index, or in the tool's log */
  run: string;
  /** what this job is in its producer's run, in a word or two (Speed, Suite, STC, LTC, Probe); a tool may post it on a job that is a whole run too */
  role?: string;
  base?: string;
  candidate?: string;
  /** the candidate's SPEED */
  speed?: number;
  /**
   * the match's own SPEED, read from the games it has played (tools/own-speed.ts): by nodes, each side's nodes over
   * its time; by time, the applied SPEED times the base's time over the candidate's, on the node clock only
   */
  ownSpeed?: { value: number; ci: number; by: "nodes" | "time"; games: number };
  tc?: string;
  hash?: string;
  book?: string;
  /** the test in the index's words: an SPRT's bounds, or a number of games */
  test?: string;
  games?: number;
  /** pair counts, from two losses to two wins */
  ptnml?: number[];
  nelo?: { value: number; ci: number };
  elo?: { value: number; ci: number };
  /** an SPRT's LLR and the two bounds that end it */
  llr?: { value: number; lower: number; upper: number };
  /** the pairs and LLR an SPRT's verdict rests on, from the read that stopped it; the final counts may hold more */
  decision?: { pairs: number; llr: number };
  /**
   * "running", then the run's end in a word. A match's is the verdict as the index holds it. A race, whose rows
   * each hold their own, ends as "race over" or "interrupted". A tool with no index row ends as tools/queue.ts's
   * header lists.
   */
  verdict: string;
  /** an SPRT's pace: the games left until the LLR reaches the bound its drift points at, and the time then, in ms */
  pace?: { games: number; at: number };
  forfeits?: string;
  /** the outcome in one line, for a job whose outcome is not one match's counts */
  line?: string;
  /** the outcome in a few words, for the job's chip in its run's row: `node 1.009`, `200/200 PASS` */
  result?: string;
  /** a producer's summary only: the roles of the jobs it may still submit, in order, such as a second SPRT stage */
  next?: string[];
  /**
   * An SPSA tune's values, in its tunables' order: each one's start and value now, its bounds, and its effect so far,
   * the side moved up against the side moved down in nElo. The effect is a slope read along the tune's path, not a
   * gain over the start, and it is null before a pair has gone either way.
   */
  values?: { name: string; start: number; now: number; min: number; max: number; effect: number | null }[];
  /** a tune's resolution: the 95% half-interval in nElo of a head-to-head over all its games, which an effect reads against */
  resolution?: number;
  /**
   * A run of more than two players, such as calibrate's, as a tournament stands: a row per player, by points and
   * then in the run's order, every player there from the start. It counts finished games only.
   */
  standings?: Standing[];
  /** points[i][j]: row i's points against row j, in the standings' order; absent when it would pass the manager's cap */
  points?: number[][];
  /** a race's standings (tools/race-standings.ts), beside the line it prints */
  race?: RaceStandings;
}

/** a race's standings at a read: each candidate over the base, the drop rule as it stands, and a round robin's pairings */
export interface RaceStandings {
  /** the reads' unit: a round robin's fit is in logistic Elo, a star race reads nElo against the base alone */
  unit: "Elo" | "nElo";
  /** the candidates: those left by their read, best first, then those dropped */
  candidates: RaceCandidate[];
  /**
   * The drop rule: a candidate drops once its gap passes `at`, but only while `open`, which needs every candidate left
   * to have `games` games.
   */
  drop: { games: number; at: number; open: boolean };
  /** a round robin's pairings, each candidate's with the base included; absent in a star race, and past the manager's cap */
  pairings?: RacePairing[];
  /** a round robin's fit residual: chi-square on its degrees of freedom, a check that strengths add along a path */
  fit?: { chi2: number; df: number };
  /** a round robin's curve over its axis (tools/curve.ts), when the race declared its values */
  curve?: RaceCurve;
}

/** a round robin's curve over its axis: the values the race declared, and the parabola its fit carries */
export interface RaceCurve {
  /** the constant or basis mode the values are of */
  axis: string;
  /** the base's value; null when the base has another form and is no point of the curve */
  base: number | null;
  /** the parabola; absent while the fit cannot carry one */
  parabola?: RaceParabola;
}

/** the parabola over a race's axis, with every interval at 95% */
export interface RaceParabola {
  /** Elo over the base at x is coef[0] + coef[1] (x - center) + coef[2] (x - center)^2 */
  center: number;
  coef: [number, number, number];
  /** the coefficients' covariance, for a band around the curve */
  cov: number[][];
  /** the parabola's residual chi-square on its degrees of freedom: whether a parabola explains the points */
  chi2: number;
  df: number;
  /**
   * The value where the curve peaks, and the values where its slope is within noise of flat. The value is null when
   * the curve is not concave; a bound is null where the interval is open.
   */
  peak: { value: number | null; lo: number | null; hi: number | null };
  /** how far from the peak the curve has fallen 1 Elo, on the axis; null where the curvature does not bound it */
  width: { value: number | null; lo: number | null; hi: number | null };
  /** the end of the values' range where the fitted curve is highest; null when its highest point is inside */
  edge: "low" | "high" | null;
}

/** one candidate of a race */
export interface RaceCandidate {
  name: string;
  /** its games over all its pairings */
  games: number;
  /** its read over the base with its 95% half-interval; absent before it has one */
  read?: { value: number; ci: number };
  /**
   * How near the drop rule has it: in a round robin, the leader's fitted lead over it in standard errors; in a star
   * race, the best lower bound minus its upper bound, in nElo. Null for the candidate the others are read against, for
   * a dropped one, and before a read.
   */
  gap: number | null;
  /** how it left the race, as `dropped at 1024 games`; absent while it races */
  out?: string;
  /** its value on the race's axis; absent when the race declared none, or when it is off the curve */
  value?: number;
}

/** one pairing of a round robin; its reads are a's over b */
export interface RacePairing {
  /** a candidate by its index in the standings' candidates, or -1 for the base */
  a: number;
  b: number;
  games: number;
  /** the pairing's own logistic Elo from its pair counts, with its 95% half-interval; absent before a pair */
  own?: { value: number; ci: number };
  /** the fit's difference of the two, with its 95% half-interval; absent before the fit */
  fit?: { value: number; ci: number };
}

/** one player's row in a run's standings */
export interface Standing {
  /** the name the player plays under in the games */
  name: string;
  /** true for an anchor, which a rating run holds at its published rating */
  anchor: boolean;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  /** the Elo difference to its opponents that its score implies; null before a game, and at 0% or 100% */
  elo: number | null;
}

/** a run after its first `pairs` finished pairs, one point of the series its charts draw: a match's statistics, or a tune's values */
export interface SeriesPoint {
  pairs: number;
  /** absent without an SPRT */
  llr?: number;
  /** absent in a tune */
  nelo?: { value: number; ci: number };
  elo?: { value: number; ci: number };
  /** a tune's values then, in the order of its summary's values */
  values?: number[];
}

/** a claimed unit, ready to run */
export interface Claim {
  id: number;
  /** which run of the unit this is; a heartbeat and a report name it, so a superseded run's reach no other */
  attempt: number;
  job: number;
  seq: string;
  /** every tree the unit mounts, the job's own first */
  trees: string[];
  image: Image;
  pins: Record<string, string>;
  /** the job's folder under the host's returns, or null for the returns themselves */
  folder: string | null;
  argv: string[];
  limits: { memory?: string; cpuShares?: number; cpuset?: string };
}

/** what status says of one host's unit times for a job: its concurrency, its own units' mean, and its label's past runs' mean with the last one's concurrency */
export interface Sizing { concurrency: number | null; own: { n: number; mean: number | null }; past: { n: number; mean: number | null; concurrency: number | null } }

/** a dated window beside a host's daily hours, as epoch ms; it opens the host to games once, then lapses (decision extra-hours) */
export interface Extra { from: number; to: number }

/** a host's units against the cap the kinds filter holds them to */
export interface Full { runs: number; cap: number }

/** a host's condition, one word, with its reason: silent, retiring, drained, closed (by its agent, or to games by its hours), allocated or open */
export interface Condition { condition: "silent" | "retiring" | "drained" | "allocated" | "closed" | "open"; reason: string }

/**
 * Why a job's queued units do not start on a host, as a claim there would decide now. `text` says it in one sentence;
 * the other fields say it in parts, for a reader that words it its own way.
 */
export type Wait = { text: string } & (
  /** the host takes no unit of any job: its agent is silent, the host is drained, or its agent claims nothing */
  | { by: "host"; condition: "silent" | "drained" | "closed" }
  /** a filter of the start rule passes the job by on this host */
  | { by: "filter"; filter: string; reason: string }
  /** a job ahead takes the host first; `waits` when that job itself waits for the host, else it takes the host's next place */
  | { by: "ahead"; job: number; waits: boolean }
  /** the job heads the queue here and waits for the host, so nothing behind it starts; `full` when the host is full */
  | { by: "heads"; reason: string; full: Full | null }
  /** its next unit starts at the host's next claim */
  | { by: "start" }
);

/**
 * A pin: each host's ratio, the factor on a protocol's clock that gives the host the nodes per game of a host of
 * ratio 1, as one measurement of tools/host-speed.ts gave them, against its reference host and scale. The newest pin
 * set is current; a run reads one when it starts and names its job, so a later pin changes no live run.
 */
export interface RatioPin { job: number; date: string; reference: string; scale: number; ratios: Record<string, number> }

/** a producer as tools/queue.ts start posts it, which the manager supervises (manager.ts § Producers) */
export interface ProducerSpec {
  /** its entry in tools/producers.ts */
  tool: string;
  /** the ratchet-bench tree it runs from, and its script there */
  tree: string;
  script: string;
  /** the command lines after the script: the first run's, and the one that resumes it */
  argv: string[];
  resume: string[];
  /** its run's label and state file, relative to the work folder */
  label: string;
  stateFile: string;
  /** the tool's own settings, by the names its entry lists */
  env: Record<string, string>;
  /** each book's file name and its sha256 in the code export's books/ */
  books: Record<string, string>;
  /** the files its arguments name, by their name in its work folder's inputs/, with their text */
  files?: Record<string, string>;
  /** the engine worktree it was started from, which collect writes into */
  from: string;
}

// The manager's holders (tools/queue/holders.ts): each token's holder has one scope. Admin and control holders call
// the control port, and agent holders the agents' port.

// A holder enrolls before it holds a token: it makes its own, sends POST /enroll on the port of its scope with no
// bearer, and sends the same request again until the answer is approved or expired. The owner approves the code
// that the pending answer shows, with an admin holder or over the control socket.

/** what a holder may do: admin, all that control may and the holder routes; control, steer the queue; agent, claim for its host */
export type Scope = "admin" | "control" | "agent";

/** POST /enroll's body, on the control port for control or admin, on the agents' port for an agent */
export interface EnrollRequest {
  /** a host's name for an agent; for a browser, a name its owner picks: [A-Za-z0-9][A-Za-z0-9_-]{0,31} */
  name: string;
  /** the holder's new token, which it keeps: 32 to 256 characters of [A-Za-z0-9_-] */
  token: string;
}

/**
 * POST /enroll's answer, by the token: pending until the owner approves its code; expired once its ten minutes pass,
 * so the holder makes a new token to ask again (decision pairing-expiry)
 */
export type EnrollAnswer =
  | { state: "pending"; code: string; expires: number }
  | { state: "approved"; name: string; scope: Scope }
  | { state: "expired" };

/** an enrollment request that waits for its approval, as POST /holders lists it */
export interface Pending {
  code: string;
  name: string;
  /** control for any request on the control port: approve with admin makes an admin */
  scope: Scope;
  /** the requester's LAN address, as the manager saw it */
  address: string | null;
  made: number;
  expires: number;
  /** a holder of this name is held, and approval replaces its token */
  replaces: boolean;
}

/** a held token's holder; its first and last use are null until it calls */
export interface Holder { name: string; scope: Scope; approved: number; firstUse: number | null; lastUse: number | null }

/** POST /holders, for an admin holder or the control socket */
export interface Holders { at: number; holders: Holder[]; pending: Pending[] }

/** POST /approve's body: a pending request's code; admin, only over the control socket, approves it as admin */
export interface Approve { code: string; admin?: boolean }

// A client's backups, on the control port only (tools/queue/manager.ts § Backups): opaque zips kept under the
// name of the holder that sent them. POST /backup sends one as the body, with content-type application/zip;
// POST /backup-get answers one's bytes.

/** one kept snapshot: its file name, which /backup-get takes, its size, and when it was sent, in ms */
export interface Backup { name: string; bytes: number; at: number }

/** POST /backups: the holder's snapshots, newest first, and the most bytes one may take, so a client refuses a larger one before it sends */
export interface Backups { at: number; max: number; backups: Backup[] }

/** POST /backup-get's body */
export interface BackupGet { name: string }

// The read API: GET only, no token, LAN-wide (tools/queue/manager.ts § The read API). It names hosts by name and
// holds no address, token or command.

/** a job as a list shows it: queued until its first unit starts, then running, then as the queue ended it */
export type ReadState = "queued" | "running" | "done" | "cancelled";

/** GET /hosts */
export interface ReadHosts { at: number; hosts: ReadHost[] }

/** one host as the manager view lists it */
export interface ReadHost {
  name: string;
  condition: Condition["condition"];
  /** why it has that condition; empty when it is open */
  reason: string;
  taints: string[];
  attrs: string[];
  /** the threads its agent reports, null until it has */
  threads: number | null;
  /** its agent's last heartbeat, epoch ms */
  lastSeen: number | null;
  hours: Hours | null;
  /** its ratio in the current pin, null with none */
  ratio: number | null;
  /** the units it runs now, by job */
  running: { job: number; units: number }[];
}

/**
 * GET /jobs: the active jobs, those that ended in the last day, and every job of a producer that GET /producers
 * lists, so a run's row keeps its first jobs while its last one plays
 */
export interface ReadJobs { at: number; jobs: ReadJob[] }

/** one job as a list shows it */
export interface ReadJob {
  id: number;
  name: string;
  label: string | null;
  /** the supervised producer that submitted it (ReadProducer), null for a job submitted by hand or by a tool run on its own */
  producer: number | null;
  kind: Kind;
  priority: number;
  allocation: boolean;
  exclusive: boolean;
  state: ReadState;
  hosts: string[];
  /** its units by state */
  units: Record<string, number>;
  created: number;
  ended: number | null;
  /** why its queued units do not start, by host; null when nothing waits */
  waiting: Record<string, Wait> | null;
  /** when it should end if nothing interrupts it, epoch ms; atMost when its unit count is a ceiling */
  endsAt: number | null;
  atMost: boolean;
  summary: Summary | null;
  summaryAt: number | null;
}

/** GET /jobs/<id> */
export interface ReadJobAnswer { at: number; job: ReadJobDetail }

/** one job as its page shows it */
export interface ReadJobDetail extends ReadJob {
  /** each host's units by state, how many it runs at once, and its mean time for one of this job's units */
  byHost: { host: string; done: number; running: number; failed: number; concurrency: number | null; unitMs: number | null }[];
  failed: { seq: string; host: string | null; exit: number | null }[];
  /** the series its producer posted (Summary, SeriesPoint) */
  series: SeriesPoint[];
}

/**
 * a supervised producer's state: running (restarted after a failure, too); stopping after a stop, until it exits; then
 * done when it exits 0, stopped, or failed once its restarts are spent
 */
export type ProducerState = "running" | "stopping" | "done" | "stopped" | "failed";

/** GET /producers: the producers that run, and those that ended in the last day */
export interface ReadProducers { at: number; producers: ReadProducer[] }

/** one supervised producer, a run as the manager view lists it: its tool, its state, and the jobs it submitted */
export interface ReadProducer {
  id: number;
  /** its entry in tools/producers.ts */
  tool: string;
  /** its run's label, which names its players as the run index does */
  label: string;
  state: ProducerState;
  /** its restarts after a failure since it last ran an hour */
  attempts: number;
  /** its last failure's exit, such as `exit 1, restarting`; null before a failure, and once it is done */
  note: string | null;
  started: number;
  ended: number | null;
  /** true once tools/queue.ts collect brought its outputs and rows to the worktree it was started from */
  collected: boolean;
  /** its jobs, in the order it submitted them */
  jobs: number[];
  /**
   * its own summary, when its outcome is no one job's (Summary); null for a producer that posts none. The manager
   * reads nothing in it, so once the producer stops or fails, its state above is what holds, whatever the verdict says
   */
  summary: Summary | null;
  summaryAt: number | null;
}
