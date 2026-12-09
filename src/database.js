import * as SQLite from 'expo-sqlite';
import { removeDemoRepairs, removeSeededToolSelection } from './repairSeeds';

const DB_NAME = 'fix-it-myself.db';
let databasePromise;

async function database() {
  if (!databasePromise) {
    databasePromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS app_state (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS repairs (
          id TEXT PRIMARY KEY NOT NULL,
          position INTEGER NOT NULL,
          title TEXT NOT NULL,
          meta TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'In progress',
          image_uri TEXT,
          result_json TEXT NOT NULL DEFAULT '{}',
          progress_json TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
      return db;
    })();
  }
  return databasePromise;
}

function parseJSON(value, fallback) {
  if (typeof value !== 'string') return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

async function writeRepairs(db, repairs) {
  const safeRepairs = Array.isArray(repairs) ? repairs : [];
  await db.withTransactionAsync(async () => {
    for (let position = 0; position < safeRepairs.length; position += 1) {
      const repair = safeRepairs[position];
      if (!repair || typeof repair.id !== 'string' || typeof repair.title !== 'string') continue;
      await db.runAsync(
        `INSERT INTO repairs (id, position, title, meta, status, image_uri, result_json, progress_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET position=excluded.position, title=excluded.title,
           meta=excluded.meta, status=excluded.status, image_uri=excluded.image_uri,
           result_json=excluded.result_json, progress_json=excluded.progress_json`,
        repair.id, position, repair.title, repair.meta || '', repair.status || 'In progress',
        repair.image || null, JSON.stringify(repair.result || {}),
        repair.progress ? JSON.stringify(repair.progress) : null,
      );
    }
    if (safeRepairs.length) {
      const ids = safeRepairs.filter(r => r?.id).map(r => r.id);
      const placeholders = ids.map(() => '?').join(',');
      await db.runAsync(`DELETE FROM repairs WHERE id NOT IN (${placeholders || "''"})`, ...ids);
    } else {
      await db.runAsync('DELETE FROM repairs');
    }
  });
}

export async function initializeAppDatabase({ legacy, storageKeys, defaults }) {
  const db = await database();
  const marker = await db.getFirstAsync('SELECT value FROM app_state WHERE key = ?', 'migration_v1_done');
  if (!marker) {
    await db.withTransactionAsync(async () => {
      for (const key of Object.values(storageKeys)) {
        const raw = legacy[key];
        if (raw != null) await db.runAsync('INSERT OR IGNORE INTO app_state (key, value) VALUES (?, ?)', key, raw);
      }
      const storedRepairs = parseJSON(legacy[storageKeys.repairs], defaults.repairs);
      const oldRepairs = Array.isArray(storedRepairs) ? storedRepairs : defaults.repairs;
      for (let i = 0; i < oldRepairs.length; i += 1) {
        const repair = oldRepairs[i];
        if (!repair || typeof repair.id !== 'string' || typeof repair.title !== 'string') continue;
        await db.runAsync(
          `INSERT OR IGNORE INTO repairs (id, position, title, meta, status, image_uri, result_json, progress_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          repair.id, i, repair.title, repair.meta || '', repair.status || 'In progress', repair.image || null,
          JSON.stringify(repair.result || {}), repair.progress ? JSON.stringify(repair.progress) : null,
        );
      }
      await db.runAsync('INSERT INTO app_state (key, value) VALUES (?, ?)', 'migration_v1_done', 'true');
    });
  }
  const cleanupMarker = await db.getFirstAsync('SELECT value FROM app_state WHERE key = ?', 'migration_v2_seed_cleanup_done');
  if (!cleanupMarker) {
    const repairState = await db.getFirstAsync('SELECT value FROM app_state WHERE key = ?', storageKeys.repairs);
    const toolState = await db.getFirstAsync('SELECT value FROM app_state WHERE key = ?', storageKeys.tools);
    const shoppingState = await db.getFirstAsync('SELECT value FROM app_state WHERE key = ?', storageKeys.shopping);
    const repairs = removeDemoRepairs(parseJSON(repairState?.value, []));
    const { tools, shopping } = removeSeededToolSelection(
      parseJSON(toolState?.value, null), parseJSON(shoppingState?.value, null),
    );
    await db.withTransactionAsync(async () => {
      for (const id of ['tap', 'chair', 'socket']) await db.runAsync('DELETE FROM repairs WHERE id = ?', id);
      await db.runAsync(
        'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        storageKeys.repairs, JSON.stringify(repairs),
      );
      if (tools != null) await db.runAsync('UPDATE app_state SET value = ? WHERE key = ?', JSON.stringify(tools), storageKeys.tools);
      if (shopping != null) await db.runAsync('UPDATE app_state SET value = ? WHERE key = ?', JSON.stringify(shopping), storageKeys.shopping);
      await db.runAsync('INSERT INTO app_state (key, value) VALUES (?, ?)', 'migration_v2_seed_cleanup_done', 'true');
    });
  }
  const state = await loadAppDatabaseState();
  state[storageKeys.repairs] = state.repairs;
  return state;
}

export async function loadAppDatabaseState() {
  const db = await database();
  const rows = await db.getAllAsync('SELECT key, value FROM app_state');
  const state = Object.fromEntries(rows.map(row => [row.key, parseJSON(row.value, row.value)]));
  const repairRows = await db.getAllAsync('SELECT * FROM repairs ORDER BY position ASC, created_at DESC');
  state.repairs = repairRows.map(row => ({
    id: row.id,
    title: row.title,
    meta: row.meta,
    status: row.status,
    image: row.image_uri,
    result: parseJSON(row.result_json, {}),
    ...(row.progress_json ? { progress: parseJSON(row.progress_json, undefined) } : {}),
  }));
  return state;
}

export async function saveAppDatabaseState({ storageKeys, repairs, tools, shopping, profile, dark, notifications, language, onboarded }) {
  const db = await database();
  const values = [
    [storageKeys.repairs, repairs], [storageKeys.tools, tools], [storageKeys.shopping, shopping], [storageKeys.profile, profile],
    [storageKeys.dark, dark], [storageKeys.notifications, notifications], [storageKeys.language, language],
    [storageKeys.onboarded, onboarded],
  ];
  await db.withTransactionAsync(async () => {
    for (const [key, value] of values) {
      await db.runAsync('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
    }
  });
  await writeRepairs(db, repairs);
}

export async function deleteRepairFromDatabase(id) {
  const db = await database();
  await db.runAsync('DELETE FROM repairs WHERE id = ?', id);
}
