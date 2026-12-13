import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: null as Record<string, any> | null,
}));

vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
}));

async function hydrateWith(stored: Record<string, unknown>) {
  mocks.context = {
    extensionSettings: { baibai_image: stored },
    saveSettingsDebounced: vi.fn(),
  };
  const mod = await import('@/state/settings');
  await mod.hydrateSettings();
  return mod;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
  vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
});

describe('画幅锁 / 提示词模式 / 显示大小 · 读取兜底与迁移', () => {
  it('老配置缺这些字段 → 不锁方向、tag 模式、显示大小「中」', async () => {
    const { settings } = await hydrateWith({
      comfyui: { workflows: [{ id: 'wf_a', name: 'A', workflow: '' }], activeWorkflowId: 'wf_a' },
      ui: { theme: 'st' },
    });
    expect(settings.comfyui.workflows[0].orientationLock).toBe('auto');
    expect(settings.comfyui.workflows[0].promptMode).toBe('tag');
    expect(settings.comfyui.workflows[0].naturalLanguage).toBe(false);
    expect(settings.ui.imageDisplaySize).toBe('medium');
  });

  it('合法值原样保留,各套工作流的锁与模式各管各的', async () => {
    const { settings } = await hydrateWith({
      comfyui: {
        workflows: [
          { id: 'wf_a', name: 'A', workflow: '', orientationLock: 'portrait', promptMode: 'nl' },
          { id: 'wf_b', name: 'B', workflow: '', orientationLock: 'landscape', promptMode: 'hybrid' },
          { id: 'wf_c', name: 'C', workflow: '' },
        ],
        activeWorkflowId: 'wf_a',
      },
      ui: { imageDisplaySize: 'full' },
    });
    expect(settings.comfyui.workflows.map(w => w.orientationLock)).toEqual([
      'portrait',
      'landscape',
      'auto',
    ]);
    expect(settings.comfyui.workflows.map(w => w.promptMode)).toEqual(['nl', 'hybrid', 'tag']);
    expect(settings.comfyui.workflows[0].naturalLanguage).toBe(true);
    expect(settings.comfyui.workflows[1].naturalLanguage).toBe(true);
    expect(settings.comfyui.workflows[2].naturalLanguage).toBe(false);
    expect(settings.ui.imageDisplaySize).toBe('full');
  });

  it('旧 naturalLanguage: true 迁移成 promptMode: hybrid，dirty 值回落默认', async () => {
    const { settings } = await hydrateWith({
      comfyui: {
        workflows: [
          { id: 'wf_a', name: 'A', workflow: '', naturalLanguage: true, orientationLock: 1 },
          { id: 'wf_b', name: 'B', workflow: '', promptMode: 'invalid', naturalLanguage: false },
        ],
        activeWorkflowId: 'wf_a',
      },
      ui: { imageDisplaySize: 'huge' },
    });
    expect(settings.comfyui.workflows[0].promptMode).toBe('hybrid');
    expect(settings.comfyui.workflows[0].orientationLock).toBe('auto');
    expect(settings.comfyui.workflows[1].promptMode).toBe('tag');
    expect(settings.ui.imageDisplaySize).toBe('medium');
  });

  it('更老的单套 ComfyUI 配置折成预设时,同样不锁方向并保留 naturalLanguage → hybrid', async () => {
    const { settings } = await hydrateWith({ comfyui: { workflow: '{}', naturalLanguage: true } });
    expect(settings.comfyui.workflows).toHaveLength(1);
    expect(settings.comfyui.workflows[0].orientationLock).toBe('auto');
    expect(settings.comfyui.workflows[0].promptMode).toBe('hybrid');
  });

  it('新建的工作流预设默认不锁且为 tag 模式', async () => {
    const { newComfyWorkflow } = await import('@/state/settings');
    const wf = newComfyWorkflow();
    expect(wf.orientationLock).toBe('auto');
    expect(wf.promptMode).toBe('tag');
  });

  it('builtinComfyPromptSet 按插画 promptMode 返回对应内置提示词', async () => {
    const { builtinComfyPromptSet, BUILTIN_COMFY_NL_ID, BUILTIN_COMFY_ILLUST_ID, BUILTIN_COMFY_COMIC_ID } =
      await import('@/state/settings');
    expect(builtinComfyPromptSet('illustration', 'tag').id).toBe(BUILTIN_COMFY_ILLUST_ID);
    expect(builtinComfyPromptSet('illustration', 'hybrid').id).toBe(BUILTIN_COMFY_ILLUST_ID);
    expect(builtinComfyPromptSet('illustration', 'nl').id).toBe(BUILTIN_COMFY_NL_ID);
    expect(builtinComfyPromptSet('comic', 'nl').id).toBe(BUILTIN_COMFY_COMIC_ID);
  });
});

describe('activeOrientationLock:取当前 ComfyUI 工作流', () => {
  it('切换工作流即切走画幅锁', async () => {
    const { settings, activeOrientationLock } = await hydrateWith({
      comfyui: {
        workflows: [
          { id: 'wf_a', name: 'A', workflow: '', orientationLock: 'landscape' },
          { id: 'wf_b', name: 'B', workflow: '' },
        ],
        activeWorkflowId: 'wf_a',
      },
    });
    expect(activeOrientationLock()).toBe('landscape');

    settings.comfyui.activeWorkflowId = 'wf_b';
    expect(activeOrientationLock()).toBe('auto');
  });
});

describe('imageDisplayMaxHeight', () => {
  it('小/中/大按高度封顶 400/600/800,铺满不封顶', async () => {
    const { imageDisplayMaxHeight } = await import('@/state/settings');
    expect(imageDisplayMaxHeight('small')).toBe(400);
    expect(imageDisplayMaxHeight('medium')).toBe(600);
    expect(imageDisplayMaxHeight('large')).toBe(800);
    expect(imageDisplayMaxHeight('full')).toBeNull();
  });
});
