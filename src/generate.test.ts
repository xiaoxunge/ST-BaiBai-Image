import { beforeEach, describe, expect, it, vi } from 'vitest';

import { simpleDefaults } from '@/backends/comfyTemplates';
import { generateComfyImage } from '@/backends/comfyui';
import { activeTagKind, backendStatus, decideSeed, generateImage, tagBlockReason } from '@/generate';
import { settings } from '@/state/settings';

vi.mock('@/backends/comfyui', async importOriginal => ({
  ...(await importOriginal<typeof import('@/backends/comfyui')>()),
  generateComfyImage: vi.fn(),
}));
vi.mock('@/st/context', () => ({ getContext: vi.fn(() => null) }));

function fakeResult() {
  return { url: 'data:image/png;base64,AAAA', filename: 'x.png', format: 'png', revoke: vi.fn() };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(generateComfyImage).mockResolvedValue(fakeResult());
});

/** 把设置调成「ComfyUI 自定义工作流已配齐」。 */
function comfyReady(): void {
  settings.defaultBackend = 'comfyui';
  settings.comfyui.servers[0].url = 'http://127.0.0.1:8188';
  const preset = settings.comfyui.workflows[0];
  settings.comfyui.activeWorkflowId = preset.id;
  preset.serverId = settings.comfyui.servers[0].id;
  preset.kind = 'illustration';
  preset.mode = 'custom';
  preset.workflow = '{"1":{}}';
  preset.orientationLock = 'auto';
  preset.promptMode = 'tag';
}

describe('backendStatus', () => {
  it('keeps ComfyUI at supportsCharacters=false (the pipeline never reads the field)', () => {
    comfyReady();
    expect(backendStatus()).toMatchObject({ backend: 'comfyui', configured: true, supportsCharacters: false });
  });

  it('flags missing server url or empty workflow JSON', () => {
    comfyReady();
    settings.comfyui.workflows[0].workflow = '  ';
    expect(backendStatus()).toMatchObject({
      configured: false,
      reason: '当前工作流预设未填写工作流 JSON',
    });

    settings.comfyui.servers[0].url = '  ';
    expect(backendStatus()).toMatchObject({
      configured: false,
      reason: '当前出图方案的渠道未填写地址',
    });
  });

  it('validates simple mode template completeness', () => {
    comfyReady();
    const preset = settings.comfyui.workflows[0];
    preset.mode = 'simple';
    preset.simple = simpleDefaults('moss');
    expect(backendStatus()).toMatchObject({ configured: false, reason: expect.stringContaining('模型') });

    preset.simple.model = 'moss.safetensors';
    preset.simple.vae = 'vae.safetensors';
    preset.simple.clip1 = 'qwen3.5.safetensors';
    expect(backendStatus()).toMatchObject({ configured: true, reason: '' });
  });
});

describe('decideSeed', () => {
  it('prefers an explicit positive integer seed', () => {
    expect(decideSeed('comfyui', 12345)).toBe(12345);
    expect(decideSeed('comfyui', 12345.7)).toBe(12345);
  });

  it.each([0, -1, NaN, undefined])('ignores %s and returns a positive integer seed', value => {
    const seed = decideSeed('comfyui', value as number | undefined);
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThan(0);
  });
});

