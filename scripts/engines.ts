/**
 * Puts the app's engines in public/engines/. An engine is a WASI build that speaks UCI, and every
 * one runs in the app's own host, vendor/uci-over-wasi/. The builds come from two lists:
 *
 * - engines.json, committed: GitHub release assets, each pinned by its tag's commit and its sha256;
 * - engines.local.json, not committed: builds on this machine, for development.
 *
 *   bun scripts/engines.ts                          downloads or copies every listed build, checks each
 *                                                   sha256, bundles the host, and writes public/engines.json
 *   bun scripts/engines.ts add <owner/repo> <tag> <asset> [--name <name>] [--version <v>] [--license <spdx>]
 *                                                   adds a GitHub release asset to engines.json
 *   bun scripts/engines.ts sync [--repo <owner/repo>] [--from <owner/repo>] [--names <file>]
 *                                                   pins each wasi-adapted release engines.json lacks, and moves a
 *                                                   pin to its folder's latest revision
 *   bun scripts/engines.ts probe [--force] [id...]  probes served WASI builds via vendored wasi.ts, updates
 *                                                   engine-probes.json (keyed by sha256), and refreshes public/engines.json
 *   bun scripts/engines.ts add-local <package dir>  adds a Ratchet package's WASI build to engines.local.json
 *
 * `add` and `sync` check each downloaded file against the sha256 digest GitHub publishes for the asset, so
 * the pin matches the release as published. `sync` reads wasi-adapted's release tags (src/engine/releases.ts):
 * a folder's first release is tagged with its id, a revision with `<id>-r<N>`. A revision keeps the entry's id,
 * name and version, which Ratings knows the engine by. A new entry takes its name and version from the
 * release's metadata, or for a release made before the metadata had them, from the `--names` file, a JSON
 * object of id to `{ "name", "version" }`. With `--from`, an entry served from that repo moves to the synced repo's
 * latest release of its folder, keeping its id, name and version. `sync` also warns when vendor/uci-over-wasi/ is
 * older than uci-over-wasi's copied files. A build whose sha256 differs from its pin stops the script
 * before anything is written. Release `.wasm` files in `public/engines/` and `.meta.json` files in
 * `node_modules/.cache/ratchet-ui/engines/` are reused without downloading when their sha256
 * already matches the pin.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ServedEngine } from '../src/engine/manifest.ts';
import { isEngineMeta, type EngineMeta } from '../src/engine/meta.ts';
import { latestMetaTag, latestTags, metaRevisionOf, releaseOf } from '../src/engine/releases.ts';
import {
  at,
  download,
  fail,
  github,
  isRecord,
  repoLicense,
  sha256,
  text,
  upsert,
  writeList,
} from './lib.ts';
import { probeCommand, readProbes } from './probe-engines.ts';

// ── types and paths ──────────────────────────────────────────────────────────

/** optional combined metadata bundle release (`meta-r<N>`) overriding per-engine `.meta.json` assets */
interface MetaBundlePin {
  repo: string;
  tag: string;
  commit: string;
  asset: string;
  url: string;
  sha256: string;
}

/** a GitHub release asset in engines.json */
interface ReleaseEntry {
  id: string;
  name: string;
  version: string | null;
  repo: string;
  tag: string;
  /** the commit the tag named when the entry was added; a moved tag no longer matches it */
  commit: string;
  asset: string;
  url: string;
  sha256: string;
  /** SPDX identifier; it must permit serving a copy */
  license: string;
  /** optional sibling `<id>.meta.json` asset on the same GitHub release */
  metaUrl?: string;
  metaSha256?: string;
}

/** a build on this machine in engines.local.json */
interface LocalEntry {
  id: string;
  name: string;
  version: string | null;
  /** the build's path, absolute or from the repo's root */
  path: string;
  sha256: string;
  /** optional `<id>.meta.json` path beside the local .wasm */
  metaPath?: string;
  metaSha256?: string;
}

