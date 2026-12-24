// 左侧资源管理器宽度：纯计算函数 + 可选 DOM 拖拽/键盘绑定；模块顶层不访问 window/document。
export const EXPLORER_MIN_WIDTH = 200;
export const EXPLORER_MAX_WIDTH = 600;
export const EDITOR_MIN_WIDTH = 360;
export const PANE_RESIZER_WIDTH = 6;
export const EXPLORER_STEP = 16;
export const EXPLORER_STEP_LARGE = 48;

export function explorerWidthBounds(mainWidth) {
  const width = Number.isFinite(Number(mainWidth)) ? Number(mainWidth) : 0;
  const max = Math.max(
    EXPLORER_MIN_WIDTH,
    Math.min(EXPLORER_MAX_WIDTH, Math.floor(width - PANE_RESIZER_WIDTH - EDITOR_MIN_WIDTH)),
  );
  return { min: EXPLORER_MIN_WIDTH, max };
}

export function clampExplorerWidth(desired, mainWidth) {
  const bounds = explorerWidthBounds(mainWidth);
  const value = Number(desired);
  if (!Number.isFinite(value)) return bounds.min;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
}

export function defaultExplorerWidth(mainWidth) {
  const width = Number.isFinite(Number(mainWidth)) ? Number(mainWidth) : 0;
  return Math.round(Math.min(300, Math.max(230, width * 0.32)));
}

export function stepExplorerWidth(current, key, { mainWidth = 0, shiftKey = false } = {}) {
  const bounds = explorerWidthBounds(mainWidth);
  const base = Number.isFinite(Number(current)) ? Number(current) : defaultExplorerWidth(mainWidth);
  const step = shiftKey ? EXPLORER_STEP_LARGE : EXPLORER_STEP;
  let width;
  let reset = false;
  switch (key) {
    case 'ArrowLeft':
      width = base - step;
      break;
    case 'ArrowRight':
      width = base + step;
      break;
    case 'Home':
      width = bounds.min;
      break;
    case 'End':
      width = bounds.max;
      break;
    case 'Enter':
    case ' ':
    case 'Spacebar':
      width = clampExplorerWidth(defaultExplorerWidth(mainWidth), mainWidth);
      reset = true;
      break;
    default:
      return null;
  }
  if (!reset) width = clampExplorerWidth(width, mainWidth);
  return { width, reset };
}

export function bindPaneResizer(separator, {
  getMainWidth,
  getCurrentWidth,
  onPreview,
  onCommit,
  onReset,
  canInteract,
} = {}) {
  if (!separator || typeof separator.addEventListener !== 'function') {
    return { destroy() {} };
  }
  const doc = separator.ownerDocument ?? null;
  const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  const root = doc?.documentElement ?? null;
  let drag = null;

  function active() {
    if (typeof canInteract === 'function') return Boolean(canInteract());
    return separator.getClientRects().length > 0;
  }

  function readWidth() {
    const value = Number(getCurrentWidth?.());
    return Number.isFinite(value) ? value : defaultExplorerWidth(readMain());
  }

  function readMain() {
    const value = Number(getMainWidth?.());
    return Number.isFinite(value) ? value : 0;
  }

  function setDragging(on) {
    separator.classList.toggle('is-resizing', on);
    root?.classList.toggle('is-resizing', on);
  }

  function cleanupDrag() {
    if (!drag) return;
    const pointerId = drag.pointerId;
    drag = null;
    setDragging(false);
    win?.removeEventListener('pointermove', handleMove);
    win?.removeEventListener('pointerup', handleEnd);
    win?.removeEventListener('pointercancel', handleEnd);
    separator.removeEventListener('lostpointercapture', handleLostCapture);
    try {
      if (separator.hasPointerCapture?.(pointerId)) separator.releasePointerCapture(pointerId);
    } catch {
      // 指针捕获可能已由浏览器释放
    }
  }

  function finishDrag() {
    if (!drag) return;
    const moved = drag.moved;
    const width = drag.width;
    cleanupDrag();
    if (moved && Number.isFinite(width)) onCommit?.(width);
  }

  function handleMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const delta = event.clientX - drag.startX;
    if (delta !== 0) drag.moved = true;
    const width = clampExplorerWidth(drag.startWidth + delta, readMain());
    drag.width = width;
    onPreview?.(width);
  }

  function handleEnd(event) {
    if (!drag) return;
    if (event.pointerId != null && event.pointerId !== drag.pointerId) return;
    finishDrag();
  }

  function handleLostCapture(event) {
    if (!drag) return;
    if (event.pointerId != null && event.pointerId !== drag.pointerId) return;
    finishDrag();
  }

  function handleDown(event) {
    if (drag) return;
    if (event.button !== 0 || event.isPrimary === false) return;
    if (!active()) return;
    event.preventDefault();
    separator.focus?.({ preventScroll: true });
    const startWidth = readWidth();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      width: startWidth,
      moved: false,
    };
    try {
      separator.setPointerCapture?.(event.pointerId);
    } catch {
      // 忽略不支持捕获的环境
    }
    setDragging(true);
    win?.addEventListener('pointermove', handleMove);
    win?.addEventListener('pointerup', handleEnd);
    win?.addEventListener('pointercancel', handleEnd);
    separator.addEventListener('lostpointercapture', handleLostCapture);
  }

  function handleKeyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!active()) return;
    const step = stepExplorerWidth(readWidth(), event.key, {
      mainWidth: readMain(),
      shiftKey: event.shiftKey,
    });
    if (!step) return;
    event.preventDefault();
    if (step.reset) onReset?.(step.width);
    else onCommit?.(step.width);
  }

  function handleDoubleClick(event) {
    if (!active()) return;
    event.preventDefault();
    onReset?.();
  }

  separator.addEventListener('pointerdown', handleDown);
  separator.addEventListener('keydown', handleKeyDown);
  separator.addEventListener('dblclick', handleDoubleClick);

  return {
    destroy() {
      cleanupDrag();
      separator.removeEventListener('pointerdown', handleDown);
      separator.removeEventListener('keydown', handleKeyDown);
      separator.removeEventListener('dblclick', handleDoubleClick);
    },
  };
}
