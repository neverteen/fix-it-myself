import AsyncStorage from '@react-native-async-storage/async-storage';
import { restoreWebRepairPhoto, webPhotoReference } from './webPhotoStore';

const WEB_STATE_KEY = 'fix-it-myself-web-state-v1';

function parseJSON(value, fallback) {
  if (typeof value !== 'string') return value == null ? fallback : value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function readLegacy(legacy, key, fallback) {
  return parseJSON(legacy?.[key], fallback);
}

async function persistWebState(state, repairStorageKey) {
  const repairs = Array.isArray(state[repairStorageKey]) ? state[repairStorageKey] : [];
  const storedRepairs = await Promise.all(repairs.map(async repair => ({
    ...repair,
    image: await webPhotoReference(repair?.image),
  })));
  await AsyncStorage.setItem(WEB_STATE_KEY, JSON.stringify({ ...state, [repairStorageKey]: storedRepairs }));
}

async function restoreRepairs(repairs) {
  if (!Array.isArray(repairs)) return [];
  return Promise.all(repairs.map(async repair => ({
    ...repair,
    image: await restoreWebRepairPhoto(repair?.image),
  })));
}

export async function initializeAppDatabase({ legacy, storageKeys, defaults }) {
  const existing = parseJSON(await AsyncStorage.getItem(WEB_STATE_KEY), null);
  if (existing && typeof existing === 'object') {
    return { ...existing, [storageKeys.repairs]: await restoreRepairs(existing[storageKeys.repairs]) };
  }

  const state = {};
  for (const key of Object.values(storageKeys)) {
    const fallback = key === storageKeys.repairs ? defaults.repairs : null;
    state[key] = readLegacy(legacy, key, fallback);
  }
  if (!Array.isArray(state[storageKeys.repairs])) state[storageKeys.repairs] = defaults.repairs || [];
  await persistWebState(state, storageKeys.repairs);
  return { ...state, [storageKeys.repairs]: await restoreRepairs(state[storageKeys.repairs]) };
}

export async function saveAppDatabaseState({ storageKeys, repairs, tools, shopping, profile, dark, notifications, language, onboarded }) {
  const existing = parseJSON(await AsyncStorage.getItem(WEB_STATE_KEY), {}) || {};
  const state = {
    ...existing,
    [storageKeys.tools]: tools,
    [storageKeys.shopping]: shopping,
    [storageKeys.profile]: profile,
    [storageKeys.dark]: dark,
    [storageKeys.notifications]: notifications,
    [storageKeys.language]: language,
    [storageKeys.onboarded]: onboarded,
    [storageKeys.repairs]: repairs,
  };
  await persistWebState(state, storageKeys.repairs);
}

export async function deleteRepairFromDatabase(id) {
  const state = parseJSON(await AsyncStorage.getItem(WEB_STATE_KEY), {}) || {};
  const repairKey = Object.keys(state).find(key => key.endsWith('-repairs')) || 'fixit-repairs';
  state[repairKey] = (Array.isArray(state[repairKey]) ? state[repairKey] : []).filter(repair => repair.id !== id);
  await persistWebState(state, repairKey);
}
