#!/usr/bin/env bun
/**
 * Model C Stage 1 consolidator CLI: ingests a folder or list of exported submission bundle zips,
 * verifies SHA-256 integrity, drift, forfeit cap, and optional engine/book allowlists, fits the
 * joint rating list (single anchor or rigid-shift anchor set), and writes `ratings.json`.
 *
 * Usage:
 *   bun run consolidate --in ./bundles --out public/ratings.json --id wcrl-blitz \
 *     --name "WCRL Blitz" --pool wasi --protocol "Scaled 2m+1 · WASI no TB" \
 *     [--anchor stockfish-10=3509 ...] [--engines engines.json] [--books books.json] \
 *     [--merge] [--no-records] [--allow-draft] [--allow-unpinned] [--allow-uncalibrated] \
 *     [--allow-drift] [--allow-unpaired]
 */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseBooks } from '../src/books/list.ts';
import { readBundlesFromZip, type ParsedBundle, type PoolKind } from '../src/match/bundle.ts';
import { ANCHOR_NAME, ANCHOR_RATING, type Anchor } from '../src/ratings/list.ts';
import {
  consolidateBundles,
  mergePublishedList,
  parsePublishedRatings,
  type PublishedRatings,
} from '../src/ratings/published.ts';

interface CliArgs {
  inputs: string[];
  out: string;
  id: string;
  name: string;
  pool: PoolKind;
  protocol: string;
  anchors: Anchor[];
  enginesPath: string | null;
  booksPath: string | null;
  merge: boolean;
  includeRecords: boolean;
  allowDraft: boolean;
  allowUncalibrated: boolean;
  allowDrift: boolean;
  allowUnpinned: boolean;
  allowUnpaired: boolean;
}

function parseCli(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    inputs: [],
    out: 'public/ratings.json',
    id: 'wcrl-blitz',
    name: 'WCRL Blitz',
    pool: 'wasi',
    protocol: 'Scaled 2m+1 · WASI no TB · Elo-band books',
    anchors: [],
    enginesPath: null,
    booksPath: null,
    merge: false,
    includeRecords: true,
    allowDraft: false,
    allowUncalibrated: false,
    allowDrift: false,
    allowUnpinned: false,
    allowUnpaired: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    if (a === '--in') args.inputs.push(next());
    else if (a === '--out') args.out = next();
    else if (a === '--id') args.id = next();
    else if (a === '--name') args.name = next();
    else if (a === '--protocol') args.protocol = next();
    else if (a === '--pool') {
      const p = next();
      if (p !== 'wasi' && p !== 'native')
        throw new Error(`--pool must be wasi or native, got ${p}`);
      args.pool = p;
    } else if (a === '--anchor') {
      const raw = next();
      const eq = raw.lastIndexOf('=');
      if (eq <= 0) throw new Error(`--anchor must be name=rating, got ${raw}`);
      const rawRating = raw.slice(eq + 1).trim();
      const rating = Number(rawRating);
      if (rawRating === '' || !Number.isFinite(rating)) {
        throw new Error(`invalid anchor rating in ${raw}`);
      }
      const name = raw.slice(0, eq).trim();
      if (!name) throw new Error(`--anchor must be name=rating, got ${raw}`);
      args.anchors.push({ name, rating });
    } else if (a === '--engines') args.enginesPath = next();
    else if (a === '--books') args.booksPath = next();
    else if (a === '--merge') args.merge = true;
    else if (a === '--no-records') args.includeRecords = false;
    else if (a === '--allow-draft') args.allowDraft = true;
    else if (a === '--allow-uncalibrated') args.allowUncalibrated = true;
    else if (a === '--allow-drift') args.allowDrift = true;
    else if (a === '--allow-unpinned') args.allowUnpinned = true;
    else if (a === '--allow-unpaired') args.allowUnpaired = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (args.inputs.length === 0) {
    throw new Error('pass at least one --in <zip-or-dir>');
  }
  return args;
}

