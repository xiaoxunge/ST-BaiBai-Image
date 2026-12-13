import { requestFloorTags, requestFocusedFloorTags } from '@/autoTag/runner';
import { confirmDialog } from '@/components/confirm';
import { ensureChatObserver, onChatMutation } from '@/floor/chatObserver';
import { openSegmentPicker } from '@/floor/segmentPicker';
import { isCurrentChatExcluded, settings } from '@/state/settings';
import { getContext, isAiStoryMessage } from '@/st/context';
import { hasImageTagTrace } from '@/st/imageTagRegex';

/**
 * 楼层生图按钮注入（双按钮并行）：
 *
 * 1. `.bbi-tag-action`（调色板图标 fa-palette）：恢复原先的「一键整楼生成」习惯——
 *    - 若本楼尚无生图 tag，直接整楼请求 AI 生成并按自动生图配置出图，零额外弹窗；
 *    - 若本楼已有生图 tag，弹出一次确认后剔除旧 tag 重新生成（旧图片保留在历史中）。
 * 2. `.bbi-segment-action`（清单图标 fa-list-check）：打开选段弹窗（floor/segmentPicker.ts），
 *    手动点选要生成图片的段落、或附加画面要求。
 *
 * 给谁不给谁**只由 st/context.ts 的 isAiStoryMessage 说话**，与自动流程及 runner 同一口径。
 * 两个按钮共用每楼运行锁（runningFloors），避免同一楼同时跑两路整楼分析。
 */

const QUICK_CLASS = 'bbi-tag-action';
const QUICK_ICON = 'fa-palette';
const SEGMENT_CLASS = 'bbi-segment-action';
const SEGMENT_ICON = 'fa-list-check';

let bound = false;
const runningFloors = new Set<number>();

function setRunning(button: HTMLElement, iconClass: string, running: boolean): void {
  button.dataset.running = running ? '1' : '';
  button.classList.toggle(iconClass, !running);
  button.classList.toggle('fa-spinner', running);
  button.classList.toggle('fa-spin', running);
}

function guardFloorContext(button: HTMLElement): { floor: number; mes: string } | null {
  const floor = Number(button.closest('.mes')?.getAttribute('mesid'));
  if (Number.isInteger(floor) && runningFloors.has(floor)) return null;
  if (button.dataset.running === '1') return null;

  const context = getContext();
  const message = Number.isInteger(floor) ? context?.chat?.[floor] : undefined;
  if (!context || !message) {
    console.warn('[柏宝绘] 楼层按钮找不到对应消息', { mesid: button.closest('.mes')?.getAttribute('mesid') });
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '柏宝绘');
    return null;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '柏宝绘');
    return null;
  }
  return { floor, mes: message.mes };
}

async function onQuickActivate(button: HTMLElement): Promise<void> {
  const ctx = guardFloorContext(button);
  if (!ctx) return;

  const hasTags = hasImageTagTrace(ctx.mes);
  if (hasTags) {
    const confirmed = await confirmDialog({
      title: '重新生成生图 tag',
      text: '本楼已有生图 tag，重新生成会替换本楼现有 tag（旧图片仍保留在历史中），确认继续吗？',
      confirmText: '重新生成',
    });
    if (!confirmed) return;
  }

  // Re-check lock in case another click occurred while confirm dialog was open.
  if (runningFloors.has(ctx.floor)) return;
  runningFloors.add(ctx.floor);
  setRunning(button, QUICK_ICON, true);
  try {
    await requestFloorTags(ctx.floor, { replace: hasTags });
  } finally {
    runningFloors.delete(ctx.floor);
    setRunning(button, QUICK_ICON, false);
  }
}

async function onSegmentActivate(button: HTMLElement): Promise<void> {
  const ctx = guardFloorContext(button);
  if (!ctx) return;

  const choice = await openSegmentPicker(ctx.floor);
  if (!choice) return;

  if (runningFloors.has(ctx.floor)) return;
  runningFloors.add(ctx.floor);
  setRunning(button, SEGMENT_ICON, true);
  try {
    if (choice.kind === 'focus') await requestFocusedFloorTags(ctx.floor, choice.selection);
    else await requestFloorTags(ctx.floor, { replace: choice.replace, note: choice.note });
  } finally {
    runningFloors.delete(ctx.floor);
    setRunning(button, SEGMENT_ICON, false);
  }
}

function createActionButton(
  className: string,
  iconClass: string,
  title: string,
  onActivate: (button: HTMLElement) => Promise<void>,
): HTMLDivElement {
  const button = document.createElement('div');
  button.className = `mes_button fa-solid ${iconClass} ${className}`;
  button.title = title;
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = () => void onActivate(button);
  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  return button;
}

/**
 * 按钮与「谁该有按钮」对账(幂等、双向):该有的补,该撤的撤。
 * 正在跑的那颗不撤:它的 spinner 与 running 标记要留到本次请求收尾。
 */
export function syncTagActionButtons(): void {
  const chat = getContext()?.chat;
  if (!chat) return;
  const excluded = isCurrentChatExcluded();
  for (const mesEl of document.querySelectorAll<HTMLElement>('#chat .mes')) {
    const extra = mesEl.querySelector('.extraMesButtons');
    if (!extra) continue;
    const floor = Number(mesEl.getAttribute('mesid'));
    const wanted = !excluded && Number.isInteger(floor) && isAiStoryMessage(chat[floor]);

    const quick = extra.querySelector<HTMLElement>(`.${QUICK_CLASS}`);
    if (wanted && !quick) {
      extra.appendChild(
        createActionButton(
          QUICK_CLASS,
          QUICK_ICON,
          '一键生成本楼生图 tag（无 tag 直接生成，已有 tag 确认后重生成）',
          onQuickActivate,
        ),
      );
    } else if (!wanted && quick && quick.dataset.running !== '1') {
      quick.remove();
    }

    const segment = extra.querySelector<HTMLElement>(`.${SEGMENT_CLASS}`);
    if (wanted && !segment) {
      extra.appendChild(
        createActionButton(
          SEGMENT_CLASS,
          SEGMENT_ICON,
          '选段生成生图 tag（手动勾选段落或写画面要求）',
          onSegmentActivate,
        ),
      );
    } else if (!wanted && segment && segment.dataset.running !== '1') {
      segment.remove();
    }
  }
}

/** 绑定楼层按钮注入(幂等)。#chat 在 ST 静态模板里,绑定时不存在则说明环境异常,直接放弃。 */
export function bindTagActionButtons(): boolean {
  if (bound) return true;
  if (!ensureChatObserver()) return false;
  bound = true;
  onChatMutation(syncTagActionButtons);
  syncTagActionButtons();
  return true;
}
