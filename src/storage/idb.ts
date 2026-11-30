/**
 * Values kept in IndexedDB by key, for what localStorage cannot hold, such as a folder's handle,
 * which only a structured clone keeps.
 */

const DB = 'ratchet-ui';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB did not open'));
  });
}

async function run(
  mode: IDBTransactionMode,
  op: (s: IDBObjectStore) => IDBRequest,
): Promise<unknown> {
  const db = await open();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      let result: unknown;
      req.onsuccess = () => {
        result = req.result;
        if (mode === 'readonly') resolve(result);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB failed'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      if (mode !== 'readonly') tx.oncomplete = () => resolve(result);
    });
  } finally {
    db.close();
  }
}

/** the value kept under a key; undefined when none is */
export const getValue = (key: string): Promise<unknown> => run('readonly', (s) => s.get(key));

export async function setValue(key: string, value: unknown): Promise<void> {
  await run('readwrite', (s) => s.put(value, key));
}

export async function deleteValue(key: string): Promise<void> {
  await run('readwrite', (s) => s.delete(key));
}

/** Removes every key in the IndexedDB store. */
export async function clearStore(): Promise<void> {
  await run('readwrite', (s) => s.clear());
}

/** Removes all string keys starting with `prefix` from the IndexedDB store. */
export async function deleteKeysByPrefix(prefix: string): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const req = store.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
          store.delete(cursor.key);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB cursor failed'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.oncomplete = () => resolve();
    });
  } finally {
    db.close();
  }
}
