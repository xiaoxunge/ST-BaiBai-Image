import { describe, expect, it } from 'vitest';

import {
  autoTagProfile,
  buildAutoTagMessages,
  buildPresetWorldInfoScanPrompts,
  expandNlSections,
} from '@/autoTag/prompt';
import {
  activeComfyPreset,
  BUILTIN_COMFY_ILLUST_ID,
  BUILTIN_COMFY_NL_ID,
  DEFAULT_COMFY_NL_ONLY_SPEC,
  DEFAULT_COMFY_NL_ONLY_THINKING,
  DEFAULT_COMFY_NL_SPEC,
  DEFAULT_COMFY_SPEC,
  DEFAULT_COMFY_THINKING,
  newComfyPromptSet,
  settings,
  type AutoTagPrompts,
  type AutoTagSettings,
} from '@/state/settings';
import type { STContext } from '@/st/context';

/**
 * 提示词集:全部留空(= 回落内置默认),只把本用例关心的那几项覆盖掉。
 */
function prompts(overrides: Partial<AutoTagPrompts> = {}): AutoTagPrompts {
  return {
    jailbreak: '',
    comfySpec: '',
    comfyThinking: '',
    ...overrides,
  };
}

/**
 * ComfyUI 的规范与思维链不在 autoTag.prompts 里了(那两个键只剩迁移来源):
 * 装一套用户提示词并让当前方案引用它。返回复位函数(settings 是模块级单例)。
 */
function useComfyPromptSet(texts: { spec?: string; thinking?: string }): () => void {
  const preset = activeComfyPreset();
  const saved = { promptSetId: preset.promptSetId, kind: preset.kind, sets: settings.comfyui.promptSets };
  const set = { ...newComfyPromptSet('illustration', '测试'), spec: texts.spec ?? '', thinking: texts.thinking ?? '' };
  settings.comfyui.promptSets = [...saved.sets, set];
  preset.kind = 'illustration';
  preset.promptSetId = set.id;
  return () => {
    settings.comfyui.promptSets = saved.sets;
    preset.promptSetId = saved.promptSetId;
    preset.kind = saved.kind;
  };
}

/**
 * 去掉恒置顶的破限词(messages[0])后的全部系统消息 = 后端书写规范 + 任务协议 + 思维链。
 * 破限词是内置 NVWA 核心,自带「成年人」等字样;要锁「某后端专属条款别漏进另一后端」
 * 的断言必须绕开它,否则不管规范写成什么都红。
 */
function backendSpecAndThinking(messages: { content: string }[]): string {
  return messages
    .slice(1)
    .map(m => m.content)
    .join('\n');
}

function context(): STContext {
  return {
    chat: [
      { name: 'User', is_user: true, is_system: false, mes: '上一层' },
      { name: 'Char', is_user: false, is_system: false, mes: '目标第一行\n\n目标第三行' },
    ],
    chatMetadata: {},
    name1: 'User',
    name2: 'Char',
    getCurrentChatId: () => 'chat-a',
    getRequestHeaders: () => ({}),
    saveMetadataDebounced: () => undefined,
    saveChat: async () => undefined,
    eventSource: { on: () => undefined },
    eventTypes: {
      USER_MESSAGE_RENDERED: 'user',
      CHARACTER_MESSAGE_RENDERED: 'character',
      MESSAGE_SENT: 'sent',
      GENERATION_STARTED: 'started',
      GENERATION_ENDED: 'ended',
      CHAT_CHANGED: 'changed',
      MESSAGE_EDITED: 'edited',
      MESSAGE_UPDATED: 'updated',
      MESSAGE_SWIPED: 'swiped',
      MESSAGE_DELETED: 'deleted',
    },
  };
}