async function collectZips(paths: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    const full = resolve(p);
    const s = await stat(full);
    if (s.isDirectory()) {
      for (const name of (await readdir(full)).toSorted()) {
        if (name.endsWith('.zip')) out.push(join(full, name));
      }
    } else if (full.endsWith('.zip')) {
      out.push(full);
    } else {
      throw new Error(`--in file must be a .zip archive: ${p}`);
    }
  }
  return out;
}

async function loadEngineAllowlist(path: string): Promise<Map<string, string>> {
  const raw: unknown = JSON.parse(await readFile(resolve(path), 'utf8'));
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('engines' in raw) ||
    !Array.isArray(raw.engines)
  ) {
    throw new Error(`invalid engine allowlist ${path}: missing engines array`);
  }
  const map = new Map<string, string>();
  for (const item of raw.engines as unknown[]) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'id' in item &&
      'sha256' in item &&
      typeof item.id === 'string' &&
      typeof item.sha256 === 'string'
    ) {
      map.set(item.id, item.sha256);
    }
  }
  return map;
}

const isEnoent = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT';

async function loadBookAllowlist(path: string): Promise<Map<string, string>> {
  const books = parseBooks(JSON.parse(await readFile(resolve(path), 'utf8')));
  return new Map(books.map((b) => [b.id, b.sha256]));
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const zipPaths = await collectZips(cli.inputs);
  const loaded: { label: string; bundle: ParsedBundle }[] = [];
  const parseErrors: string[] = [];

  for (const zp of zipPaths) {
    try {
      const bytes = await readFile(zp);
      const bundles = await readBundlesFromZip(new Blob([bytes]), zp);
      loaded.push(...bundles);
    } catch (e) {
      parseErrors.push(`${zp}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const allowedEngines = cli.enginesPath ? await loadEngineAllowlist(cli.enginesPath) : undefined;
  const allowedBooks = cli.booksPath ? await loadBookAllowlist(cli.booksPath) : undefined;
  const anchors =
    cli.anchors.length > 0 ? cli.anchors : [{ name: ANCHOR_NAME, rating: ANCHOR_RATING }];

  const result = consolidateBundles(loaded, {
    id: cli.id,
    name: cli.name,
    pool: cli.pool,
    protocol: cli.protocol,
    anchors,
    allowedEngines,
    allowedBooks,
    allowDraft: cli.allowDraft,
    allowUncalibrated: cli.allowUncalibrated,
    allowDrift: cli.allowDrift,
    allowUnpinned: cli.allowUnpinned,
    allowUnpaired: cli.allowUnpaired,
    includeRecords: cli.includeRecords,
  });

  const totalBundles = loaded.length + parseErrors.length;
  if (parseErrors.length > 0 || result.accepted.length === 0) {
    for (const err of parseErrors) console.error(`  parse error: ${err}`);
    for (const r of result.rejected) {
      console.error(`  rejected ${r.label} (${r.tournamentId}): ${r.reasons.join('; ')}`);
    }
    console.error(
      `Refusing to write ${cli.out}: ${result.accepted.length}/${totalBundles} bundles accepted, ${parseErrors.length} parse errors`,
    );
    process.exitCode = 1;
    return;
  }

  let existing: PublishedRatings | null = null;
  if (cli.merge) {
    let rawOut: string | null = null;
    try {
      rawOut = await readFile(resolve(cli.out), 'utf8');
    } catch (e) {
      if (!isEnoent(e)) throw e;
    }
    if (rawOut !== null) {
      existing = parsePublishedRatings(JSON.parse(rawOut));
    }
  }

  const outDoc = mergePublishedList(existing, result.list);
  await writeFile(resolve(cli.out), `${JSON.stringify(outDoc, null, 2)}\n`, 'utf8');

  console.log(
    `Consolidated ${result.accepted.length}/${totalBundles} bundles -> ${cli.out} (${result.list.rows.length} engines, ${result.list.games} games)`,
  );
  for (const r of result.rejected) {
    console.error(`  rejected ${r.label} (${r.tournamentId}): ${r.reasons.join('; ')}`);
  }
}

await main();