const root = resolve(import.meta.dir, '..');
const listPath = join(root, 'engines.json');
const localPath = join(root, 'engines.local.json');
const probesPath = join(root, 'engine-probes.json');
const outDir = join(root, 'public/engines');
const metaCacheDir = join(root, 'node_modules/.cache/ratchet-ui/engines');
const servedPath = join(root, 'public/engines.json');
const vendorReadme = join(root, 'vendor/uci-over-wasi/README.md');
const HOST = 'wasi-host.js';
/** the repo `sync` reads by default: the adapted engines' releases */
const ADAPTED = 'ratchet-chess/wasi-adapted';
/** the repo the vendored host is copied from */
const HOST_REPO = 'ratchet-chess/uci-over-wasi';
/** asset filename inside a `meta-r<N>` metadata bundle release */
const META_BUNDLE_ASSET = 'adapted-meta.json';

// ── list and metadata readers ────────────────────────────────────────────────

/** reads `path` when it exists and matches `want`, or returns null on a miss or mismatch */
function readCached(path: string, want: string): Uint8Array | null {
  if (!existsSync(path)) return null;
  const bytes = new Uint8Array(readFileSync(path));
  return sha256(bytes) === want ? bytes : null;
}

const textOrNull = (x: unknown, what: string, key: string) =>
  at(x, key) === null ? null : text(x, what, key);
const optText = (x: unknown, what: string, key: string) =>
  at(x, key) === undefined ? undefined : text(x, what, key);

function parseMetaBytes(bytes: Uint8Array, what: string): EngineMeta {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isEngineMeta(parsed)) fail(`${what}: invalid EngineMeta JSON`);
  return parsed;
}

function parseMetaBundleBytes(bytes: Uint8Array, what: string): Map<string, EngineMeta> {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isRecord(parsed) || parsed.format !== 1 || !isRecord(parsed.engines)) {
    fail(`${what}: invalid metadata bundle JSON`);
  }
  const map = new Map<string, EngineMeta>();
  for (const [id, entry] of Object.entries(parsed.engines)) {
    if (!isEngineMeta(entry)) fail(`${what}: ${id} has invalid EngineMeta JSON`);
    map.set(id, entry);
  }
  return map;
}

/** reads the optional top-level `metaBundle` pin from engines.json */
function readMetaBundle(): MetaBundlePin | undefined {
  if (!existsSync(listPath)) return undefined;
  const raw: unknown = JSON.parse(readFileSync(listPath, 'utf8'));
  const bundle = at(raw, 'metaBundle');
  if (bundle === undefined) return undefined;
  if (!isRecord(bundle)) fail(`${listPath}: metaBundle must be an object`);
  const t = (k: string) => text(bundle, `${listPath} metaBundle`, k);
  return {
    repo: t('repo'),
    tag: t('tag'),
    commit: t('commit'),
    asset: t('asset'),
    url: t('url'),
    sha256: t('sha256'),
  };
}

/** writes engines.json sorted by id, preserving the optional top-level `metaBundle` pin */
function writeReleasesFile(entries: ReleaseEntry[], metaBundle?: MetaBundlePin): void {
  entries.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const payload = metaBundle ? { metaBundle, engines: entries } : { engines: entries };
  writeFileSync(listPath, `${JSON.stringify(payload, null, 2)}\n`);
}

/** a list file's entries, as records */
function readList(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const engines = at(JSON.parse(readFileSync(path, 'utf8')) as unknown, 'engines');
  if (!Array.isArray(engines) || !engines.every(isRecord)) fail(`${path} has no list of engines`);
  return engines;
}

function readReleases(): ReleaseEntry[] {
  return readList(listPath).map((e) => {
    const t = (k: string) => text(e, listPath, k);
    const id = t('id');
    const metaUrl = optText(e, listPath, 'metaUrl');
    const metaSha256 = optText(e, listPath, 'metaSha256');
    if (Boolean(metaUrl) !== Boolean(metaSha256)) {
      fail(`${listPath}: ${id} must specify both metaUrl and metaSha256`);
    }
    return {
      id,
      name: t('name'),
      version: textOrNull(e, listPath, 'version'),
      repo: t('repo'),
      tag: t('tag'),
      commit: t('commit'),
      asset: t('asset'),
      url: t('url'),
      sha256: t('sha256'),
      license: t('license'),
      ...(metaUrl && metaSha256 ? { metaUrl, metaSha256 } : {}),
    };
  });
}