describe('auto tag prompt', () => {
  it('marks only clean target paragraphs without pulling user messages before the earliest selected AI floor', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 3,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts({ jailbreak: '附加规则' }),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    expect(messages[0].content).toContain('附加规则');
    expect(messages.some(m => m.role === 'system' && m.content.includes('你是严谨的剧情画面规划与生图提示词编写员'))).toBe(true);
    expect(messages.some(m => m.content.includes('除一个 <thinking> 块和一个 JSON 对象外'))).toBe(true);
    expect(messages.some(m => m.content.includes('最终结果必须包含且只能包含一个可解析的 JSON 对象'))).toBe(true);
    expect(messages.some(m => m.content.includes('images 数量必须在 0～3 之间'))).toBe(true);
    expect(messages.some(m => m.content.includes('没有值得绘制的可见瞬间时可以返回空数组'))).toBe(true);
    expect(messages.some(m => m.content.includes('不得包含质量词'))).toBe(true);
    expect(messages.some(m => m.content.includes('先完成角色建档与变化检查'))).toBe(true);
    expect(messages.some(m => m.content.includes('同一事件的相邻动作'))).toBe(true);
    expect(messages.some(m => m.content.includes('两人同框不等于必须横屏'))).toBe(true);
    expect(messages.some(m => m.content.includes('"field":"new"'))).toBe(true);
    expect(messages.some(m => m.content.includes('"hair":"long black hair","eyes":"blue eyes"'))).toBe(true);
    expect(messages.some(m => m.content.includes('首次出场就必须建档'))).toBe(true);
    expect(messages.some(m => m.content.includes('角色卡、世界书、柏宝书或持续剧情'))).toBe(true);
    expect(messages.some(m => m.content.includes('hair 与 eyes 必填'))).toBe(true);
    expect(messages.some(m => m.content.includes('"position":"P2"'))).toBe(true);
    expect(messages.some(m => m.content.includes('后续不得重新随机'))).toBe(true);
    // 建档不受入选与否影响,也不受位置门控 —— 这两条是修复的核心,措辞必须在协议里
    expect(messages.some(m => m.content.includes('不论他是否入选本次图片'))).toBe(true);
    expect(messages.some(m => m.content.includes('建档在本楼全程有效'))).toBe(true);
    // 已撤销的 characters 审计:不得回流到协议里
    expect(messages.some(m => m.content.includes('characters'))).toBe(false);
    expect(messages.some(m => m.content.includes('"tag":"@小雪'))).toBe(false);
    const user = messages[messages.length - 1];
    expect(user.role).toBe('user');
    expect(user.content).toContain('【角色固定外貌库】[system-maintained; currently empty]');
    expect(user.content).toContain('当前为空，没有任何角色已建档');
    expect(user.content).not.toContain('上一层');
    expect(user.content).toContain('目标第一行 ⟦P1⟧\n\n目标第三行 ⟦P2⟧');
    expect(user.content).not.toContain('[L0001]');
    expect(messages.some(message => message.content.includes('"position"'))).toBe(true);
  });

  it('turns a positive minimum into a strict image-count range', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 2,
      maxImages: 4,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    expect(messages.some(m => m.content.includes('images 数量必须在 2～4 之间'))).toBe(true);
    expect(messages.some(m => m.content.includes('下限 2 是用户明确要求'))).toBe(true);
    expect(messages.some(m => m.content.includes('不得返回少于 2 张或空数组'))).toBe(true);
  });

  it('uses the prepared target snapshot without recomputing position IDs', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(
      context(),
      1,
      options,
      null,
      {
        promptText: '请求开始时的正文快照 ⟦P9⟧',
        segments: [{ id: 'P9', sourceLine: 7, text: '请求开始时的正文快照' }],
      },
    );
    const user = messages[messages.length - 1];

    expect(user.content).toContain('请求开始时的正文快照 ⟦P9⟧');
    expect(user.content).not.toContain('目标第一行 ⟦P1⟧');
  });

  it('counts context by AI floors, keeps interleaved user floors, and preserves prior image tags', async () => {
    const ctx = context();
    ctx.chat = [
      { name: 'User', is_user: true, is_system: false, mes: '更早用户楼' },
      {
        name: 'Char',
        is_user: false,
        is_system: false,
        mes: `<think>隐藏思维</think>
<bbs_start>上午</bbs_start>
上一个 AI 楼
<snow>状态栏</snow>
<bbi_image>1girl, long silver hair, red eyes<size>portrait</size></bbi_image>
<bbs_end>中午</bbs_end>
尾部状态`,
      },
      { name: 'User', is_user: true, is_system: false, mes: '中间用户楼' },
      { name: 'Char', is_user: false, is_system: false, mes: '当前目标楼' },
    ];
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };

    const oldTags = [...settings.excludes.customStripTags];
    const messages = await (async () => {
      settings.excludes.customStripTags = ['snow'];
      try {
        return await buildAutoTagMessages(ctx, 3, options, null);
      } finally {
        settings.excludes.customStripTags = oldTags;
      }
    })();
    const user = messages[messages.length - 1];
    expect(user.content).not.toContain('更早用户楼');
    expect(user.content).toContain('上一个 AI 楼');
    expect(user.content).toContain('<bbi_image>1girl, long silver hair, red eyes<size>portrait</size></bbi_image>');
    expect(user.content).toContain('中间用户楼');
    expect(user.content).not.toContain('隐藏思维');
    expect(user.content).not.toContain('状态栏');
    expect(user.content).not.toContain('尾部状态');
    expect(user.content).not.toContain('上下文楼层');
    expect(user.content).toContain('当前目标楼 ⟦P1⟧');
    expect(user.content).not.toContain('上一个 AI 楼 ⟦P');
  });

  it('attaches the built-in thinking checklist by default', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    const thinkingMsg = messages.find(m => m.content.includes('输出前思考清单'));
    expect(thinkingMsg?.role).toBe('system');

    // 两层结构:A~E 是整楼一次的全局判断,第二层是逐图槽位块。
    // 结构骨架比逐字文案更值得钉——散装 bullet 正是模型把每图压成一句话的原因。
    expect(thinkingMsg?.content).toContain('第一层｜全局判断（整楼各做一次）');
    expect(thinkingMsg?.content).toContain('第二层｜逐张图槽位块');
    expect(thinkingMsg?.content).toContain('不得合并、不得跨图共用一份');
    expect(thinkingMsg?.content).toContain('第三层｜落笔前自查');
    for (const slot of ['人物：', '核心动作：', '景别：', '场景：', '环境光：', 'size：']) {
      expect(thinkingMsg?.content).toContain(slot);
    }
    expect(thinkingMsg?.content).toContain('<角色名>｜表情｜视线｜本镜头可见服装｜临时状态｜个人动作');
    expect(thinkingMsg?.content).toContain('确实不适用的槽位写 "-"');
    expect(thinkingMsg?.content).toContain('核心动作、景别、表情、视线、场景、环境光、size 七项永远不得为 "-"');
    // 表情/视线此前全库没有槽位,是「木脸」的根因;两个后端规范也要各带一份。
    expect(thinkingMsg?.content).toContain('两项都不得留空，面无表情也要主动填 expressionless');
    expect(thinkingMsg?.content).toContain('表情与视线填后端规范给出的标准 danbooru 词');
    expect(thinkingMsg?.content).toContain('没有漏掉表情、视线或环境光');
    // 不再发送 assistant 预填充,消息以 user 任务消息收尾。
    expect(thinkingMsg?.content).toContain('不得开启第二个 <thinking> 块');

    // 以下是重写前就必须守住的既有约束,逐条确认没有在重构中丢失。
    expect(thinkingMsg?.content).toContain('不得把临时状态恢复成角色默认值');
    expect(thinkingMsg?.content).toContain('即使 images 为空也不能跳过这一步');
    expect(thinkingMsg?.content).toContain('视觉明确度、剧情重要度、动作完整度');
    expect(thinkingMsg?.content).toContain('下限大于 0 时从较次但仍可见的候选中补足');
    expect(thinkingMsg?.content).toContain('一次快门完整拍下');
    // size 判定口径瘦身后只留在后端规范一份(thinking 与协议都不再复述),
    // 但整套消息里必须仍有且有这一份,否则模型无从判断横竖。
    expect(messages.some(m => m.content.includes('双人近距离构图可写 portrait'))).toBe(true);
    expect(thinkingMsg?.content).not.toContain('双人近距离可 portrait');
    expect(thinkingMsg?.content).toContain('只跳过没有视觉变化的对话');
    expect(thinkingMsg?.content).toContain('首次出场就建档');
    expect(thinkingMsg?.content).toContain('不论他是否入选本次图片');
    expect(thinkingMsg?.content).toContain('建档在本楼全程有效');
    // 建档的 hair 必须带长度/发型:只写颜色的旧措辞会让模型以 black hair 过关。
    expect(thinkingMsg?.content).toContain('hair 必须同时带发色和长度/发型');
    expect(thinkingMsg?.content).not.toContain('hair 与 eyes 都不得留空');
    // 白皙肤色词禁令(ComfyUI 默认肤色已够白,叠 pale skin 会白得失真):
    // 规范给禁令,思维链第三层给落笔前的检查位;tan/dark skin 是豁免项。
    expect(messages.some(m => m.content.includes('白皙词一律禁止'))).toBe(true);
    expect(thinkingMsg?.content).toContain('白皙肤色词混进任何一张图');
    expect(thinkingMsg?.content).toContain('tan、dark skin 不在此列');
    // 建档字段的详细写法瘦身后只留在任务协议一份,thinking 不再复述。
    expect(messages.some(m => m.content.includes('建档写法：{"name":"角色名","field":"new"'))).toBe(true);
    // 新旧档案的 position 语义、时代判断的发挥边界:瘦身后各自只留一份权威副本
    // (分别在任务协议与后端规范),thinking 不再复述,但整套消息里必须仍在。
    expect(messages.some(m => m.content.includes('该位置之前的图片使用旧档案'))).toBe(true);
    expect(messages.some(m => m.content.includes('证据较少时可以合理补全时代风格'))).toBe(true);
    expect(thinkingMsg?.content).toContain('不得退回中性服装或默认现代都市');
    expect(thinkingMsg?.content).toContain('把未知的场景事实具体化');
    // 泥地/地形禁令原本 3 份(规范 + 槽位 + 自查),瘦身后规范留完整版、
    // thinking 只留一句「没依据就别写」。outdoors/forest 的具体口径归规范。
    expect(messages.some(m => m.content.includes('只确定“森林”时写 forest 即可'))).toBe(true);
    expect(messages.some(m => m.content.includes('不得为了丰富画面自行添加泥地、土路'))).toBe(true);
    expect(thinkingMsg?.content).toContain('没依据就别写');
    expect(thinkingMsg?.content).toContain('没依据就删除');
    expect(thinkingMsg?.content).toContain('只有名字实际列在【角色固定外貌库】区块中的才算已建档');
    expect(thinkingMsg?.content).toContain('按正文 P 位置维护每个角色的临时服装');
    expect(thinkingMsg?.content).toContain('视觉指纹');
    expect(thinkingMsg?.content).toContain('版型/剪裁 + 主色 + 关键部件');
    expect(thinkingMsg?.content).toContain('裤袜含颜色与透明度');
    expect(thinkingMsg?.content).toContain('模型会自行重新设计的孤立词');
    // 槽位侧同样要挡住笼统词,否则 C 段定了 navy school blazer、槽位里仍退回 school uniform。
    expect(thinkingMsg?.content).toContain('槽位里不许退回 school uniform、dress、pantyhose 这种笼统孤立词');
    expect(thinkingMsg?.content).toContain('多人画面每人的服装各写各的');
    // 自查项要点名服装,上一版只提「表情视线」,模型自查时就只核对了表情视线。
    expect(thinkingMsg?.content).toContain('没有谁的衣服只写在槽位里却没进 tag');
    // 配角只写「弯腰换鞋」不写表情词 → tag 里他没有表情。角色行必须逐人写全英文词。
    expect(thinkingMsg?.content).toContain('配角也要写全');
    expect(thinkingMsg?.content).toContain('这一行没有表情词');
    expect(thinkingMsg?.content).toContain('每个在场角色都各有一个绑定到自己的表情词和视线词');
    // 超限重选必须发生在 E 段,不能等到第三层「让位」——那几块槽位是白写的。
    expect(thinkingMsg?.content).toContain('写出 P 列表之前先数一遍');
    expect(thinkingMsg?.content).toContain('这一层只核对、不改决定');
    expect(messages.some(m => m.content.includes('navy school blazer, white collared shirt, red ribbon'))).toBe(true);
    expect(thinkingMsg?.content).toContain('镜头外不可见的部件可以省略，但省略不等于脱掉');
    expect(thinkingMsg?.content).toContain('没有散落的无主特征');
    expect(messages.some(m => m.content.includes('每个在场正式角色必须二选一'))).toBe(true);
    expect(messages.some(m => m.content.includes('禁止把两人的外貌特征散放成无法归属的一串公共 tag'))).toBe(true);
    expect(thinkingMsg?.content).toContain('定一套具体、自洽的时代/文明/视觉体系并全楼沿用');
    expect(messages.some(m => m.content.includes('必须先判断，并主动具体化'))).toBe(true);
    expect(messages.some(m => m.content.includes('具体不等于编造'))).toBe(true);
    expect(messages.some(m => m.content.includes('不得为了丰富画面自行添加泥地、土路'))).toBe(true);
    expect(messages.some(m => m.content.includes('允许为了完成画面作合理猜测'))).toBe(false);
    const last = messages[messages.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toContain('目标正文');
  });

  it('uses custom thinking when provided', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const restore = useComfyPromptSet({ thinking: '自定义清单' });
    let messages: Awaited<ReturnType<typeof buildAutoTagMessages>>;
    try {
      messages = await buildAutoTagMessages(context(), 1, options, null);
    } finally {
      restore();
    }

    expect(messages.some(m => m.content.includes('自定义清单'))).toBe(true);
    expect(messages.some(m => m.content.includes('输出前思考清单'))).toBe(false);
    // 预填充功能已移除:消息里不应再出现 assistant 角色。
    expect(messages.some(m => m.role === 'assistant')).toBe(false);
  });

  it('picks the thinking checklist per ComfyUI promptSet/promptMode', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const preset = activeComfyPreset();
    const savedMode = preset.promptMode;
    const restoreSet = useComfyPromptSet({ thinking: 'COMFY-CHECKLIST' });
    try {
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const text = messages.map(m => m.content).join('\n');
      expect(text).toContain('COMFY-CHECKLIST');

      // 切到内置纯自然语言提示词且留空自定义时，自动使用纯自然语言思维链
      preset.promptSetId = BUILTIN_COMFY_NL_ID;
      preset.promptMode = 'nl';
      const nlMessages = await buildAutoTagMessages(context(), 1, options, null);
      const nlText = nlMessages.map(m => m.content).join('\n');
      expect(nlText).toContain('【输出前思考清单（纯自然语言）】');
      expect(nlText).not.toContain('COMFY-CHECKLIST');
    } finally {
      preset.promptMode = savedMode;
      restoreSet();
    }
  });

  // 身份 tag 与 negative 条件自查落点
  it('keeps fandom identity and negative checkpoints inside ComfyUI thinking', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const preset = activeComfyPreset();
    const savedMode = preset.promptMode;
    const savedSetId = preset.promptSetId;
    preset.kind = 'illustration';
    preset.promptMode = 'tag';
    preset.promptSetId = BUILTIN_COMFY_ILLUST_ID;
    try {
      const text = (await buildAutoTagMessages(context(), 1, options, null))
        .map(m => m.content)
        .join('\n');
      expect(text).toContain('判定为同人时同一行定出最终身份 tag 词');
      expect(text).toContain(
        '每个同人角色的 tag 串里都有 B 段定下的 character name \\(copyright name\\) 身份 tag',
      );
      expect(text).toContain('若本图协议含 negative 键');
      expect(text).not.toContain('若本图是显式 NSFW 场景');
      expect(text).toContain('实际提示词形态为 character name \\(copyright name\\)');
      expect(text).toContain('"character name \\\\(copyright name\\\\)"');
      expect(text).not.toContain('形态为 character name (copyright name)');
      expect(text).toContain('白皙词一律禁止');
      expect(text).toContain('白皙肤色词混进任何一张图');
    } finally {
      preset.promptMode = savedMode;
      preset.promptSetId = savedSetId;
    }
  });


  it('has the library dictate copied field values instead of @ placeholders', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const library = '【角色固定外貌库(系统维护)】\n小雪: 1girl, long silver hair';
    const messages = await buildAutoTagMessages(context(), 1, options, null, undefined, library);

    // 示例改用实际外貌串;@占位符已撤回(见 charAnchors.ts 文件头)
    expect(messages.some(m => m.content.includes('"tag":"1girl, long silver hair, red eyes, white dress"'))).toBe(true);
    expect(messages.some(m => m.content.includes('@小雪'))).toBe(false);
    expect(messages.some(m => m.content.includes('系统会替换成库中最新 tag'))).toBe(false);
    // 照抄库中字段 + 一张图只写一遍,是本次回退的两条核心措辞
    expect(messages.some(m => m.content.includes('照抄库中/刚建档的字段值'))).toBe(true);
    expect(messages.some(m => m.content.includes('只写一遍'))).toBe(true);
    expect(messages[messages.length - 1].content).toContain(library);
    expect(messages[messages.length - 1].content).not.toContain('currently empty');
  });

  it('forbids poses and scenes from entering the appearance profile', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    // 档案会在之后每张图被照抄,姿势/场景混进字段会让角色永远保持那个姿势
    expect(messages.some(m => m.content.includes('躺在地毯'))).toBe(true);
    expect(messages.some(m => m.content.includes('长期不变的身体特征'))).toBe(true);
  });

  it('keeps first-appearance profiling enabled when BaiBai Book memory exists', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(
      context(),
      1,
      options,
      {
        timing: 'before_latest',
        text: '【角色参考】已有其他角色',
        roles: [],
      },
    );

    expect(messages.some(message => message.content.includes('首次出场就必须'))).toBe(true);
    expect(messages.some(message => message.content.includes('柏宝书本次未提供'))).toBe(false);
  });

  // 表情/视线在 ComfyUI 标签规范里的位置与限定词表
  it('reserves an expression/gaze slot in the ComfyUI tag ordering', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const preset = activeComfyPreset();
    const savedMode = preset.promptMode;
    const savedSetId = preset.promptSetId;
    preset.promptMode = 'tag';
    preset.promptSetId = BUILTIN_COMFY_ILLUST_ID;
    try {
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const spec = messages.find(m => m.content.includes('从重要到次要排列'));
      expect(spec?.content).toContain('动作姿态 → 表情视线 → 场景');
      expect(spec?.content).toContain('表情与视线每张图都要写，不得省略');
      expect(spec?.content).toContain('判断为面无表情时也要显式写 expressionless');
      expect(spec?.content).toContain('必须使用模型认识的标准 danbooru 词，不得自创描述性词组');
      expect(spec?.content).toContain('gentle smile 写 smile，shy expression 写 blush');
      expect(spec?.content).toContain('puffy cheeks');
    } finally {
      preset.promptMode = savedMode;
      preset.promptSetId = savedSetId;
    }
  });

  // 同一轮实跑里 P11 两人各自的 looking at another 被合并成一个裸 tag,
  // petite / black pantyhose 也脱离了 on green hair girl 绑定。
  it('binds per-character expression, gaze and body type in multi-character ComfyUI tags', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    try {
      settings.defaultBackend = 'comfyui';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const spec = messages.find(m => m.content.includes('多人画面（两人及以上）额外规则'));
      expect(spec?.content).toContain('表情与视线同样是**每人各一份、必须绑定**的特征');
      expect(spec?.content).toContain('另一人变成默认木脸');
      expect(spec?.content).toContain('两人表情或视线恰好相同时也各写一份带称谓的');
      expect(spec?.content).toContain('体型词（petite、tall、muscular 等）不是锚点，必须绑定到具体角色');
      // 规则没有示例撑腰就是空话:实跑里模型照着示例串抄结构,petite/loli 仍然裸写。
      expect(spec?.content).toContain('petite on silver hair girl');
      // 发色瞳色是绑定锚点,裸列才对——不能被上一条误伤成 black hair on black hair girl。
      expect(spec?.content).toContain('发色、瞳色本身是用来指认角色的锚点，照常裸列即可');
      // 瘦身时删掉「不许退回笼统词」当轮就复发:tag 里裸写 school uniform +
      // black opaque pantyhose,男孩的 white shirt/dark pants 干脆没进 tag。
      expect(spec?.content).toContain('同类不同款的服装尤其要绑定，不能靠一个统称糊过去');
      expect(spec?.content).toContain('dark pleated skirt on green hair girl');
      expect(spec?.content).toContain('white shirt on black hair boy');
      expect(spec?.content).toContain('会让模型把裙子套到男生身上');
      // 示例串要真的示范绑定写法,否则模型照着旧示例抄裸 tag。
      expect(spec?.content).toContain('black hair girl smile, black hair girl looking at viewer');
      expect(spec?.content).toContain('silver hair girl blush, silver hair girl looking away');
    } finally {
      settings.defaultBackend = oldBackend;
    }
  });

  // 槽位本身也要挡住中文描述,否则先漏进槽位再漏进 tag。
  it('makes the per-image slot block demand canonical danbooru expression words', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);
    const thinkingMsg = messages.find(m => m.content.includes('输出前思考清单'));
    expect(thinkingMsg?.content).toContain('不写中文感受也不自创词组（想写「温柔地笑」就填 smile）');
    expect(thinkingMsg?.content).toContain('多人画面每人各填一份');
    expect(thinkingMsg?.content).toContain('另一人变成默认木脸');
    // 连着两轮实跑都没照抄 ■ 格式,但七个槽位一项没漏——防漏的目的已达成,
    // 形状不是目的。故意不钉「■ 单独成行」这类形态断言,只钉槽位齐全。
    expect(thinkingMsg?.content).toContain('七个槽位一个都不能少');
    // 摇摆的可执行判据:抽象的「别反复权衡」模型每次都觉得自己没在权衡。
    expect(thinkingMsg?.content).toContain('同一个字段在整个 <thinking> 里只准出现一次取值');
    // 不写推演过程的约束保留,但不设字数硬上限——上限会逼着模型为多图多人场景压缩建档判断。
    expect(thinkingMsg?.content).not.toContain('800 字');
    expect(thinkingMsg?.content).toContain('带问号的自问');
    expect(thinkingMsg?.content).toContain('并列候选');
    // 第三层曾自称「落成 tag」,与「不要预写 tag 串」直接打架,实跑里 tag 被写了四遍。
    expect(thinkingMsg?.content).toContain('第三层｜落笔前自查');
    // 上一版只禁「完整 tag/nl 串」,模型钻空子改成在 thinking 里预写整个 JSON 对象
    // (末尾一句 "JSON:" 加一份完整答案),白烧约 800 token。措辞要覆盖 JSON 本身。
    expect(thinkingMsg?.content).toContain('不写完整 tag 串、不写完整 nl 句、更不要写出 JSON 对象');
    expect(thinkingMsg?.content).toContain('答案只在 </thinking> 之后出现一次');
    expect(thinkingMsg?.content).not.toContain('第三层｜落成 tag 并自查');
    expect(thinkingMsg?.content).not.toContain('逐条转成 tag/nl');
  });

  it('requests per-image negative tags only when the ComfyUI workflow uses %negative_prompt%', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    // 工作流改由「当前预设」承载(见 settings.ts 工作流库);默认值恒有一条,直接改它
    const preset = activeComfyPreset();
    const oldWorkflow = preset.workflow;
    try {
      settings.defaultBackend = 'comfyui';
      preset.workflow = JSON.stringify({
        '6': {
          class_type: 'CLIPTextEncode',
          inputs: { text: '%prompt%', negative: '%negative_prompt%' },
        },
      });
      const messages = await buildAutoTagMessages(context(), 1, options, null);

      expect(messages.some(message => message.content.includes('"negative":"extra people'))).toBe(true);
      expect(messages.some(message => message.content.includes('禁止输出通用质量、画质、审美或技术性负面词'))).toBe(true);
      expect(messages.some(message => message.content.includes('worst quality、low quality、blurry'))).toBe(true);
      expect(messages.some(message => message.content.includes('工作流里已有的通用质量负面词'))).toBe(false);
      expect(messages.some(message => message.content.includes('不得使用 @角色占位符'))).toBe(true);
      // 实跑里模型给下雨的正文配了 "negative":"rain, umbrella",反而抵消了 tag 的 wet asphalt。
      expect(messages.some(message => message.content.includes('negative 里绝不能出现正文已明确成立的事实'))).toBe(true);
      expect(messages.some(message => message.content.includes('正文写了在下雨'))).toBe(true);
      // 复发一次:nl 自己写了 drizzle,negative 仍填 rain。禁令必须覆盖「否定自己刚写的内容」。
      expect(messages.some(message => message.content.includes('也不能否定你自己刚写进本图 tag/nl 的任何东西'))).toBe(true);
      expect(messages.some(message => message.content.includes('写完 negative 逐词回看本图的 tag 与 nl'))).toBe(true);
      expect(messages.some(message => message.content.includes('空的 negative 永远比抵消正文的 negative 安全'))).toBe(true);
    } finally {
      settings.defaultBackend = oldBackend;
      preset.workflow = oldWorkflow;
    }
  });

  it('简易模式的动态负面词门槛由模板决定:checkpoint/anima 请求,flux 不请求', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const preset = activeComfyPreset();
    const oldMode = preset.mode;
    const oldTemplate = preset.simple.template;
    try {
      settings.defaultBackend = 'comfyui';
      preset.mode = 'simple';
      preset.simple.template = 'checkpoint';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      expect(messages.some(message => message.content.includes('"negative":"extra people'))).toBe(true);

      preset.simple.template = 'flux';
      const fluxMessages = await buildAutoTagMessages(context(), 1, options, null);
      expect(fluxMessages.some(message => message.content.includes('"negative":"extra people'))).toBe(false);
    } finally {
      settings.defaultBackend = oldBackend;
      preset.mode = oldMode;
      preset.simple.template = oldTemplate;
    }
  });
});

