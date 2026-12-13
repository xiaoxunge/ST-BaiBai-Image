import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 思维链迁移兼容:早期单份 thinking 字段迁进 comfyThinking;
 * 已按新字段存过的值不被旧 thinking 覆盖。
 */
const mocks = vi.hoisted(() => ({
  context: null as Record<string, any> | null,
}));

vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
}));

async function hydrateWithAutoTag(autoTag: Record<string, unknown> | undefined) {
  mocks.context = {
    extensionSettings: { baibai_image: autoTag === undefined ? {} : { autoTag } },
    saveSettingsDebounced: vi.fn(),
  };
  const { hydrateSettings, settings } = await import('@/state/settings');
  await hydrateSettings();
  return settings.autoTag;
}

describe('思维链设置迁移', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('旧的单份 thinking 迁进 comfyThinking', async () => {
    const autoTag = await hydrateWithAutoTag({
      prompts: { thinking: '我改过的清单' },
    });
    expect(autoTag.prompts.comfyThinking).toBe('我改过的清单');
  });

  it('新装默认为空(回落内置默认)', async () => {
    const autoTag = await hydrateWithAutoTag(undefined);
    expect(autoTag.prompts.comfyThinking).toBe('');
  });

  it('已按新字段存过的值不被旧 thinking 覆盖', async () => {
    const autoTag = await hydrateWithAutoTag({
      prompts: {
        thinking: '旧的',
        comfyThinking: '新的 comfy',
      },
    });
    expect(autoTag.prompts.comfyThinking).toBe('新的 comfy');
  });

  it('迁移不动同批次的其余提示词字段', async () => {
    const autoTag = await hydrateWithAutoTag({
      prompts: { jailbreak: '破限', comfySpec: '我的规范', thinking: '我的清单' },
    });
    expect(autoTag.prompts.jailbreak).toBe('破限');
    expect(autoTag.prompts.comfySpec).toBe('我的规范');
    expect(autoTag.prompts.comfyThinking).toBe('我的清单');
  });
});