function readLocals(): LocalEntry[] {
  return readList(localPath).map((e) => {
    const t = (k: string) => text(e, localPath, k);
    const id = t('id');
    const metaPath = optText(e, localPath, 'metaPath');
    const metaSha256 = optText(e, localPath, 'metaSha256');
    if (Boolean(metaPath) !== Boolean(metaSha256)) {
      fail(`${localPath}: ${id} must specify both metaPath and metaSha256`);
    }
    return {
      id,
      name: t('name'),
      version: textOrNull(e, localPath, 'version'),
      path: t('path'),
      sha256: t('sha256'),
      ...(metaPath && metaSha256 ? { metaPath, metaSha256 } : {}),
    };
  });
}

/** an engine's name and version, from Ratchet's package naming (`ratchetHCE-<semver>` or `ratchet-<semver>`) */
function nameOf(id: string): { name: string; version: string | null } {
  const hce = /^ratchetHCE-(\d+\.\d+\.\d+)$/.exec(id);
  if (hce) return { name: 'RatchetHCE', version: hce[1] ?? null };
  const own = /^ratchet-(\d+\.\d+\.\d+)$/.exec(id);
  return own ? { name: 'Ratchet', version: own[1] ?? null } : { name: id, version: null };
}

// ── release pinning (`add`, `sync`, `add-local`) ─────────────────────────────

/** a release asset's bytes, checked against the sha256 digest GitHub publishes for it */
async function checkedAsset(
  a: unknown,
  what: string,
): Promise<{ url: string; bytes: Uint8Array; sha: string }> {
  const name = text(a, what, 'name');
  const digest = at(a, 'digest');
  if (typeof digest !== 'string' || !digest.startsWith('sha256:')) {
    fail(`${what} publishes no sha256 digest for ${name}, so the pin cannot be checked`);
  }
  const url = text(a, what, 'browser_download_url');
  const bytes = await download(url);
  const got = sha256(bytes);
  if (`sha256:${got}` !== digest) fail(`${name} hashes to ${got}, and GitHub publishes ${digest}`);
  return { url, bytes, sha: got };
}

/** the commit a tag names: a lightweight tag names it, an annotated tag names a tag object that names it */
async function tagCommit(repo: string, tag: string, what: string): Promise<string> {
  let ref = await github(`/repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`);
  while (at(ref, 'object', 'type') === 'tag') {
    ref = await github(`/repos/${repo}/git/tags/${text(ref, what, 'object', 'sha')}`);
  }
  return text(ref, what, 'object', 'sha');
}

/** a release's pin of `asset`, with its sibling `<id>.meta.json` when GitHub publishes a digest for it */
async function pinOf(
  repo: string,
  tag: string,
  assets: unknown,
  asset: string,
): Promise<{ pin: Omit<ReleaseEntry, 'name' | 'version' | 'license'>; meta?: EngineMeta }> {
  const what = `${repo} ${tag}`;
  if (!Array.isArray(assets)) fail(`${what}: the release lists no assets`);
  if (!asset.endsWith('.wasm'))
    fail(`${asset}: the app runs only WASI builds, so an asset is a .wasm file`);
  const a: unknown = assets.find((x: unknown) => at(x, 'name') === asset);
  if (a === undefined) fail(`${what} has no asset ${asset}`);
  const wasm = await checkedAsset(a, what);
  const b = wasm.bytes;
  // every WebAssembly module starts with \0asm
  if (b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) {
    fail(`${asset} is not a WebAssembly module`);
  }
  const commit = await tagCommit(repo, tag, what);
  const id = asset.replace(/\.wasm$/, '');
  const metaAsset: unknown = assets.find((x: unknown) => at(x, 'name') === `${id}.meta.json`);
  const metaDigest = at(metaAsset, 'digest');
  let meta: EngineMeta | undefined;
  let metaFields: { metaUrl: string; metaSha256: string } | undefined;
  if (typeof metaDigest === 'string' && metaDigest.startsWith('sha256:')) {
    const m = await checkedAsset(metaAsset, what);
    meta = parseMetaBytes(m.bytes, `${id}.meta.json`);
    metaFields = { metaUrl: m.url, metaSha256: m.sha };
  }
  return {
    pin: { id, repo, tag, commit, asset, url: wasm.url, sha256: wasm.sha, ...metaFields },
    ...(meta ? { meta } : {}),
  };
}