describe('自然语言条件段 expandNlSections', () => {
  it('{{#nl}} 段只在开启时保留,{{^nl}} 段只在关闭时保留', () => {
    const text = 'A{{#nl}}-on{{/nl}}{{^nl}}-off{{/nl}}B';
    expect(expandNlSections(text, true)).toBe('A-onB');
    expect(expandNlSections(text, false)).toBe('A-offB');
  });

  it('段内可以跨行;没有条件段的文本原样返回(整段替换的 {{nl}} 宏不归它管)', () => {
    const text = 'x{{#nl}}\n第一行\n第二行\n{{/nl}}y';
    expect(expandNlSections(text, true)).toBe('x\n第一行\n第二行\ny');
    expect(expandNlSections(text, false)).toBe('xy');
    expect(expandNlSections('plain {{nl}} text', false)).toBe('plain {{nl}} text');
  });

  it('配不上对的标记原样留着,不吞掉后文', () => {
    // 写错了在请求历史里看得见;静默吞掉的话,漏闭合会把后面整份规范一起删光
    expect(expandNlSections('a{{#nl}}b', false)).toBe('a{{#nl}}b');
    expect(expandNlSections('a{{/nl}}b', true)).toBe('a{{/nl}}b');
  });

  // 内置文本里的标记一旦写错(漏闭合、错拼),整段会连标记带内容原样漏给模型
  it('支持 {{#nl_only}} / {{#tag}} 条件段', () => {
    const tpl = '{{#tag}}T{{/tag}}{{#nl}}+N{{/nl}}{{#nl_only}}ONLY{{/nl_only}}';
    expect(expandNlSections(tpl, 'tag')).toBe('T');
    expect(expandNlSections(tpl, 'hybrid')).toBe('T+N');
    expect(expandNlSections(tpl, 'nl')).toBe('+NONLY');
  });

  it.each(['tag', 'hybrid', 'nl'] as const)('内置 ComfyUI 规范与思维链展开后不留任何条件标记(mode=%s)', mode => {
    for (const text of [
      DEFAULT_COMFY_SPEC,
      DEFAULT_COMFY_THINKING,
      DEFAULT_COMFY_NL_ONLY_SPEC,
      DEFAULT_COMFY_NL_ONLY_THINKING,
    ]) {
      expect(expandNlSections(text, mode)).not.toMatch(/\{\{[#^/](?:nl|nl_only|tag)\}\}/);
    }
  });
});

describe('ComfyUI 提示词模式(tag / hybrid / nl)与工作流画幅锁', () => {
  function options(overrides: Partial<AutoTagPrompts> = {}): AutoTagSettings {
    return {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(overrides),
    };
  }

  /** 每条用例都会拨工作流字段:进来时快照,出去时原样放回(settings 是模块级单例)。 */
  function snapshot() {
    const preset = activeComfyPreset();
    const saved = {
      kind: preset.kind,
      promptMode: preset.promptMode,
      presetNl: preset.naturalLanguage,
      presetLock: preset.orientationLock,
      promptSetId: preset.promptSetId,
    };
    return {
      preset,
      restore() {
        preset.kind = saved.kind;
        preset.promptMode = saved.promptMode;
        preset.naturalLanguage = saved.presetNl;
        preset.orientationLock = saved.presetLock;
        preset.promptSetId = saved.promptSetId;
      },
    };
  }

  const CONTRACT_MARK = '你是严谨的剧情画面规划与生图提示词编写员';

  function pick(messages: { content: string }[], mark: string): string {
    const found = messages.find(m => m.content.includes(mark));
    expect(found, mark).toBeTruthy();
    return found!.content;
  }

  it('纯自然语言模式(nl):协议与示例去掉 tag/1girl，不附加混合附加规范，也不写死输出语种', async () => {
    const state = snapshot();
    try {
      state.preset.kind = 'illustration';
      state.preset.promptMode = 'nl';
      state.preset.promptSetId = BUILTIN_COMFY_NL_ID;

      const messages = await buildAutoTagMessages(context(), 1, options(), null);
      const contract = pick(messages, CONTRACT_MARK);
      const allText = messages.map(m => m.content).join('\n');

      // 协议与示例只包含 nl，没有任何 "tag" 或 "1girl" 示例
      expect(contract).not.toContain('"tag"');
      expect(contract).not.toContain('1girl');
      expect(contract).toContain('"nl":');
      expect(contract).toContain('每张图只输出 nl（连贯的自然语言画面描述），不要输出 tag 键');
      // 不写死必须英文输出
      expect(contract).toContain('语种遵循后端书写规范');
      expect(contract).not.toContain('必须使用英文');
      // 选用纯自然语言内置规范与思维链，绝不追加混合附加段 DEFAULT_COMFY_NL_SPEC
      expect(allText).toContain('【ComfyUI 纯自然语言提示词规范】');
      expect(allText).toContain('【输出前思考清单（纯自然语言）】');
      expect(allText).not.toContain(DEFAULT_COMFY_NL_SPEC);
    } finally {
      state.restore();
    }
  });

  it('纯自然语言模式下使用用户自定义规范时，不自动拼接默认的英文 tag/nl 混合规范', async () => {
    const state = snapshot();
    const restoreSet = useComfyPromptSet({
      spec: 'MY-CUSTOM-MOSS-CHINESE-SPEC {{#nl_only}}(NL-ONLY){{/nl_only}}{{^nl_only}}(HAS-TAG){{/nl_only}} {{nl}}',
      thinking: 'MY-CUSTOM-THINKING {{#nl_only}}NL-CHECK{{/nl_only}}',
    });
    try {
      state.preset.promptMode = 'nl';
      const nlText = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(nlText).toContain('MY-CUSTOM-MOSS-CHINESE-SPEC (NL-ONLY)');
      expect(nlText).toContain('MY-CUSTOM-THINKING NL-CHECK');
      expect(nlText).not.toContain('(HAS-TAG)');
      expect(nlText).not.toContain(DEFAULT_COMFY_NL_SPEC);

      // 对比 hybrid 模式：会正常替换/附加 DEFAULT_COMFY_NL_SPEC
      state.preset.promptMode = 'hybrid';
      const hybridText = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(hybridText).toContain('MY-CUSTOM-MOSS-CHINESE-SPEC (HAS-TAG)');
      expect(hybridText).toContain(DEFAULT_COMFY_NL_SPEC);
    } finally {
      restoreSet();
      state.restore();
    }
  });

  it('ComfyUI 工作流画幅锁生效，auto 时恢复可选', async () => {
    const state = snapshot();
    try {
      state.preset.orientationLock = 'landscape';
      let contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain('锁定为横图，每张图都填 "landscape"');
      expect(contract).toContain('"size":"landscape"}],"changes":[]}');

      state.preset.orientationLock = 'portrait';
      contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain('锁定为竖图，每张图都填 "portrait"');
      expect(contract).toContain('"size":"portrait"}],"changes":[]}');

      state.preset.orientationLock = 'auto';
      contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain('拿不准就填 "portrait"');
      expect(contract).not.toContain('已由用户在渠道设置里锁定');
    } finally {
      state.restore();
    }
  });

  it('autoTagProfile: 按当前工作流的 promptMode 与画幅锁算一次', () => {
    const state = snapshot();
    try {
      state.preset.kind = 'illustration';
      state.preset.promptMode = 'hybrid';
      state.preset.orientationLock = 'landscape';
      expect(autoTagProfile()).toEqual({ promptMode: 'hybrid', nl: true, lockedSize: 'landscape', comic: false });

      state.preset.promptMode = 'nl';
      state.preset.orientationLock = 'portrait';
      expect(autoTagProfile()).toEqual({ promptMode: 'nl', nl: true, lockedSize: 'portrait', comic: false });

      state.preset.promptMode = 'tag';
      state.preset.orientationLock = 'auto';
      expect(autoTagProfile()).toEqual({ promptMode: 'tag', nl: false, lockedSize: null, comic: false });
    } finally {
      state.restore();
    }
  });

  it('漫画方案:协议换成整楼分页 + 分镜,规范与思维链取漫画内置,不看自然语言开关', async () => {
    const state = snapshot();
    const savedKind = state.preset.kind;
    const savedSet = state.preset.promptSetId;
    try {
      settings.defaultBackend = 'comfyui';
      state.preset.kind = 'comic';
      state.preset.promptSetId = 'builtin_comic';
      state.preset.naturalLanguage = true;
      state.preset.orientationLock = 'auto';
      expect(autoTagProfile()).toMatchObject({ comic: true, nl: false });

      const all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('你是严谨的漫画分镜师');
      expect(all).not.toContain(CONTRACT_MARK);
      expect(all).toContain('"pages":[{"position":"P3"');
      // 精选改编而非全覆盖:「从头到尾、不跳过」曾让两千字一楼画出 7 页
      expect(all).toContain('精选改编');
      expect(all).not.toContain('不跳过中间剧情');
      // 插画协议的张数区间与 nl 一个都不能漏进来
      expect(all).not.toContain('images 数量必须');
      expect(all).not.toContain('"nl":');
      expect(all).toContain('【MOSS 漫画规范】');
      expect(all).toContain('逐页分镜');
      // 建档口径与插画共用
      expect(all).toContain('建档先于画图');

      state.preset.orientationLock = 'landscape';
      const locked = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(locked).toContain('"size":"landscape"');
      expect(locked).toContain('锁定为横页');
    } finally {
      state.preset.kind = savedKind;
      state.preset.promptSetId = savedSet;
      state.restore();
    }
  });

  it('当前预设模式保留虚构创作免责前提，把生图规范与剧情归入 system，末尾只留精简 user 执行指令', async () => {
    const ctx = context();
    ctx.chat = [
      { name: 'Char', is_user: false, is_system: false, mes: '之前 AI 楼' },
      { name: 'User', is_user: true, is_system: false, mes: '中间用户楼' },
      { name: 'Char', is_user: false, is_system: false, mes: '目标正文' },
    ];
    ctx.characterId = 0;
    ctx.characters = [{ name: 'Char', avatar: 'char.png', description: '不应重复装配的角色卡' }];
    const opts = options({ jailbreak: '不应出现的插件破限' });

    const messages = await buildAutoTagMessages(
      ctx,
      2,
      opts,
      null,
      undefined,
      null,
      '',
      undefined,
      'current-preset',
    );
    const prompt = messages.map(message => message.content).join('\n\n');
    const lastMessage = messages[messages.length - 1];

    expect(prompt).not.toContain('不应出现的插件破限');
    expect(prompt).not.toContain('不应重复装配的角色卡');
    expect(prompt).not.toContain('停止角色扮演');
    expect(prompt).not.toContain('<blend>');
    expect(prompt).toContain('COMPANION ILLUSTRATION METADATA MODE');
    expect(prompt).toContain('完整沿用当前预设中的虚构创作身份');
    expect(prompt).toContain('<readonly_story_source>');
    expect(prompt).toContain('你是严谨的剧情画面规划与生图提示词编写员');
    expect(prompt).toContain('之前 AI 楼');
    expect(prompt).toContain('中间用户楼');
    expect(prompt).toContain('目标正文 ⟦P1⟧');
    expect(messages.slice(0, -1).every(m => m.role === 'system')).toBe(true);
    expect(lastMessage.role).toBe('user');
    expect(lastMessage.content).toContain('不续写故事');
    expect(lastMessage.content).toContain('仅针对上方「目标正文」');
    expect(lastMessage.content).toContain('"images"');

    const wiPrompts = buildPresetWorldInfoScanPrompts(ctx, 2, opts.contextMessages);
    expect(wiPrompts).toEqual([
      { role: 'assistant', content: '之前 AI 楼' },
      { role: 'user', content: '中间用户楼' },
      { role: 'assistant', content: '目标正文' },
    ]);
  });

  it('选段生成:张数恰好等于组数、position 照抄,不得返回空数组', async () => {
    const all = (
      await buildAutoTagMessages(context(), 1, options(), null, undefined, null, '【用户指定画面】', undefined, 'independent', 2)
    )
      .map(m => m.content)
      .join('\n');
    expect(all).toContain('images 必须恰好 2 张');
    expect(all).toContain('原样照抄【用户指定画面】');
    expect(all).toContain('【用户指定画面】');
    // 整楼口径的区间与「可以返回空数组」一条都不能漏进来:用户点名要画,模型不能交白卷
    expect(all).not.toContain('images 数量必须在');
    expect(all).not.toContain('可以返回空数组');
  });

  it('选段生成 + 漫画:页数恰好等于组数,每页只改编本组', async () => {
    const state = snapshot();
    const savedKind = state.preset.kind;
    const savedSet = state.preset.promptSetId;
    try {
      settings.defaultBackend = 'comfyui';
      state.preset.kind = 'comic';
      state.preset.promptSetId = 'builtin_comic';
      const all = (
        await buildAutoTagMessages(context(), 1, options(), null, undefined, null, '', undefined, 'independent', 3)
      )
        .map(m => m.content)
        .join('\n');
      expect(all).toContain('pages 必须恰好 3 页');
      expect(all).toContain('每页只改编本组段落');
      expect(all).toContain('每页的 position 必须原样照抄');
      expect(all).not.toContain('一楼正文通常 1～2 页就够');
    } finally {
      state.preset.kind = savedKind;
      state.preset.promptSetId = savedSet;
      state.restore();
    }
  });
});
