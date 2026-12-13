import { reactive, watch } from 'vue';

import { getContext } from '@/st/context';
import { activeCard, readCurrentCardInfo, refreshActiveCard } from '@/state/activeCard';
import {
  findCharTag,
  normalizeCharTagStore,
  recomputeCharTags,
  removeCharTag,
  setBeforeCharTagHydrate,
  setCardCharTagSource,
  upsertCharTag,
  type CharTagEntry,
} from '@/state/charTags';
import { upsertGlobalCharTag } from '@/state/globalCharTags';

/**
 * 角色卡级角色固定外貌库 —— 按 ST 角色卡(char:<avatar>)或群聊(group:<id>)隔离存储,
 * 同卡内跨所有新旧聊天共享,换卡自动切换,不污染其他卡或全局 token 预算。
 *
 * 与全局库一样,AI 的 changes 永不自动改写本层(由锁定名机制保护),
 * 只有用户手动添加/编辑/从本聊天存入会更新本层;若某聊天手动建了同名条目,则本聊天优先生效。
 */

const CARD_KEY = 'baibai_image_char_card';
const CARD_EVENT = 'st-baibai-image:char-card-changed';
const SCHEMA_VERSION = 1;

interface CardCharTagStore {
  schemaVersion: number;
  revision: number;
  byCard: Record<string, CharTagEntry[]>;
}

export const cardCharTagLib = reactive<{ cardKey: string; entries: CharTagEntry[] }>({
  cardKey: '',
  entries: [],
});

let storeByCard: Record<string, CharTagEntry[]> = {};
let fingerprint = '';
let revision = 0;
let listenerBound = false;
let watcherBound = false;

function fingerprintOf(entries: CharTagEntry[]): string {
  return JSON.stringify(entries);
}

/** 角色卡条目不带本聊天楼层变更历史。 */
function normalizeCardEntries(raw: unknown): CharTagEntry[] {
  return normalizeCharTagStore(raw).map(entry => ({ ...entry, history: [] }));
}

function readStore(raw: unknown): CardCharTagStore | null {
  if (!raw || typeof raw !== 'object') return null;
  const store = raw as Partial<CardCharTagStore>;
  if (!store.byCard || typeof store.byCard !== 'object' || Array.isArray(store.byCard)) return null;
  const byCard: Record<string, CharTagEntry[]> = {};
  for (const [key, value] of Object.entries(store.byCard)) {
    const cleanKey = key.trim();
    if (!cleanKey || !Array.isArray(value)) continue;
    const entries = normalizeCardEntries({ version: 3, entries: value });
    if (entries.length) byCard[cleanKey] = entries;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    revision:
      typeof store.revision === 'number' && Number.isFinite(store.revision)
        ? Math.max(0, Math.floor(store.revision))
        : 0,
    byCard,
  };
}

function persist(): void {
  const ctx = getContext();
  if (!ctx?.extensionSettings) return;
  revision += 1;
  const cleanByCard: Record<string, CharTagEntry[]> = {};
  for (const [key, list] of Object.entries(storeByCard)) {
    if (list.length) cleanByCard[key] = JSON.parse(JSON.stringify(list)) as CharTagEntry[];
  }
  const store: CardCharTagStore = {
    schemaVersion: SCHEMA_VERSION,
    revision,
    byCard: cleanByCard,
  };
  ctx.extensionSettings[CARD_KEY] = store;
  ctx.saveSettingsDebounced?.();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent(CARD_EVENT, {
        detail: { revision: store.revision, source: 'ST-BaiBai-Image' },
      }),
    );
  }
}

function syncActiveBucket(recompute = true): boolean {
  const nextKey = activeCard.key || readCurrentCardInfo().key;
  const nextEntries = nextKey ? normalizeCardEntries({ version: 3, entries: storeByCard[nextKey] ?? [] }) : [];
  const nextFp = fingerprintOf(nextEntries);
  if (nextKey === cardCharTagLib.cardKey && nextFp === fingerprint) return false;
  cardCharTagLib.cardKey = nextKey;
  cardCharTagLib.entries = nextEntries;
  fingerprint = nextFp;
  if (recompute) recomputeCharTags();
  return true;
}

function applyStore(store: CardCharTagStore, recompute = true): void {
  revision = Math.max(revision, store.revision);
  storeByCard = store.byCard;
  syncActiveBucket(recompute);
}

