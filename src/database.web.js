import AsyncStorage from '@react-native-async-storage/async-storage';
import { deleteWebRepairPhoto, restoreWebRepairPhoto, webPhotoReference } from './webPhotoStore';
import { isDemoRepair, removeDemoRepairs, removeSeededToolSelection } from './repairSeeds';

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
    const storedRepairs = Array.isArray(existing[storageKeys.repairs]) ? existing[storageKeys.repairs] : [];
    const repairs = removeDemoRepairs(storedRepairs);
    const { tools, shopping } = removeSeededToolSelection(
      existing[storageKeys.tools], existing[storageKeys.shopping],
    );
    const next = { ...existing, [storageKeys.repairs]: repairs, [storageKeys.tools]: tools, [storageKeys.shopping]: shopping };
    if (repairs.length !== storedRepairs.length) {
      await Promise.all(storedRepairs.filter(isDemoRepair).map(repair => deleteWebRepairPhoto(repair.image).catch(() => {})));
    }
    if (repairs.length !== storedRepairs.length || tools !== existing[storageKeys.tools] || shopping !== existing[storageKeys.shopping]) {
      await persistWebState(next, storageKeys.repairs);
    }
    return { ...next, [storageKeys.repairs]: await restoreRepairs(repairs) };
  }

  const state = {};
  for (const key of Object.values(storageKeys)) {
    const fallback = key === storageKeys.repairs ? defaults.repairs : null;
    state[key] = readLegacy(legacy, key, fallback);
  }
  state[storageKeys.repairs] = removeDemoRepairs(state[storageKeys.repairs] || defaults.repairs || []);
  const cleanSelection = removeSeededToolSelection(state[storageKeys.tools], state[storageKeys.shopping]);
  state[storageKeys.tools] = cleanSelection.tools;
  state[storageKeys.shopping] = cleanSelection.shopping;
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
