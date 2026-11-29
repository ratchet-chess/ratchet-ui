/**
 * Shared browser bundle-export helpers used by single-tournament and season export modals:
 * readiness evaluation, OPFS log reading, runtime metadata, zip construction, and blob download.
 */
import type { BookEntry } from '../../books/list.ts';
import type { DeviceCalibration } from '../../engine/calibrate.ts';
import type { ServedEngine } from '../../engine/manifest.ts';
import {
  assessBundleReadiness,
  buildBundleZip,
  resolveBundleBook,
  resolveBundleEngines,
  type BundleReadiness,
  type BundleRuntime,
  type BuiltBundle,
} from '../../match/bundle.ts';
import { analyzeDrift } from '../../match/drift.ts';
import { readText } from '../../storage/opfs.ts';
import { collectionOf, TOURNAMENTS, type Item } from '../../stores/tournaments.ts';

export interface ReadinessContext {
  calibration: DeviceCalibration;
  engines: readonly ServedEngine[];
  books: readonly BookEntry[];
}

export interface ItemBundleContext extends ReadinessContext {
  readPgn: (collection: string) => Promise<string>;
  submitter?: string;
}

/** Captures the browser runtime environment and active UCI input mode for a bundle manifest. */
function bundleRuntimeFor(calibration: DeviceCalibration, concurrency: number): BundleRuntime {
  const calCon = calibration.concurrent[concurrency] ?? null;
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency > 0 ? navigator.hardwareConcurrency : 1,
    crossOriginIsolated: window.crossOriginIsolated === true,
    inputMode:
      calCon?.inputMode ??
      calibration.idle?.inputMode ??
      (window.crossOriginIsolated ? 'sab' : 'xhr'),
  };
}

/** Evaluates WCRL submission readiness for a stored tournament item. */
export function assessItemReadiness(item: Item, ctx: ReadinessContext): BundleReadiness {
  const drift = analyzeDrift(item.config.control, item.state.games, item.config.paired);
  const calCon = ctx.calibration.concurrent[item.config.concurrency] ?? null;
  return assessBundleReadiness({
    config: item.config,
    games: item.state.games,
    ended: item.ended,
    calibration: { concurrency: calCon, idle: ctx.calibration.idle },
    drift,
    engines: resolveBundleEngines(item.config.entrants, ctx.engines),
    book: resolveBundleBook(item.config.book, ctx.books),
  });
}

/** Reads a tournament's OPFS logs and PGN and packs them into a submission bundle zip. */
export async function buildItemBundle(item: Item, ctx: ItemBundleContext): Promise<BuiltBundle> {
  const id = item.config.id;
  const folder = [...TOURNAMENTS, id];
  const [configText, pairsText, gamesText, endText, pgnText] = await Promise.all([
    readText(folder, 'config.json'),
    readText(folder, 'pairs.jsonl'),
    readText(folder, 'games.jsonl'),
    readText(folder, 'end.json'),
    ctx.readPgn(collectionOf(id)),
  ]);
  return buildBundleZip({
    config: item.config,
    configText: configText ?? JSON.stringify(item.config, null, 1),
    pairsText: pairsText ?? '',
    gamesText: gamesText ?? '',
    endText,
    pgnText,
    ended: item.ended,
    calibration: ctx.calibration,
    engines: ctx.engines,
    books: ctx.books,
    runtime: bundleRuntimeFor(ctx.calibration, item.config.concurrency),
    submitter: ctx.submitter,
  });
}

/** Triggers a browser download for a generated blob and revokes its object URL afterward. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