function bindListener(): void {
  if (!listenerBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    listenerBound = true;
    window.addEventListener(CARD_EVENT, () => {
      const ctx = getContext();
      const store = readStore(ctx?.extensionSettings?.[CARD_KEY]);
      if (store) applyStore(store, true);
    });
  }
  if (!watcherBound) {
    watcherBound = true;
    watch(
      () => activeCard.key,
      () => syncActiveBucket(true),
    );
  }
}

/** 主动同步当前激活角色卡的条目桶(面板打开或 CHAT_CHANGED 重水合前兜底调用)。 */
export function refreshCardCharTags(recompute = true): void {
  const ctx = getContext();
  if (ctx?.extensionSettings) {
    const store = readStore(ctx.extensionSettings[CARD_KEY]);
    if (store) {
      applyStore(store, recompute);
      return;
    }
  }
  syncActiveBucket(recompute);
}

/**
 * 启动初始化:必须在 bindCharTagSync 之前调用。
 * 注入本层来源以及 hydrateCharTags 前置钩子(确保切卡时先刷新本层再重算合并库)。
 */
export function initCardCharTags(): void {
  setCardCharTagSource(() => cardCharTagLib.entries);
  setBeforeCharTagHydrate(() => {
    refreshActiveCard();
    refreshCardCharTags(false);
  });
  storeByCard = {};
  fingerprint = '';
  cardCharTagLib.cardKey = '';
  cardCharTagLib.entries = [];
  refreshActiveCard();
  refreshCardCharTags(true);
  bindListener();
}

export function findCardCharTag(name: string): CharTagEntry | undefined {
  const clean = name.trim();
  return cardCharTagLib.entries.find(entry => entry.name === clean);
}

/** 新增/覆盖当前角色卡的角色条目(oldName 用于改名);未打开角色卡时返回 false。 */
export function upsertCardCharTag(entry: CharTagEntry, oldName?: string): boolean {
  const cardKey = activeCard.key || readCurrentCardInfo().key;
  if (!cardKey) return false;
  const name = entry.name.trim();
  const [normalized] = normalizeCardEntries({ version: 3, entries: [{ ...entry, name }] });
  if (!normalized) return false;
  const list = [...(storeByCard[cardKey] ?? [])];
  if (oldName && oldName !== name) {
    const oldIndex = list.findIndex(candidate => candidate.name === oldName);
    if (oldIndex >= 0) list.splice(oldIndex, 1);
  }
  const index = list.findIndex(candidate => candidate.name === name);
  if (index >= 0) list[index] = normalized;
  else list.push(normalized);
  storeByCard[cardKey] = list;
  cardCharTagLib.cardKey = cardKey;
  cardCharTagLib.entries = list;
  fingerprint = fingerprintOf(list);
  persist();
  recomputeCharTags();
  return true;
}

export function removeCardCharTag(name: string): boolean {
  const cardKey = activeCard.key || readCurrentCardInfo().key;
  if (!cardKey) return false;
  const clean = name.trim();
  const list = [...(storeByCard[cardKey] ?? [])];
  const index = list.findIndex(entry => entry.name === clean);
  if (index < 0) return false;
  list.splice(index, 1);
  if (list.length) storeByCard[cardKey] = list;
  else delete storeByCard[cardKey];
  cardCharTagLib.cardKey = cardKey;
  cardCharTagLib.entries = list;
  fingerprint = fingerprintOf(list);
  persist();
  recomputeCharTags();
  return true;
}

/** 把本聊天角色的当前生效值存到本角色卡(同卡新旧对话共享),并删除本聊天副本。 */
export function promoteCharTagToCard(name: string): boolean {
  const current = findCharTag(name.trim());
  if (!current) return false;
  if (!upsertCardCharTag({ ...current, fields: { ...current.fields }, history: [] })) return false;
  removeCharTag(name);
  return true;
}

/** 从本角色卡复制到当前聊天(之后本聊天以副本为准,允许 AI 随剧情改动)。 */
export function copyCardCharTagToChat(name: string): boolean {
  const cardEntry = findCardCharTag(name);
  if (!cardEntry) return false;
  return upsertCharTag(
    { ...cardEntry, fields: { ...cardEntry.fields }, source: 'manual', history: [] },
    undefined,
    { recordChanges: false },
  );
}

/** 把本角色卡条目提升到全局角色库(所有卡共享),并从本角色卡移除。 */
export function promoteCardCharTagToGlobal(name: string): boolean {
  const cardEntry = findCardCharTag(name);
  if (!cardEntry) return false;
  if (!upsertGlobalCharTag({ ...cardEntry, fields: { ...cardEntry.fields }, history: [] })) return false;
  removeCardCharTag(name);
  return true;
}
