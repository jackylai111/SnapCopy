const DB_NAME = 'snapcopy_captures_v1';
const DB_VERSION = 1;
const CAPTURES_STORE = 'captures';
const MODELS_STORE = 'models';

const MAX_CAPTURES = 10;
const CAPTURE_TTL_MS = 2 * 60 * 60 * 1000;

export interface StoredCapture {
  id: string;
  blob: Blob;
  width: number;
  height: number;
  title: string;
  sourceUrl: string;
  createdAt: number;
  autoOcr?: boolean;
}

interface StoredModel {
  key: string;
  data: ArrayBuffer;
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CAPTURES_STORE)) {
        db.createObjectStore(CAPTURES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(MODELS_STORE)) {
        db.createObjectStore(MODELS_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function saveCapture(record: StoredCapture): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(CAPTURES_STORE, 'readwrite');
    const store = tx.objectStore(CAPTURES_STORE);
    store.put(record);

    const all = await requestToPromise(store.getAll() as IDBRequest<StoredCapture[]>);
    const cutoff = Date.now() - CAPTURE_TTL_MS;
    const valid: StoredCapture[] = [];
    for (const item of all) {
      if (item.createdAt < cutoff && item.id !== record.id) {
        store.delete(item.id);
      } else {
        valid.push(item);
      }
    }

    if (valid.length > MAX_CAPTURES) {
      valid.sort((a, b) => a.createdAt - b.createdAt);
      const excess = valid.length - MAX_CAPTURES;
      for (let i = 0; i < excess; i++) {
        if (valid[i].id !== record.id) {
          store.delete(valid[i].id);
        }
      }
    }

    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function getCapture(id: string): Promise<StoredCapture | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(CAPTURES_STORE, 'readonly');
    const res = await requestToPromise(tx.objectStore(CAPTURES_STORE).get(id) as IDBRequest<StoredCapture | undefined>);
    return res ?? null;
  } finally {
    db.close();
  }
}

export async function listCaptures(): Promise<StoredCapture[]> {
  const db = await openDb();
  try {
    const tx = db.transaction(CAPTURES_STORE, 'readonly');
    const all = await requestToPromise(
      tx.objectStore(CAPTURES_STORE).getAll() as IDBRequest<StoredCapture[]>,
    );
    const cutoff = Date.now() - CAPTURE_TTL_MS;
    return all
      .filter((item) => item.createdAt >= cutoff)
      .sort((a, b) => b.createdAt - a.createdAt);
  } finally {
    db.close();
  }
}

export async function deleteCapture(id: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(CAPTURES_STORE, 'readwrite');
    tx.objectStore(CAPTURES_STORE).delete(id);
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function getCachedModel(key: string): Promise<ArrayBuffer | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(MODELS_STORE, 'readonly');
    const res = await requestToPromise(tx.objectStore(MODELS_STORE).get(key) as IDBRequest<StoredModel | undefined>);
    return res?.data ?? null;
  } finally {
    db.close();
  }
}

export async function putCachedModel(key: string, data: ArrayBuffer): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(MODELS_STORE, 'readwrite');
    tx.objectStore(MODELS_STORE).put({ key, data, updatedAt: Date.now() } satisfies StoredModel);
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function deleteCachedModel(key: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(MODELS_STORE, 'readwrite');
    tx.objectStore(MODELS_STORE).delete(key);
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function clearCachedModels(): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(MODELS_STORE, 'readwrite');
    tx.objectStore(MODELS_STORE).clear();
    await txDone(tx);
  } finally {
    db.close();
  }
}
