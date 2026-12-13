import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requestFloorTags: vi.fn(async () => {}),
  requestFocusedFloorTags: vi.fn(async () => {}),
  confirmDialog: vi.fn(async () => true),
  openSegmentPicker: vi.fn(async () => null as unknown),
  context: {
    chat: [] as Array<{ mes: string; is_user?: boolean; is_system?: boolean }>,
  },
}));

vi.mock('@/autoTag/runner', () => ({
  requestFloorTags: mocks.requestFloorTags,
  requestFocusedFloorTags: mocks.requestFocusedFloorTags,
}));
vi.mock('@/components/confirm', () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock('@/floor/segmentPicker', () => ({ openSegmentPicker: mocks.openSegmentPicker }));
vi.mock('@/floor/chatObserver', () => ({
  ensureChatObserver: () => true,
  onChatMutation: vi.fn(),
}));
vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
  isAiStoryMessage: (m: { is_user?: boolean; is_system?: boolean } | undefined) =>
    !!m && !m.is_user && !m.is_system,
}));

interface FakeEl {
  tagName: string;
  className: string;
  title: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Record<string, Array<(e?: unknown) => void>>;
  classList: {
    has: (cls: string) => boolean;
    toggle: (cls: string, force?: boolean) => void;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
  appendChild: (child: FakeEl) => FakeEl;
  closest: (sel: string) => FakeEl | null;
  querySelector: (sel: string) => FakeEl | null;
  remove: () => void;
  click: () => Promise<void>;
}

function makeEl(tag = 'div', className = '', attrs: Record<string, string> = {}): FakeEl {
  const el: FakeEl = {
    tagName: tag,
    className,
    title: '',
    dataset: {},
    attrs: { ...attrs },
    children: [],
    parent: null,
    listeners: {},
    classList: {
      has: cls => el.className.split(/\s+/).includes(cls),
      toggle: (cls, force) => {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        const shouldAdd = force ?? !set.has(cls);
        if (shouldAdd) set.add(cls);
        else set.delete(cls);
        el.className = [...set].join(' ');
      },
    },
    setAttribute: (k, v) => {
      el.attrs[k] = v;
    },
    getAttribute: k => el.attrs[k] ?? null,
    addEventListener: (ev, fn) => {
      (el.listeners[ev] ??= []).push(fn);
    },
    appendChild: child => {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    closest: sel => {
      const want = sel.startsWith('.') ? sel.slice(1) : sel;
      let cur: FakeEl | null = el;
      while (cur) {
        if (cur.classList.has(want)) return cur;
        cur = cur.parent;
      }
      return null;
    },
    querySelector: sel => {
      const want = sel.startsWith('.') ? sel.slice(1) : sel;
      for (const child of el.children) {
        if (child.classList.has(want)) return child;
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    remove: () => {
      if (!el.parent) return;
      el.parent.children = el.parent.children.filter(c => c !== el);
      el.parent = null;
    },
    click: async () => {
      for (const fn of el.listeners.click ?? []) await fn();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
  return el;
}

describe('floor action buttons', () => {
  let mesEl: FakeEl;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mesEl = makeEl('div', 'mes', { mesid: '0' });
    const extra = makeEl('div', 'extraMesButtons');
    mesEl.appendChild(extra);

    vi.stubGlobal('toastr', { warning: vi.fn(), info: vi.fn(), error: vi.fn() });
    vi.stubGlobal('document', {
      createElement: (tag: string) => makeEl(tag),
      querySelectorAll: (sel: string) => (sel === '#chat .mes' ? [mesEl] : []),
    });
    const { settings } = await import('@/state/settings');
    settings.enabled = true;
    settings.excludes.excludedChars = [];
  });

  it('同时注入一键生成按钮(.bbi-tag-action)与选段按钮(.bbi-segment-action)', async () => {
    mocks.context.chat = [{ mes: '一段纯净剧情', is_user: false }];
    const { syncTagActionButtons } = await import('@/floor/actionButton');
    syncTagActionButtons();

    expect(mesEl.querySelector('.bbi-tag-action')).not.toBeNull();
    expect(mesEl.querySelector('.bbi-segment-action')).not.toBeNull();
  });

  it('无 tag 楼点一键生成按钮：不弹选段或确认框，直接整楼生成', async () => {
    mocks.context.chat = [{ mes: '一段纯净剧情', is_user: false }];
    const { syncTagActionButtons } = await import('@/floor/actionButton');
    syncTagActionButtons();

    const quickBtn = mesEl.querySelector('.bbi-tag-action')!;
    await quickBtn.click();

    expect(mocks.openSegmentPicker).not.toHaveBeenCalled();
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
    expect(mocks.requestFloorTags).toHaveBeenCalledWith(0, { replace: false });
  });

  it('已有 tag 楼点一键生成按钮：弹窗确认后整楼重生成，取消则不触发', async () => {
    mocks.context.chat = [{ mes: '正文\n<bbi_image>1girl<size>portrait</size></bbi_image>', is_user: false }];
    const { syncTagActionButtons } = await import('@/floor/actionButton');
    syncTagActionButtons();

    const quickBtn = mesEl.querySelector('.bbi-tag-action')!;
    mocks.confirmDialog.mockResolvedValueOnce(false);
    await quickBtn.click();
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.requestFloorTags).not.toHaveBeenCalled();

    mocks.confirmDialog.mockResolvedValueOnce(true);
    await quickBtn.click();
    expect(mocks.requestFloorTags).toHaveBeenCalledWith(0, { replace: true });
  });

  it('点选段按钮(.bbi-segment-action)打开选段弹窗并按选区/整楼分发', async () => {
    mocks.context.chat = [{ mes: '一段剧情', is_user: false }];
    const { syncTagActionButtons } = await import('@/floor/actionButton');
    syncTagActionButtons();

    const segBtn = mesEl.querySelector('.bbi-segment-action')!;
    const selection = { lines: [0], text: '一段剧情' };
    mocks.openSegmentPicker.mockResolvedValueOnce({ kind: 'focus', selection });
    await segBtn.click();
    expect(mocks.openSegmentPicker).toHaveBeenCalledWith(0);
    expect(mocks.requestFocusedFloorTags).toHaveBeenCalledWith(0, selection);
  });
});