/**
 * An original or adapted build stays under its original's license, whatever the repo's own; a port or
 * reconstruction is new code under the repo's.
 */
async function licenseOf(repo: string, meta: EngineMeta | undefined): Promise<string | undefined> {
  const keepsOriginal = meta?.buildBasis === 'original' || meta?.buildBasis === 'adapted-from-code';
  return (keepsOriginal ? meta.originalLicense : undefined) ?? (await repoLicense(repo));
}

async function add(args: string[]): Promise<void> {
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const [repo, tag, asset] = args.filter(
    (a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') ?? false),
  );
  if (repo === undefined || tag === undefined || asset === undefined) {
    fail(
      'usage: bun scripts/engines.ts add <owner/repo> <tag> <asset> [--name] [--version] [--license]',
    );
  }
  const release = await github(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  const { pin, meta } = await pinOf(repo, tag, at(release, 'assets'), asset);
  const license =
    opt('--license') ??
    (await licenseOf(repo, meta)) ??
    fail(`${repo} states no license GitHub can name; give one with --license`);
  const guess = nameOf(pin.id);
  const list = readReleases();
  upsert(list, {
    ...pin,
    name: opt('--name') ?? meta?.name ?? guess.name,
    version: opt('--version') ?? meta?.version ?? guess.version,
    license,
  });
  writeReleasesFile(list, readMetaBundle());
  console.log(
    `engines.json: ${pin.id} from ${repo} ${tag} (${license}), sha256 ${pin.sha256.slice(0, 12)}…${pin.metaUrl ? ' + meta' : ''}`,
  );
}

/** a `--names` file: a JSON object of folder id to `{ "name", "version" }` */
function readNames(path: string): Map<string, { name: string; version: string }> {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(raw)) fail(`${path}: not an object of id to { name, version }`);
  return new Map(
    Object.entries(raw).map(([id, v]) => [
      id,
      { name: text(v, path, 'name'), version: text(v, path, 'version') },
    ]),
  );
}

/** warns when the vendored host is older than the repo's copies of its files */
async function warnStaleHost(repo: string): Promise<void> {
  const readme = readFileSync(vendorReadme, 'utf8');
  const commit = /commit ([0-9a-f]{40})/.exec(readme)?.[1];
  const files = [...readme.matchAll(/`(host\/wasi\/[\w.-]+)`/g)].map((m) => m[1]);
  if (commit === undefined || files.length === 0) {
    console.warn(
      'vendor/uci-over-wasi/README.md names no commit or files, so the copy is not compared',
    );
    return;
  }
  const branch = text(await github(`/repos/${repo}`), repo, 'default_branch');
  const changed = at(await github(`/repos/${repo}/compare/${commit}...${branch}`), 'files');
  const stale = Array.isArray(changed)
    ? changed
        .map((f: unknown) => at(f, 'filename'))
        .filter((f): f is string => typeof f === 'string' && files.includes(f))
    : [];
  if (stale.length > 0) {
    console.warn(
      `vendor/uci-over-wasi/ is older than ${repo}'s ${stale.join(', ')}: refresh it as its README.md says`,
    );
  }
}

/** pins each release of `repo` that engines.json lacks, and moves a pin to its folder's latest revision */
async function syncReleases(args: string[]): Promise<void> {
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const repo = opt('--repo') ?? ADAPTED;
  const from = opt('--from');
  const namesPath = opt('--names');
  const names: Map<string, { name: string; version: string }> =
    namesPath === undefined
      ? new Map<string, { name: string; version: string }>()
      : readNames(namesPath);

  const byTag = new Map<string, unknown>();
  for (let page = 1; ; page += 1) {
    const batch = await github(`/repos/${repo}/releases?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) fail(`${repo}: GitHub lists no releases`);
    for (const r of batch) {
      if (at(r, 'draft') !== true && at(r, 'prerelease') !== true) {
        byTag.set(text(r, repo, 'tag_name'), r);
      }
    }
    if (batch.length < 100) break;
  }

  // every pin is checked before engines.json is written, so a mismatch leaves it as it was
  const list = readReleases();
  let metaBundle = readMetaBundle();
  const changes: string[] = [];
  for (const [id, tag] of [...latestTags([...byTag.keys()])].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const current = list.find((e) => e.id === id);
    const moved = current !== undefined && from !== undefined && current.repo === from;
    if (current && current.repo !== repo && !moved) {
      console.warn(
        `${id}: engines.json serves it from ${current.repo}, so ${repo} ${tag} is left out`,
      );
      continue;
    }
    if (current && !moved && releaseOf(current.tag).revision >= releaseOf(tag).revision) continue;
    const { pin, meta } = await pinOf(repo, tag, at(byTag.get(tag), 'assets'), `${id}.wasm`);
    const named = current
      ? { name: current.name, version: current.version }
      : meta?.name && meta.version
        ? { name: meta.name, version: meta.version }
        : (names.get(id) ??
          fail(`${id}: ${tag}'s metadata names no name or version; give them in a --names file`));
    const license =
      (await licenseOf(repo, meta)) ?? current?.license ?? fail(`${id}: ${tag} states no license`);
    upsert(list, { ...pin, ...named, license });
    changes.push(
      moved
        ? `${id}: ${from} ${current.tag} to ${repo} ${tag}`
        : current
          ? `${id}: ${current.tag} to ${tag}`
          : `${id}: ${tag}, added`,
    );
  }
  const latestMeta = latestMetaTag([...byTag.keys()]);
  if (latestMeta) {
    const latestRev = metaRevisionOf(latestMeta) ?? 0;
    const currentRev = metaBundle?.repo === repo ? (metaRevisionOf(metaBundle.tag) ?? 0) : 0;
    if (latestRev > currentRev) {
      const what = `${repo} ${latestMeta}`;
      const assets = at(byTag.get(latestMeta), 'assets');
      if (!Array.isArray(assets)) fail(`${what}: the release lists no assets`);
      const asset: unknown = assets.find((x: unknown) => at(x, 'name') === META_BUNDLE_ASSET);
      if (asset === undefined) fail(`${what} has no asset ${META_BUNDLE_ASSET}`);
      const checked = await checkedAsset(asset, what);
      parseMetaBundleBytes(checked.bytes, `${what} ${META_BUNDLE_ASSET}`);
      const commit = await tagCommit(repo, latestMeta, what);
      const prevTag = metaBundle?.tag;
      metaBundle = {
        repo,
        tag: latestMeta,
        commit,
        asset: META_BUNDLE_ASSET,
        url: checked.url,
        sha256: checked.sha,
      };
      changes.push(
        prevTag ? `metaBundle: ${prevTag} to ${latestMeta}` : `metaBundle: ${latestMeta}`,
      );
    }
  }
  if (changes.length > 0) writeReleasesFile(list, metaBundle);
  console.log(
    changes.length > 0
      ? `engines.json: ${changes.join('; ')}`
      : `engines.json: every release of ${repo} is pinned`,
  );
  await warnStaleHost(HOST_REPO);
}

function addLocal(dir: string | undefined): void {
  if (dir === undefined) fail('usage: bun scripts/engines.ts add-local <package dir>');
  const id = basename(resolve(dir));
  const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
  const target = `${id}.wasm`;
  let want: string | undefined;
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (m?.[2] === target) {
      want = m[1];
      break;
    }
  }
  if (want === undefined) fail(`${dir}/SHA256SUMS does not list ${target}`);
  const path = join(dir, `${id}.wasm`);
  const got = sha256(readFileSync(path));
  if (got !== want) fail(`${path} hashes to ${got}, and SHA256SUMS says ${want}`);
  const metaPath = join(dir, `${id}.meta.json`);
  let metaFields: { metaPath: string; metaSha256: string } | undefined;
  if (existsSync(metaPath)) {
    const metaBytes = new Uint8Array(readFileSync(metaPath));
    parseMetaBytes(metaBytes, metaPath);
    metaFields = { metaPath, metaSha256: sha256(metaBytes) };
  }
  const list = readLocals();
  upsert(list, { id, ...nameOf(id), path, sha256: got, ...metaFields });
  writeList(localPath, 'engines', list);
  console.log(`engines.local.json: ${id}${metaFields ? ' + meta' : ''}`);
}

// ── building `public/engines/` (`serve`) ─────────────────────────────────────

async function serve(): Promise<void> {
  const probes = readProbes(probesPath);
  let missingProbes = 0;
  const served: ServedEngine[] = [];
  const files = new Map<string, Uint8Array>();
  const cachedWasm = new Set<string>();
  const metaFiles = new Map<string, Uint8Array>();
  const cachedMeta = new Set<string>();
  let downloaded = 0;
  let reused = 0;

  const metaBundle = readMetaBundle();
  let bundleMeta: Map<string, EngineMeta> | undefined;
  if (metaBundle) {
    const bundleHit = readCached(join(metaCacheDir, metaBundle.asset), metaBundle.sha256);
    let bundleBytes: Uint8Array;
    if (bundleHit) {
      bundleBytes = bundleHit;
      cachedMeta.add(metaBundle.asset);
    } else {
      bundleBytes = await download(metaBundle.url);
      const bundleGot = sha256(bundleBytes);
      if (bundleGot !== metaBundle.sha256) {
        fail(
          `metaBundle: ${metaBundle.url} hashes to ${bundleGot}, and engines.json pins ${metaBundle.sha256}`,
        );
      }
    }
    bundleMeta = parseMetaBundleBytes(bundleBytes, metaBundle.asset);
    metaFiles.set(metaBundle.asset, bundleBytes);
  }

  // every build must match its pin before any file is written
  for (const e of readReleases()) {
    const wasmName = `${e.id}.wasm`;
    const wasmHit = readCached(join(outDir, wasmName), e.sha256);
    let bytes: Uint8Array;
    if (wasmHit) {
      bytes = wasmHit;
      cachedWasm.add(wasmName);
      reused += 1;
    } else {
      bytes = await download(e.url);
      const got = sha256(bytes);
      if (got !== e.sha256)
        fail(`${e.id}: ${e.url} hashes to ${got}, and engines.json pins ${e.sha256}`);
      downloaded += 1;
    }
    files.set(wasmName, bytes);
    let meta: EngineMeta | undefined =
      metaBundle && e.repo === metaBundle.repo ? bundleMeta?.get(e.id) : undefined;
    if (!meta && e.metaUrl && e.metaSha256) {
      const metaName = `${e.id}.meta.json`;
      const metaHit = readCached(join(metaCacheDir, metaName), e.metaSha256);
      let metaBytes: Uint8Array;
      if (metaHit) {
        metaBytes = metaHit;
        cachedMeta.add(metaName);
      } else {
        metaBytes = await download(e.metaUrl);
        const metaGot = sha256(metaBytes);
        if (metaGot !== e.metaSha256) {
          fail(`${e.id}: ${e.metaUrl} hashes to ${metaGot}, and engines.json pins ${e.metaSha256}`);
        }
      }
      meta = parseMetaBytes(metaBytes, metaName);
      metaFiles.set(metaName, metaBytes);
    }
    const { id, name, version, sha256: pin, license } = e;
    const probe = probes.get(pin);
    if (!probe) missingProbes += 1;
    served.push({
      id,
      name,
      version,
      wasm: wasmName,
      bytes: bytes.length,
      sha256: pin,
      source: `${e.repo} ${e.tag}`,
      license,
      ...(meta ? { meta } : {}),
      ...(probe ? { probe } : {}),
    });
  }
  for (const e of readLocals()) {
    if (files.has(`${e.id}.wasm`)) fail(`${e.id} is in both engines.json and engines.local.json`);
    const bytes = new Uint8Array(readFileSync(resolve(root, e.path)));
    const got = sha256(bytes);
    if (got !== e.sha256)
      fail(`${e.id}: ${e.path} hashes to ${got}, and engines.local.json pins ${e.sha256}`);
    files.set(`${e.id}.wasm`, bytes);
    let meta: EngineMeta | undefined;
    if (e.metaPath && e.metaSha256) {
      const resolvedMeta = resolve(root, e.metaPath);
      const metaBytes = new Uint8Array(readFileSync(resolvedMeta));
      const metaGot = sha256(metaBytes);
      if (metaGot !== e.metaSha256) {
        fail(
          `${e.id}: ${e.metaPath} hashes to ${metaGot}, and engines.local.json pins ${e.metaSha256}`,
        );
      }
      meta = parseMetaBytes(metaBytes, resolvedMeta);
    }
    const { id, name, version, sha256: pin } = e;
    const probe = probes.get(pin);
    served.push({
      id,
      name,
      version,
      wasm: `${id}.wasm`,
      bytes: bytes.length,
      sha256: pin,
      source: 'local',
      license: null,
      ...(meta ? { meta } : {}),
      ...(probe ? { probe } : {}),
    });
  }

  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(outDir)) {
    if (entry.endsWith('.wasm') && !files.has(entry)) unlinkSync(join(outDir, entry));
  }
  for (const [name, bytes] of files) {
    if (!cachedWasm.has(name)) writeFileSync(join(outDir, name), bytes);
  }
  if (metaFiles.size > 0 || existsSync(metaCacheDir)) {
    mkdirSync(metaCacheDir, { recursive: true });
    for (const entry of readdirSync(metaCacheDir)) {
      if ((entry.endsWith('.meta.json') || entry === META_BUNDLE_ASSET) && !metaFiles.has(entry)) {
        unlinkSync(join(metaCacheDir, entry));
      }
    }
    for (const [name, bytes] of metaFiles) {
      if (!cachedMeta.has(name)) writeFileSync(join(metaCacheDir, name), bytes);
    }
  }
  const bundle = ['build', 'vendor/uci-over-wasi/browser.ts', '--outfile', join(outDir, HOST)];
  execFileSync('bun', [...bundle, '--format', 'iife', '--target', 'browser'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  served.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  writeFileSync(servedPath, `${JSON.stringify({ host: HOST, engines: served }, null, 2)}\n`);
  const summary =
    downloaded > 0 || reused > 0 ? ` (${downloaded} downloaded, ${reused} cached)` : '';
  console.log(
    `public/engines/: ${HOST}, ${served.map((e) => e.id).join(', ') || 'no engines'}${summary}`,
  );
  if (missingProbes > 0) {
    console.log(
      `Note: ${missingProbes} served build(s) lack static probes in engine-probes.json; run \`bun run engines probe\`.`,
    );
  }
}

// ── CLI entry point ──────────────────────────────────────────────────────────

const [command, ...rest] = process.argv.slice(2);
if (command === 'add') await add(rest);
else if (command === 'sync') await syncReleases(rest);
else if (command === 'probe') {
  await probeCommand(rest, { releases: readReleases(), outDir, probesPath, readCached });
  await serve();
} else if (command === 'add-local') addLocal(rest[0]);
else if (command === undefined) await serve();
else fail(`unknown command ${command}; see the header of scripts/engines.ts`);
