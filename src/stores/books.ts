import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import listed from '../../books.json';
import { parseBooks, type BookEntry } from '../books/list.ts';
import type { Rules } from '../chess/game.ts';
import {
  bookFormat,
  checkBook,
  indexBook,
  openingAt as openingAt_,
  searchBook,
  type BookSearch,
  type Opening,
} from '../books/opening.ts';
import { readText, removeFile, removeFolder, writeStream, writeText } from '../storage/opfs.ts';
import { unzipFirst } from '../storage/zip.ts';

/** a downloaded book, as this browser keeps it */
export interface DownloadedBook {
  bytes: number;
  /** ms since the epoch */
  modified: number;
}

/** a book the user added from a file of theirs; this browser's copy is all the app keeps */
export interface UserBook {
  /** the book's file name, which names it in Play and Tourneys */
  id: string;
  format: 'epd' | 'pgn';
  positions: number;
  bytes: number;
  /** ms since the epoch */
  added: number;
  /** whether an opening has castling rights only Chess960 has, so only Chess960 plays the book */
  chess960?: boolean;
}

/** a book that Play and Tourneys can draw openings from */
export interface UsableBook {
  id: string;
  format: 'epd' | 'pgn';
  positions: number;
  /** whether only Chess960 plays the book, as `UserBook` has it */
  chess960?: boolean;
}

/** an add in progress: the file, and the openings checked of those found */
export interface Adding {
  name: string;
  checked: number;
  /** 0 while the file is copied in */
  total: number;
}

/** the browser's storage: what this site uses of what it may use, in bytes */
export interface Storage {
  usage: number;
  quota: number;
}

/** the OPFS folder of downloaded books, which a download fetches again, so no backup holds them */
const DOWNLOADED = 'books';
/** the OPFS folder of the user's books; it also holds their list */
export const USER = 'user-books';
export const USER_LIST = 'list.json';
/** an index of a book holds 32-bit offsets */
const MAX_BYTES = 2 ** 32;

const message = (e: unknown) =>
  e instanceof DOMException && e.name === 'QuotaExceededError'
    ? "the browser's storage quota is full"
    : e instanceof Error
      ? e.message
      : String(e);

export function isUserBook(b: unknown): b is UserBook {
  return (
    typeof b === 'object' &&
    b !== null &&
    'id' in b &&
    'format' in b &&
    'positions' in b &&
    'bytes' in b &&
    'added' in b &&
    typeof b.id === 'string' &&
    (b.format === 'epd' || b.format === 'pgn') &&
    typeof b.positions === 'number' &&
    typeof b.bytes === 'number' &&
    typeof b.added === 'number' &&
    (!('chess960' in b) || typeof b.chess960 === 'boolean')
  );
}

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The opening books: the committed list (books.json), the books this browser has downloaded into
 * its private file system (OPFS), and the user's local books. A download fetches the book's zip
 * archive from its repo at the pinned commit, checks its sha256, and unzips it into OPFS as it
 * streams, so a large book is not held in memory. A local book is copied into OPFS from a file of
 * the user's, and kept only once every opening in it reads.
 */
