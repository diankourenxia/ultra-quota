/**
 * UltraQuota — Lightweight IndexedDB blob store for local reference images.
 * Shared between dashboard.html and background.js Service Worker (same extension origin)
 * so ComfyUI uploads never bloat chrome.storage.local with megabytes of base64.
 */

const DB_NAME = "ultraQuotaRefs.v1";
const STORE_NAME = "blobs";
const memoryFallback = new Map();

function hasIndexedDb() {
  return typeof indexedDB !== "undefined" && typeof indexedDB.open === "function";
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("无法打开本地参考图缓存"));
  });
}

export async function putRefBlob(blob, filename = "ref.png") {
  const id = `ref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const record = { id, name: String(filename || "ref.png"), type: blob?.type || "image/png", blob, createdAt: Date.now() };
  if (!hasIndexedDb()) {
    memoryFallback.set(id, record);
    return { id, name: record.name, type: record.type };
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("保存参考图失败"));
  });
  db.close();
  return { id, name: record.name, type: record.type };
}

export async function getRefBlob(id) {
  if (!hasIndexedDb()) return memoryFallback.get(id) || null;
  const db = await openDb();
  const record = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error("读取参考图失败"));
  });
  db.close();
  return record;
}

export async function deleteRefBlobs(ids = []) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return;
  if (!hasIndexedDb()) {
    for (const id of list) memoryFallback.delete(id);
    return;
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    for (const id of list) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("清理参考图失败"));
  });
  db.close();
}
