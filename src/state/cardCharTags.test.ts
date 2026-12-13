import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 角色卡级角色库(state/cardCharTags.ts)集成测试:
 * 验证按角色卡隔离、新开聊天延续、纯自然语言条目、锁定及三层流转。
 */

interface FakeCtx {
  extensionSettings: Record<string, unknown>;
  chatMetadata: Record<string, unknown>;
  chat: Array<Record<string, unknown>>;
  characterId: number | string | null;
  characters: Array<{ name: string; avatar: string }>;
  groupId: string | null;
  groups: Array<{ id: string; name: string }>;
  saveSettingsDebounced: ReturnType<typeof vi.fn>;
  saveMetadataDebounced: ReturnType<typeof vi.fn>;
  saveChat: ReturnType<typeof vi.fn>;
}

let ctx: FakeCtx;
let activeCardMod: typeof import('@/state/activeCard');
let charTags: typeof import('@/state/charTags');
let globalTags: typeof import('@/state/globalCharTags');
let cardTags: typeof import('@/state/cardCharTags');

function makeEntry(name: string, fields: Record<string, string>, nl = '') {
  return {
    name,
    fields: { ...charTags.emptyCharFields(), ...fields },
    raw: '',
    nl,
    source: 'manual' as const,
    desc: '',
    history: [],
  };
}

beforeEach(async () => {
  vi.resetModules();
  ctx = {
    extensionSettings: {},
    chatMetadata: {},
    chat: [],
    characterId: 0,
    characters: [
      { name: '阿黛尔', avatar: 'adele.png' },
      { name: '小雪', avatar: 'yuki.png' },
    ],
    groupId: null,
    groups: [],
    saveSettingsDebounced: vi.fn(),
    saveMetadataDebounced: vi.fn(),
    saveChat: vi.fn(() => Promise.resolve()),
  };
  (globalThis as Record<string, unknown>).window = {
    SillyTavern: { getContext: () => ctx },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };
  activeCardMod = await import('@/state/activeCard');
  charTags = await import('@/state/charTags');
  globalTags = await import('@/state/globalCharTags');
  cardTags = await import('@/state/cardCharTags');
  globalTags.initGlobalCharTags();
  cardTags.initCardCharTags();
  charTags.hydrateCharTags();
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
  vi.restoreAllMocks();
});

describe('card char tag store', () => {
  it('按角色卡隔离存储，新开对话依然保留，切卡自动切换', () => {
    // 在阿黛尔卡添加纯自然语言角色
    expect(
      cardTags.upsertCardCharTag(
        makeEntry('卡内NPC', {}, '银发蓝瞳的女骑士，身披白金色轻甲。'),
      ),
    ).toBe(true);
    expect(cardTags.cardCharTagLib.cardKey).toBe('char:adele.png');
    expect(charTags.charTagLib.entries.map(e => e.name)).toEqual(['卡内NPC']);

    // 在同一张卡内新开一个空白对话(chatMetadata 清空) -> hydrateCharTags 后依然可用!
    ctx.chatMetadata = {};
    charTags.hydrateCharTags();
    expect(charTags.charTagLib.entries.map(e => e.name)).toEqual(['卡内NPC']);
    expect(charTags.lockedCharTagNames().has('卡内NPC')).toBe(true);

    // 切换到另一张卡(小雪) -> 阿黛尔卡的角色不会污染过来
    ctx.characterId = 1;
    activeCardMod.refreshActiveCard();
    charTags.hydrateCharTags();
    expect(cardTags.cardCharTagLib.cardKey).toBe('char:yuki.png');
    expect(cardTags.cardCharTagLib.entries).toEqual([]);
    expect(charTags.charTagLib.entries).toEqual([]);

    // 切回阿黛尔卡 -> 自动恢复
    ctx.characterId = 0;
    activeCardMod.refreshActiveCard();
    charTags.hydrateCharTags();
    expect(cardTags.cardCharTagLib.entries.map(e => e.name)).toEqual(['卡内NPC']);
  });

  it('未打开任何角色卡时不允许保存到角色卡库', () => {
    ctx.characterId = null;
    activeCardMod.refreshActiveCard();
    expect(cardTags.upsertCardCharTag(makeEntry('无卡角色', { hair: 'black' }))).toBe(false);
  });

  it('三层流转: 本聊天 -> 存到本角色卡 -> 复制到本聊天 / 提升为全局', () => {
    // 1. 本聊天建一条条目
    expect(charTags.upsertCharTag(makeEntry('林风', { sex: '1boy', hair: 'short black hair' }))).toBe(true);
    expect(charTags.charTagBaseNames.has('林风')).toBe(true);

    // 2. 存到本角色卡:进入卡库并移出本聊天基线
    expect(cardTags.promoteCharTagToCard('林风')).toBe(true);
    expect(cardTags.findCardCharTag('林风')?.fields.hair).toBe('short black hair');
    expect(charTags.charTagBaseNames.has('林风')).toBe(false);
    expect(charTags.charTagLib.entries.map(e => e.name)).toEqual(['林风']);

    // 3. 复制回本聊天:本聊天覆盖且脱离锁定
    expect(cardTags.copyCardCharTagToChat('林风')).toBe(true);
    expect(charTags.charTagBaseNames.has('林风')).toBe(true);
    expect(charTags.lockedCharTagNames().has('林风')).toBe(false);

    // 4. 再存回卡库，然后提升为全局
    expect(cardTags.promoteCharTagToCard('林风')).toBe(true);
    expect(cardTags.promoteCardCharTagToGlobal('林风')).toBe(true);
    expect(cardTags.findCardCharTag('林风')).toBeUndefined();
    expect(globalTags.findGlobalCharTag('林风')?.fields.hair).toBe('short black hair');
  });
});