export const useBooks = defineStore('books', () => {
  const list: BookEntry[] = parseBooks(listed);
  const downloaded = ref(new Map<string, DownloadedBook>());
  /** a download's progress, by book: bytes downloaded of the archive's size */
  const progress = reactive(new Map<string, number>());
  const user = ref<UserBook[]>([]);
  const adding = ref<Adding | null>(null);
  const storage = ref<Storage | null>(null);
  const error = ref('');
  const loaded = ref(false);
  /** each book's index of opening starts, built on first use and kept for the session */
  const indexes = new Map<string, Promise<Uint32Array>>();
  let dir: FileSystemDirectoryHandle | undefined;
  let userDir: FileSystemDirectoryHandle | undefined;

  async function folder(): Promise<FileSystemDirectoryHandle> {
    dir ??= await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle(DOWNLOADED, { create: true });
    return dir;
  }

  async function userFolder(): Promise<FileSystemDirectoryHandle> {
    userDir ??= await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle(USER, { create: true });
    return userDir;
  }

  const usable = computed<UsableBook[]>(() => [
    ...list.filter((b) => downloaded.value.has(b.id)),
    ...user.value,
  ]);

  async function estimate(): Promise<void> {
    const storageApi = (navigator as Partial<Navigator>).storage;
    const e = storageApi ? await storageApi.estimate().catch(() => undefined) : undefined;
    storage.value =
      e?.usage !== undefined && e.quota !== undefined ? { usage: e.usage, quota: e.quota } : null;
  }

  /** the user's books' list as saved, its files unchecked */
  async function readUserList(): Promise<UserBook[]> {
    const saved: unknown = JSON.parse((await readText([USER], USER_LIST)) ?? '[]');
    return Array.isArray(saved) ? saved.filter(isUserBook) : [];
  }

  /** the size of a file in a folder, or null when it is not there */
  const sizeIn = (d: FileSystemDirectoryHandle, name: string) =>
    d
      .getFileHandle(name)
      .then((h) => h.getFile())
      .then((f) => f.size)
      .catch(() => null);

  /** reads which books are in OPFS */
  async function load(): Promise<void> {
    try {
      const found = new Map<string, DownloadedBook>();
      const d = await folder();
      for (const b of list) {
        const file = await d
          .getFileHandle(b.id)
          .then((h) => h.getFile())
          .catch(() => null);
        if (file && file.size === b.bytes)
          found.set(b.id, { bytes: file.size, modified: file.lastModified });
      }
      downloaded.value = found;

      const saved = await readUserList();
      const u = await userFolder();
      const kept: UserBook[] = [];
      for (const b of saved) if ((await sizeIn(u, b.id)) === b.bytes) kept.push(b);
      user.value = kept;
      error.value = '';
    } catch (e) {
      error.value = `This browser cannot keep books: ${message(e)}`;
    }
    loaded.value = true;
    await estimate();
  }

  async function download(book: BookEntry): Promise<void> {
    if (progress.has(book.id)) return;
    progress.set(book.id, 0);
    error.value = '';
    try {
      const res = await fetch(book.url);
      if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`);
      const zip = new Uint8Array(book.zipBytes);
      let got = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > zip.length) throw new Error('the archive is larger than its pin');
        zip.set(value, got);
        got += value.length;
        progress.set(book.id, got);
      }
      if (got !== zip.length) throw new Error('the archive is smaller than its pin');
      const sha = hex(await crypto.subtle.digest('SHA-256', zip));
      if (sha !== book.sha256) throw new Error(`the archive hashes to ${sha}, not to its pin`);

      const { stream } = await unzipFirst(new Blob([zip]));
      await writeStream([DOWNLOADED], book.id, stream);
      indexes.delete(book.id);
      await load();
    } catch (e) {
      await removeFile([DOWNLOADED], book.id).catch(() => undefined);
      error.value = `${book.id} was not downloaded: ${message(e)}`;
    } finally {
      progress.delete(book.id);
      await estimate();
    }
  }

  async function remove(book: BookEntry): Promise<void> {
    await removeFile([DOWNLOADED], book.id).catch(() => undefined);
    indexes.delete(book.id);
    await load();
  }

  /** Removes every downloaded listed opening book from OPFS; local books stay untouched. */
  async function clearDownloads(): Promise<void> {
    for (const id of downloaded.value.keys()) indexes.delete(id);
    downloaded.value = new Map();
    dir = undefined;
    await removeFolder([], DOWNLOADED).catch(() => undefined);
    await load();
  }

  /** Drops cached directory handles and opening indexes after OPFS folders are wiped externally. */
  function resetHandles(): void {
    dir = undefined;
    userDir = undefined;
    indexes.clear();
    downloaded.value = new Map();
    user.value = [];
  }

  /**
   * Adds a book from a file of the user's: a .pgn or .epd file, or a zip archive that holds one.
   * The book is copied into OPFS as it streams, then every opening in it is read; a book with one
   * that does not read is refused, with that opening named.
   */
  async function add(file: File): Promise<void> {
    if (adding.value) return;
    adding.value = { name: file.name, checked: 0, total: 0 };
    error.value = '';
    let id = file.name;
    let written = false;
    try {
      let source: ReadableStream<Uint8Array>;
      if (/\.zip$/i.test(file.name)) {
        const inner = await unzipFirst(
          file,
          (n) => !n.startsWith('__MACOSX/') && bookFormat(n) !== undefined,
        ).catch((e: unknown) => {
          throw new Error(
            message(e) === 'the archive holds no file it can use'
              ? 'the archive holds no .pgn or .epd file'
              : message(e),
          );
        });
        id = inner.name.split(/[/\\]/).at(-1) ?? inner.name;
        source = inner.stream;
      } else {
        if (file.size >= MAX_BYTES) throw new Error('a book must be under 4 GB');
        source = file.stream();
      }
      const format = bookFormat(id);
      if (!format)
        throw new Error('a book is a .pgn or .epd file, or a zip archive that holds one');
      if (list.some((b) => b.id === id) || user.value.some((b) => b.id === id))
        throw new Error(`a book named ${id} is already in browser; rename the file to add it`);

      written = true;
      await writeStream([USER], id, source);
      const book = await (await (await userFolder()).getFileHandle(id)).getFile();
      if (book.size >= MAX_BYTES) throw new Error('a book must be under 4 GB');
      const starts = await indexBook(book, format);
      if (starts.length === 0) {
        throw new Error(
          format === 'pgn'
            ? 'it holds no games: each game starts with an [Event tag at the start of a line'
            : 'it holds no positions',
        );
      }
      adding.value.total = starts.length;
      const { chess960 } = await checkBook(book, format, starts, (n) => {
        if (adding.value) adding.value.checked = n;
      });
      const entry: UserBook = {
        id,
        format,
        positions: starts.length,
        bytes: book.size,
        added: Date.now(),
        ...(chess960 ? { chess960 } : {}),
      };
      const next = [...user.value, entry].toSorted((a, b) => a.id.localeCompare(b.id));
      await writeText([USER], USER_LIST, JSON.stringify(next));
      user.value = next;
      indexes.set(id, Promise.resolve(starts));
    } catch (e) {
      if (written) await removeFile([USER], id).catch(() => undefined);
      error.value = `${id} was not added: ${message(e)}`;
    } finally {
      adding.value = null;
      await estimate();
    }
  }

  /** drops then adds entries of the user's books' list, as a merge from a backup asks */
  async function mergeList(drop: readonly string[], put: readonly UserBook[]): Promise<void> {
    const saved = await readUserList();
    const kept = saved.filter((b) => !drop.includes(b.id) && !put.some((p) => p.id === b.id));
    for (const b of put) indexes.delete(b.id);
    await writeText(
      [USER],
      USER_LIST,
      JSON.stringify([...kept, ...put].toSorted((a, b) => a.id.localeCompare(b.id))),
    );
    await load();
  }

  /** deletes this browser's copy of a user's book; the user's own file is untouched */
  async function removeUser(id: string): Promise<void> {
    const next = user.value.filter((b) => b.id !== id);
    await writeText([USER], USER_LIST, JSON.stringify(next));
    user.value = next;
    await removeFile([USER], id).catch(() => undefined);
    indexes.delete(id);
    await estimate();
  }

  /** a book's file, its format and its index of opening starts, built on first use */
  async function opened(
    id: string,
  ): Promise<{ file: File; format: 'epd' | 'pgn'; starts: Uint32Array }> {
    const listedBook = list.find((b) => b.id === id);
    const book = listedBook ?? user.value.find((b) => b.id === id);
    if (!book) throw new Error(`no book ${id} in this browser`);
    const file = await (
      await (listedBook ? folder() : userFolder()).then((d) => d.getFileHandle(id))
    ).getFile();
    let index = indexes.get(id);
    if (!index) {
      const built = indexBook(file, book.format);
      indexes.set(id, built);
      built.catch(() => {
        if (indexes.get(id) === built) indexes.delete(id);
      });
      index = built;
    }
    return { file, format: book.format, starts: await index };
  }

  /**
   * An opening of a downloaded book, chosen by `u` in [0, 1) and read under `rules`: the same `u`
   * gives the same opening, so a pair's two games share one. The book's index is built on first
   * use.
   */
  async function openingAt(id: string, u: number, rules: Rules): Promise<Opening> {
    const { file, format, starts } = await opened(id);
    if (starts.length === 0) throw new Error(`${id} holds no openings`);
    return openingAt_(
      file,
      format,
      starts,
      Math.min(starts.length - 1, Math.floor(u * starts.length)),
      rules,
    );
  }

  /** the openings of a book that a query finds, as `searchBook` reads it; null once stale */
  async function search(
    id: string,
    query: string,
    limit: number,
    rules: Rules,
    stale?: () => boolean,
  ): Promise<BookSearch | null> {
    const { file, format, starts } = await opened(id);
    return searchBook(file, format, starts, query, limit, rules, stale);
  }

  /**
   * Why a book cannot be played under `rules`, for a setup to show; empty when it can. Only
   * Chess960 plays a book with castling rights only Chess960 has.
   */
  function rulesError(id: string, rules: Rules): string {
    const chess960 = usable.value.find((b) => b.id === id)?.chess960 === true;
    return chess960 && rules === 'standard' ? `${id}: Chess960 starts only` : '';
  }

  /** a random opening from a downloaded book, read under `rules` */
  function randomOpening(id: string, rules: Rules): Promise<Opening> {
    return openingAt(id, Math.random(), rules);
  }

  return {
    list,
    downloaded,
    user,
    usable,
    adding,
    storage,
    progress,
    error,
    loaded,
    load,
    download,
    remove,
    clearDownloads,
    resetHandles,
    add,
    removeUser,
    mergeList,
    openingAt,
    randomOpening,
    rulesError,
    search,
  };
});
