// 覆盖式自定义滚动条：4px 细条，仅活动时显示，不拦截指针。
// 懒注册：不扫描全部 [data-scrollbar] 元素，只在指针/滚轮/滚动事件命中时创建滑块。
const HIDE_DELAY = 1000;
const MIN_THUMB = 20;
const EDGE = 3;
const THICKNESS = 4;
const CLEANUP_INTERVAL = 500;

const entries = new Map();
let layer = null;
let layerChecked = false;
let resizeObserver = null;
let initialized = false;
let lastCleanupAt = 0;

function getLayer() {
  if (!layerChecked) {
    layerChecked = true;
    layer = document.getElementById('custom-scrollbar-layer');
  }
  return layer;
}

function scrollableAxis(el, axis) {
  const style = getComputedStyle(el);
  const overflow = axis === 'y' ? style.overflowY : style.overflowX;
  if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') return false;
  return axis === 'y' ? el.scrollHeight - el.clientHeight > 1 : el.scrollWidth - el.clientWidth > 1;
}

function clipRect(el) {
  const rect = el.getBoundingClientRect();
  let clip = {
    left: Math.max(0, rect.left),
    top: Math.max(0, rect.top),
    right: Math.min(window.innerWidth, rect.right),
    bottom: Math.min(window.innerHeight, rect.bottom),
  };
  let node = el.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = getComputedStyle(node);
    if (style.overflow !== 'visible' || style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      const r = node.getBoundingClientRect();
      clip = {
        left: Math.max(clip.left, r.left),
        top: Math.max(clip.top, r.top),
        right: Math.min(clip.right, r.right),
        bottom: Math.min(clip.bottom, r.bottom),
      };
    }
    node = node.parentElement;
  }
  return clip;
}

function syncClasses(entry) {
  const active = Boolean(entry.active && entry.measured);
  entry.v.classList.toggle('is-visible', active && entry.canY);
  entry.h.classList.toggle('is-visible', active && entry.canX);
}

function geometry(entry) {
  const { el, v, h } = entry;
  const rect = el.getBoundingClientRect();
  const clip = clipRect(el);
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);

  const width = right - left;
  const height = bottom - top;
  if (width <= 1 || height <= 1) {
    entry.canY = false;
    entry.canX = false;
    entry.measured = true;
    syncClasses(entry);
    return;
  }

  entry.canY = scrollableAxis(el, 'y');
  entry.canX = scrollableAxis(el, 'x');
  entry.measured = true;

  if (entry.canY) {
    const track = Math.max(0, height - EDGE * 2);
    const thumb = Math.max(MIN_THUMB, Math.round((track * el.clientHeight) / el.scrollHeight));
    const size = Math.min(track, thumb);
    const maxScroll = el.scrollHeight - el.clientHeight;
    const pos = maxScroll > 0 ? (el.scrollTop / maxScroll) * (track - size) : 0;
    v.style.left = `${right - EDGE - THICKNESS}px`;
    v.style.top = `${top + EDGE + pos}px`;
    v.style.height = `${size}px`;
  }

  if (entry.canX) {
    const track = Math.max(0, width - EDGE * 2);
    const thumb = Math.max(MIN_THUMB, Math.round((track * el.clientWidth) / el.scrollWidth));
    const size = Math.min(track, thumb);
    const maxScroll = el.scrollWidth - el.clientWidth;
    const pos = maxScroll > 0 ? (el.scrollLeft / maxScroll) * (track - size) : 0;
    h.style.top = `${bottom - EDGE - THICKNESS}px`;
    h.style.left = `${left + EDGE + pos}px`;
    h.style.width = `${size}px`;
  }

  syncClasses(entry);
}

function scheduleGeometry(entry) {
  if (entry.frame) return;
  entry.frame = requestAnimationFrame(() => {
    entry.frame = 0;
    if (!entry.el.isConnected) return;
    geometry(entry);
  });
}

function measureNow(entry) {
  if (entry.frame) {
    cancelAnimationFrame(entry.frame);
    entry.frame = 0;
  }
  geometry(entry);
}

function armHide(entry) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    entry.active = false;
    entry.v.classList.remove('is-visible');
    entry.h.classList.remove('is-visible');
  }, HIDE_DELAY);
}

function ensureEntry(el) {
  const existing = entries.get(el);
  if (existing) return existing;
  const root = getLayer();
  if (!root) return null;
  const v = document.createElement('div');
  v.className = 'custom-scrollbar-thumb';
  const h = document.createElement('div');
  h.className = 'custom-scrollbar-thumb is-horizontal';
  root.append(v, h);
  const entry = {
    el, v, h, timer: null, frame: 0, active: false, measured: false, canX: false, canY: false,
  };
  entries.set(el, entry);
  resizeObserver?.observe(el);
  return entry;
}

function cleanupDisconnected(force = false) {
  const now = Date.now();
  if (!force && now - lastCleanupAt < CLEANUP_INTERVAL) return;
  lastCleanupAt = now;
  for (const [el, entry] of entries) {
    if (el.isConnected) continue;
    if (entry.frame) cancelAnimationFrame(entry.frame);
    entry.frame = 0;
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.v.remove();
    entry.h.remove();
    resizeObserver?.unobserve(el);
    entries.delete(el);
  }
}

function show(el, { scroll = false } = {}) {
  if (!el || !getLayer()) return;
  cleanupDisconnected(false);
  const entry = ensureEntry(el);
  if (!entry) return;
  const wasActive = entry.active;
  entry.active = true;
  let measuredNow = false;
  if (!entry.measured) {
    measureNow(entry);
    measuredNow = true;
  } else if (!wasActive) {
    syncClasses(entry);
  }
  if (scroll && !measuredNow) scheduleGeometry(entry);
  armHide(entry);
}

function closestScrollable(target) {
  return target && typeof target.closest === 'function' ? target.closest('[data-scrollbar]') : null;
}

function onPointerMove(event) {
  const el = closestScrollable(event.target);
  if (el) show(el);
}

function onWheel(event) {
  const el = closestScrollable(event.target);
  if (el) show(el);
}

function onScroll(event) {
  const el = closestScrollable(event.target);
  if (el) show(el, { scroll: true });
}

export function initScrollbars() {
  if (!getLayer()) return;
  if (initialized) return;
  initialized = true;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver((list) => {
      for (const item of list) {
        const entry = entries.get(item.target);
        if (entry) scheduleGeometry(entry);
      }
    });
  }
  document.addEventListener('pointermove', onPointerMove, { passive: true, capture: true });
  document.addEventListener('wheel', onWheel, { passive: true, capture: true });
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  window.addEventListener('resize', () => {
    for (const entry of entries.values()) scheduleGeometry(entry);
  });
}

export function refreshScrollbars() {
  if (!getLayer()) return;
  cleanupDisconnected(true);
  for (const entry of entries.values()) scheduleGeometry(entry);
}
