// Cache bản dịch IndexedDB cho Service Worker (giữ tối đa 100 video gần nhất).

const DB_NAME = "SubVideoCacheDB";
const DB_VERSION = 1;
const STORE_VIDEOS = "videos";
const MAX_CACHED_VIDEOS = 100;

let dbPromise = null;

function openCacheDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
        const store = db.createObjectStore(STORE_VIDEOS, { keyPath: "videoId" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbGetVideo(videoId) {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readonly");
    const req = tx.objectStore(STORE_VIDEOS).get(videoId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSaveSegments(videoId, { sourceLang, isNativeVi, model, glossaryHash, newSegments }) {
  const db = await openCacheDb();
  const existing = (await idbGetVideo(videoId)) || {
    videoId,
    sourceLang: sourceLang || "",
    isNativeVi: Boolean(isNativeVi),
    model: model || "",
    updatedAt: 0,
    segments: {},
  };

  existing.sourceLang = sourceLang || existing.sourceLang;
  existing.isNativeVi = Boolean(isNativeVi);
  existing.model = model || existing.model;
  existing.glossaryHash = glossaryHash || existing.glossaryHash || "";
  existing.updatedAt = Date.now();
  existing.segments = Object.assign({}, existing.segments, newSegments);

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readwrite");
    tx.objectStore(STORE_VIDEOS).put(existing);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  await trimOldCacheVideos(db);
}

async function trimOldCacheVideos(db) {
  try {
    const all = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      const req = tx.objectStore(STORE_VIDEOS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    if (all.length <= MAX_CACHED_VIDEOS) return;
    all.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    const toDelete = all.slice(0, all.length - MAX_CACHED_VIDEOS);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      const store = tx.objectStore(STORE_VIDEOS);
      for (const item of toDelete) store.delete(item.videoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (_e) {}
}

async function idbClearAll() {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readwrite");
    tx.objectStore(STORE_VIDEOS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbStats() {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      const req = tx.objectStore(STORE_VIDEOS).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => reject(req.error);
    });
  } catch (_e) {
    return 0;
  }
}
