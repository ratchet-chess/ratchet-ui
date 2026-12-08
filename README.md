# ratchet-ui

A web app for the Ratchet chess engine, at [ratchetchess.com](https://ratchetchess.com/). It holds play, games,
books, engines, tournaments and ratings in the browser. It also shows a ratchet-bench manager's jobs and hosts, and can keep its backups there.

Engines run in the browser, each in its own Worker. An engine is a WASI build that speaks UCI. `engines.json` lists
the engines the app serves, each a GitHub release asset pinned by its sha256. The same build serves two uses. It is a local app connected to a manager on
the network, and a static site where the manager view stays empty.

## Commands

```sh
bun install
bun run engines                  # download every listed build, check its sha256, and bundle the host
bun run engines add <owner/repo> <tag> <asset.wasm>
                                 # add a GitHub release asset to engines.json, checked against GitHub's digest
bun run engines sync [--from <owner/repo>] [--names <file>]
                                 # pin each wasi-adapted release engines.json lacks, move a pin to its latest
                                 # revision, and warn when vendor/uci-over-wasi/ is older than its source;
                                 # --from moves the entries served from that repo to wasi-adapted's releases
bun run engines probe [--force]  # probe pinned WASI builds into engine-probes.json and refresh public/engines.json
bun run engines add-local <package dir>
                                 # add a build on this machine to engines.local.json, which is not committed
bun run books add <book>         # add a book from official-stockfish/books to books.json, pinned to a commit
bun run consolidate --in <path>  # verify submission bundles and fit a published ratings.json list
bun run dev                      # the app, cross-origin isolated, on Vite's dev server
bun run build                    # the static site, in dist/
BASE=/ratchet-ui/ bun run build  # the static site for a path below the host's root
```

`.github/workflows/pages.yml` publishes the static site to [ratchetchess.com](https://ratchetchess.com/) via GitHub Pages on a push to main (guarded by `github.server_url` so Gitea ignores it). An engine runs threads only on a cross-origin isolated page, and Pages sends no headers. So a first visit registers `public/isolation-sw.js`, a service worker that adds the headers to the site's own responses, and reloads once.

`books.json` lists the opening books the app can download. The browser downloads a book from its repo at the pinned commit,
checks the archive's sha256, and keeps the book in its private file system. A user can also add a book from a file of
their own: a `.pgn` or `.epd` file, or a zip archive that holds one. The browser copies it into the same file system and
keeps it only once every opening in it reads. The file's name names the book, so it must not match another book's.

Tourneys plays matches and tournaments between served engines in the browser. The formats are:

- a match of fixed pairs, or an SPRT;
- a round robin, a gauntlet, a Swiss or a knockout;
- a `placement` run, which bisects a rated ladder and settles against nearby rungs;
- a `multielim` qualifier, which pairs engines in equal loss buckets until elimination.

A match, a round robin or a gauntlet may play each opening once, colors alternating, instead of as a pair; a match's
statistics then count games (trinomial) instead of pairs (pentanomial). A time control is a built-in one or one typed
in: `10+0.1` (seconds; `2m+1` for minutes), `40/15` (moves in minutes), `200k nodes`, `1s/move` or `depth 12`. Typed
controls and templates, setups saved under a name, stay in this browser's settings. Clone starts a new setup from a
tournament's.

Each tournament is a folder in the browser's private file system:

- `config.json`, its setup;
- `pairs.jsonl` and `games.jsonl`, one JSON line per pair issued and per game finished;
- `end.json`, once it ends;
- `queued.json`, while it waits in the queue.

Its games' PGN goes to a collection in Games, which stays when the tournament is deleted. Stop now ends
the games in play, and they do not count. Resume plays the unfinished games of the issued pairs, then continues. One
tab at a time plays a tournament.

Add to queue puts a setup at the end of the queue. The queue starts its first tournament that can start when a
tournament ends done and none runs in any tab. A tournament added while nothing runs starts at once. It does not start after a stop or
an error, or by itself when the page loads, so after a reload it waits for a resumed run to end done or for Start now. A
queued tournament that lacks an engine or its book stays queued, and the queue passes it over. Pause all stops every
run in this tab, letting games in play finish, and Resume all resumes them. Another tab sees the queue change on a
reload.

With none selected, Tourneys shows an overview: tournaments running, queued, stopped and finished, and notices of what
wants a look. A notice is about a run its tab left, games that ended abnormally (a time loss, an illegal move, no move
given or an engine failure), an engine or book a start or a resume needs, or storage near its quota. Finished tournaments move into a monthly
archive 30 days after their end. A run's time left is timed by its pace in this tab, and by its time control until
the pace is known. The setup's Duration estimates by the time control: a game lasts this browser's mean under the control
once it has 20 finished games there, and fastchess-gui's length until then. Forfeits other than a time loss are left out
of the mean. Nodes or depth a move has an estimate only from past games. A queued tournament shows its length, and its start
once a run is playing: the queue plays its tournaments one at a time after every run ends, passing over one that lacks an
engine or a book. A stopped tournament shows the time its games left would take.

A tournament's standings rank by points, then by Buchholz in a Swiss, then by Sonneborn-Berger, then by head to head
among the engines still tied, as fastchess-gui does. A bye adds to neither tiebreak. A match's page charts its LLR
and Elo over the pairs. Search shows each engine's mean depth, seldepth, nodes per second and time a move, which each
game's record keeps; Openings shows each opening's games, White's score and draws, and marks an opening where one engine
won both games of a pair. Copy puts a match's statistics, in OpenBench's stat block, or a tournament's standings on
the clipboard as text. PGN downloads the games played so far. A game in Last games opens in Games, found by its
PGN `Round` tag.

Leagues group engines into rated divisions across seasons, stored under `leagues/` in the browser's private file system.
Each season runs round-robin divisions linked by boundary playoffs or overlap seams. A new season advances by promotion
and relegation or by re-slicing on Elo. Finished tournaments can export a submission bundle as a zip archive. Each
bundle holds the tournament records, PGN, engine and book hashes, calibration, and speed-drift checks.

Ratings rates every engine from the games in Games, a tournament's or a PGN file's, and needs no manager. It reads
only each game's tags. The fit is logistic maximum likelihood with a draw as half a win, as fastchess-gui's rating
list and ratchet-bench's `tools/fit-rating.ts` fit it, and a test pins it to the latter. The interval comes from the
spread of results over color-swapped pairs, so it counts draws and each pair's correlation. Below ten pairs, where that
spread reads narrow, the wider of it and the model's interval stands. A tournament's game
numbers give its pairs; in any other collection, two adjacent games with colors swapped are a pair. An engine is known
by its PGN name; Names reads one PGN name as another engine's, before games pair and before the anchor is matched.
Left out drops an engine's games from the fit, though never an anchor's. Both are settings: they hold for every
collection and for the ratings Tourneys reads, and a published list ignores them. An engine that won or lost every game has no finite rating; as Ordo does, it is
fitted out and shown at the floor (`>`) or ceiling (`<`) one draw would give. Engines that never met, through any chain of opponents, form separate pools, and a rating compares
only within its pool. A single anchor (Stockfish 10 at its CCRL Blitz rating by default) or a rigid-shift anchor set
fixes its pool's scale. A rigid-shift anchor set shifts the pool so its active anchors average their target ratings;
every other pool, or an unanchored list, averages 0. Played
games are a person's, so they are left out until chosen. A forfeit counts as a loss unless a filter leaves it out. An engine's ± is against the anchor, or its pool's average;
LOS and Head to head read the gap between two engines, from the whole fit. A row opens its engine's pane: its
results by opponent, and its rating after each collection it played in, from one fit over that collection and the
counted ones changed before it; past 16 such collections, the points spread evenly over them. Where the engine was
outside the anchor's pool, the chart has a gap. Ratings can also load published lists from
`ratings.json`, built by `bun run consolidate` from verified submission bundles. Each published list holds either a
WASI pool or a native pool, without downloading full PGN archives.

The browser may delete its private file system: clearing site data or losing the profile loses it. The first write
asks the browser to keep it, and Settings shows whether it agreed. Settings also backs the data up, in the file
system's own layout plus a `settings.json`:

- Export downloads one zip archive, stored without compression; Import merges one back.
- In Chrome and Edge, a mirror folder the user picks receives a copy of each change.
- A ratchet-bench manager receives one archive at its control port: on demand, and when a tournament ends in a tab.
  The browser enrolls first, in Settings: it makes its own token, and the manager's owner approves the code it
  shows. The manager keeps the newest few for each holder, and Settings merges one back. The token stays in the
  browser, under its own key, and is in no backup.

Each holds the tournaments, the collections of games, the settings and, unless Settings leaves them out, the user's
books and uploaded engines. Downloaded books and downloaded engines are left out, because a download fetches them again. A merge adds what is new, and takes the copy
with more games when one copy is the other with games added. It asks about every other difference: keep this
browser's copy, replace it, or keep both. At startup, a mirror folder that holds nothing this browser lacks
receives this browser's changes. Any other folder waits for the user to review it. After a reload the browser asks
again for leave to write the folder.

Settings sets the theme: light, dark, or as the system asks. The style page, `#/style`, shows the colors, the type
scale and the shared pieces every page is drawn from. `src/style.css` holds them, and a test fails on a raw color or
font size in a view.

Every engine runs in `vendor/uci-over-wasi/`, a copy of [uci-over-wasi](https://github.com/ratchet-chess/uci-over-wasi)'s browser host for WASI builds. Its `README.md` names the commit it came from. `scripts/engines.ts` bundles its `browser.ts` into `public/engines/wasi-host.js`.

Checks, which the pre-commit hook runs: `bun run typecheck`, `bun run lint`, `bun run knip`, `bun run test` and
`bun run format:check`. CI runs the same checks and the build.

## Credits

Much of this app follows [fastchess-gui](https://github.com/jromang/fastchess-gui), Jean-François Romang's desktop GUI
for fastchess: the setup forms and their presets, the tournament formats, the standings and their tiebreaks, the
rating list, and the layout of the sections. Its community's feedback shaped those choices.

The SPRT's LLR and the Elo estimates in `src/match/stats.ts` are ported from
[fastchess](https://github.com/Disservin/fastchess), by Disservin and contributors, and its tests check them against
fastchess's own. The adjudication and the PGN comments follow fastchess. The About page in the app says the same.

## License

GPL-3.0-or-later. See `LICENSE`.

The code ported from fastchess is under fastchess's MIT License, in `src/match/fastchess-LICENSE.txt`. The
`vendor/uci-over-wasi/` copy is under the MIT License in its own `LICENSE`. Opening names and ECO codes in
`src/chess/openings.tsv` come from [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) under
CC0-1.0.