describe('generateImage', () => {
  it('refuses to fire when backend is not configured', async () => {
    comfyReady();
    settings.comfyui.workflows[0].workflow = '';
    await expect(generateImage({ prompt: '1girl', seed: 1 })).rejects.toThrow('未填写工作流 JSON');
    expect(vi.mocked(generateComfyImage)).not.toHaveBeenCalled();
  });

  it('sends the dynamic negative and pure nl to ComfyUI', async () => {
    comfyReady();
    await generateImage({
      prompt: '',
      nl: '雨夜中站在教室窗边的银发少女',
      negative: '多余人物',
      seed: 9,
    });
    expect(vi.mocked(generateComfyImage).mock.calls[0][1]).toMatchObject({
      prompt: '',
      nl: '雨夜中站在教室窗边的银发少女',
      negative_prompt: '多余人物',
      seed: 9,
      size: 'portrait',
    });
  });

  it('auto lock keeps the orientation recorded in the tag, and reports it back', async () => {
    comfyReady();
    const out = await generateImage({ prompt: 'x', seed: 1, size: 'landscape' });
    expect(vi.mocked(generateComfyImage).mock.calls[0][1]).toMatchObject({ size: 'landscape' });
    expect(out.size).toBe('landscape');
  });

  it('takes the ComfyUI lock from the active workflow preset', async () => {
    comfyReady();
    const preset = settings.comfyui.workflows[0];
    preset.orientationLock = 'portrait';
    try {
      const out = await generateImage({ prompt: 'x', seed: 1, size: 'landscape' });
      expect(vi.mocked(generateComfyImage).mock.calls[0][1]).toMatchObject({ size: 'portrait' });
      expect(out.size).toBe('portrait');
    } finally {
      preset.orientationLock = 'auto';
    }
  });

  it('snapshots the ComfyUI simple-mode recipe (loras/sampler/size/nl) into output.meta', async () => {
    comfyReady();
    const preset = settings.comfyui.workflows[0];
    preset.mode = 'simple';
    preset.portraitSize = '832×1216';
    preset.simple = {
      ...simpleDefaults('checkpoint'),
      model: 'pony.safetensors',
      sampler: 'euler_ancestral',
      steps: 30,
      cfg: 7,
      loras: [{ name: 'detail', strength: 0.7 }],
    };

    const out = await generateImage({ prompt: '1girl', negative: 'bad', seed: 1 });
    expect(out.meta).toMatchObject({
      backend: 'comfyui',
      model: preset.name,
      width: 832,
      height: 1216,
      artist: null,
      vibes: [],
      params: {
        mode: 'simple',
        baseModel: 'pony.safetensors',
        loras: 'detail×0.7',
        sampler: 'euler_ancestral',
        steps: 30,
        cfg: 7,
      },
    });
    expect(out.meta.negative).toBe('bad');
    expect(out.meta.positive).toBe('1girl');

    // Pure-NL input in simple mode falls back to nl for composePositive
    const nlOut = await generateImage({ prompt: '', nl: 'A girl by the window', seed: 2 });
    expect(nlOut.meta.positive).toBe('A girl by the window');
  });
});

describe('comic routing', () => {
  const layout = {
    summary: 'full color manga page',
    items: [{ label: 'character' as const, name: '小雪', caption: 'a girl waving', bbox: [0, 0, 500, 1000] as [number, number, number, number] }],
  };

  function comicReady(): void {
    comfyReady();
    const preset = settings.comfyui.workflows[0];
    preset.kind = 'comic';
    preset.mode = 'simple';
    preset.portraitSize = '832×1216';
    preset.simple = { ...simpleDefaults('moss'), model: 'moss.safetensors', vae: 'vae.safetensors', clip1: 'clip.safetensors', positive: 'masterpiece' };
  }

  it('reports the active tag kind from the active workflow preset', () => {
    comfyReady();
    expect(activeTagKind()).toBe('illustration');
    comicReady();
    expect(activeTagKind()).toBe('comic');
    expect(backendStatus()).toMatchObject({ configured: true });
  });

  it('turns the layout into a MOSS JSON prompt, folding the fixed positive into the summary', async () => {
    comicReady();
    const out = await generateImage({ prompt: '', seed: 1, size: 'portrait', comic: layout });
    const [conn, values] = vi.mocked(generateComfyImage).mock.calls[0];
    expect(conn.mode === 'simple' && conn.simple.positive).toBe('');
    const parsed = JSON.parse(values.prompt);
    expect(parsed.summary.caption).toBe('masterpiece, full color manga page');
    expect(parsed.items[0]).toMatchObject({ label: 'character', caption: 'a girl waving' });
    expect(values.nl).toBe('');
    expect(out.meta.positive).toBe(values.prompt);
  });

  it('refuses to cross kinds between the tag and the active plan', async () => {
    comfyReady();
    await expect(generateImage({ prompt: '', seed: 1, comic: layout })).rejects.toThrow('当前出图方案不是漫画方案');

    comicReady();
    await expect(generateImage({ prompt: '1girl', seed: 1 })).rejects.toThrow('不能画插画 tag');
    expect(generateComfyImage).not.toHaveBeenCalled();
  });

  it('blocks tags whose kind differs from the plan, and broken comic layouts under any plan', () => {
    expect(tagBlockReason({}, 'illustration')).toBe('');
    expect(tagBlockReason({ kind: 'comic', layout }, 'comic')).toBe('');
    expect(tagBlockReason({}, 'comic')).toContain('当前出图方案是漫画方案');
    expect(tagBlockReason({ kind: 'comic', layout }, 'illustration')).toContain('不是漫画方案');
    expect(tagBlockReason({ kind: 'comic', layout: null }, 'comic')).toContain('格式损坏');
  });
});
