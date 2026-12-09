const DB_NAME = 'fix-it-myself-web-files';
const STORE_NAME = 'repair-photos';
const objectUrlIds = new Map();
let databasePromise;

function photoDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('Browser photo storage is unavailable.'));
        return;
      }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open browser photo storage.'));
    });
  }
  return databasePromise;
}

async function readPhoto(id) {
  const db = await photoDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read the saved repair photo.'));
  });
}

export async function saveWebRepairPhoto(uri, id) {
  const response = await fetch(uri);
  if (!response.ok) throw new Error('Could not read the selected photo.');
  const blob = await response.blob();
  const db = await photoDatabase();
  await new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(blob, id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('Could not save the repair photo.'));
  });
  const objectUrl = URL.createObjectURL(blob);
  objectUrlIds.set(objectUrl, id);
  return objectUrl;
}

export async function restoreWebRepairPhoto(reference) {
  if (typeof reference !== 'string' || !reference.startsWith('web-photo:')) return reference;
  const id = reference.slice('web-photo:'.length);
  const blob = await readPhoto(id);
  if (!blob) return null;
  const objectUrl = URL.createObjectURL(blob);
  objectUrlIds.set(objectUrl, id);
  return objectUrl;
}

export function webPhotoReference(uri) {
  if (typeof uri !== 'string') return uri;
  if (uri.startsWith('web-photo:')) return uri;
  const id = objectUrlIds.get(uri);
  return id ? `web-photo:${id}` : uri;
}

export async function deleteWebRepairPhoto(uri) {
  if (typeof uri !== 'string') return;
  const id = uri.startsWith('web-photo:') ? uri.slice('web-photo:'.length) : objectUrlIds.get(uri);
  if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  if (!id) return;
  const db = await photoDatabase();
  await new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('Could not delete the saved repair photo.'));
  });
  for (const [objectUrl, objectId] of objectUrlIds) {
    if (objectId === id) {
      URL.revokeObjectURL(objectUrl);
      objectUrlIds.delete(objectUrl);
    }
  }
}
