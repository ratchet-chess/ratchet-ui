import { clearStore } from '../storage/idb.ts';
import { files, folders, removeFile, removeFolder } from '../storage/opfs.ts';
import { useBackup } from './backup.ts';
import { useBooks } from './books.ts';
import { useCalibration } from './calibration.ts';
import { useControlLink } from './controlLink.ts';
import { useEngines } from './engines.ts';
import { useGames } from './games.ts';
import { useLeagues } from './leagues.ts';
import { usePublishedRatings } from './published.ts';
import { useRatings } from './ratings.ts';
import { useSettings } from './settings.ts';
import { useTournaments } from './tournaments.ts';

const LOCAL_STORAGE_PREFIX = 'ratchet-ui.';

function clearPrefixedLocalStorage(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(LOCAL_STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // storage unavailable
  }
}

/** Restores all app settings to their built-in defaults, and forgets the control link, without touching games, tournaments, or caches. */
export function resetSettings(): void {
  useSettings().reset();
  useControlLink().forget();
}

/**
 * Clears re-downloadable and rebuildable browser caches: downloaded engines and books,
 * engine inspection/probe/WASI cache, device speed calibration, and cached PGN indexes.
 */
export async function clearCachedData(): Promise<void> {
  const backup = useBackup();
  const books = useBooks();
  const calibration = useCalibration();
  const engines = useEngines();
  const games = useGames();

  calibration.stop();
  calibration.clear();
  await engines.clearDownloads();
  engines.clearCache();
  await books.clearDownloads();
  await games.clearIndexCache();
  await backup.readStorage();
}

/**
 * Deletes every piece of app data stored in this browser (settings, caches, tournaments,
 * leagues, games, local books, and uploaded engines). Disconnects any active mirror folder
 * first so deletions are never synced to the user's backup folder.
 */
export async function deleteAllBrowserData(): Promise<void> {
  const backup = useBackup();
  const books = useBooks();
  const calibration = useCalibration();
  const engines = useEngines();
  const games = useGames();
  const leagues = useLeagues();
  const published = usePublishedRatings();
  const ratings = useRatings();
  const settings = useSettings();
  const tournaments = useTournaments();

  if (await tournaments.anyActive()) {
    throw new Error('Stop running tournaments before deleting all browser data.');
  }

  calibration.stop();
  engines.stopBatchDownload();
  engines.stopBatchInspect();

  // Disconnect mirror folder first so OPFS deletions are never copied to the backup folder
  if (backup.mirror.state !== 'none' && backup.mirror.state !== 'unsupported') {
    await backup.stopMirror();
  }
  backup.cancelReview();

  await engines.clearDownloads();
  books.resetHandles();

  try {
    const rootFolders = await folders([]);
    for (const name of rootFolders) {
      await removeFolder([], name).catch(() => undefined);
    }
    const rootFiles = await files([]);
    for (const name of rootFiles) {
      await removeFile([], name).catch(() => undefined);
    }
  } catch {
    // OPFS unavailable in restricted contexts
  }

  await clearStore().catch(() => undefined);
  backup.exportedAt = null;
  backup.note = '';
  backup.failed = false;

  clearPrefixedLocalStorage();
  settings.reset();
  useControlLink().forget();
  calibration.clear();
  engines.clearCache();
  published.clearLocal();
  await games.clearIndexCache();

  await Promise.all([
    books.load(),
    engines.load({ refreshDownloads: true }),
    games.load(),
    tournaments.load(),
    leagues.load(),
  ]);
  await ratings.load();
  await backup.readStorage();
}
