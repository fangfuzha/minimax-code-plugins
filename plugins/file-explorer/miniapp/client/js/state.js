// 视图状态持久化：localStorage key `file-explorer.view.v1`，读取时严格校验，失败静默回退。
const STORAGE_KEY = 'file-explorer.view.v1';
const SAVE_DELAY = 200;
const MAX_EXPANDED = 200;
const MAX_PATH = 4096;
const MAX_QUERY = 200;

const MODES = new Set(['name', 'content']);

const MARKDOWN_VIEWS = new Set(['preview', 'source']);

export const PANE_WIDTH_MIN_STORED = 160;
export const PANE_WIDTH_MAX_STORED = 1000;

// 仅做宽泛的合理性收束；实际可用宽度在布局时按窗口尺寸二次 clamp。
export function normalizePaneWidth(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < PANE_WIDTH_MIN_STORED) return PANE_WIDTH_MIN_STORED;
  if (rounded > PANE_WIDTH_MAX_STORED) return PANE_WIDTH_MAX_STORED;
  return rounded;
}

export const persisted = {
  expanded: [],
  activePath: null,
  searchMode: 'name',
  query: '',
  caseSensitive: false,
  wrap: false,
  markdownView: 'preview',
  paneWidth: null,
};

let saveTimer = null;
let initialized = false;

export function isSafeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH) return false;
  if (value !== value.trim()) return false;
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false;
  if (value.includes('\\') || value.includes('\u0000')) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function normalize(raw) {
  const next = {
    expanded: [],
    activePath: null,
    searchMode: 'name',
    query: '',
    caseSensitive: false,
    wrap: false,
    markdownView: 'preview',
    paneWidth: null,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return next;
  if (Array.isArray(raw.expanded)) {
    const seen = new Set();
    for (const item of raw.expanded) {
      if (seen.size >= MAX_EXPANDED) break;
      if (!isSafeRelativePath(item) || seen.has(item)) continue;
      seen.add(item);
      next.expanded.push(item);
    }
  }
  if (raw.activePath === null) next.activePath = null;
  else if (isSafeRelativePath(raw.activePath)) next.activePath = raw.activePath;
  if (MODES.has(raw.searchMode)) next.searchMode = raw.searchMode;
  if (typeof raw.query === 'string') next.query = raw.query.slice(0, MAX_QUERY);
  if (typeof raw.caseSensitive === 'boolean') next.caseSensitive = raw.caseSensitive;
  if (typeof raw.wrap === 'boolean') next.wrap = raw.wrap;
  if (MARKDOWN_VIEWS.has(raw.markdownView)) next.markdownView = raw.markdownView;
  next.paneWidth = normalizePaneWidth(raw.paneWidth);
  return next;
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function writeStorage() {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // 隐私模式 / 配额不足：忽略
  }
}

export function loadState() {
  const store = storage();
  let raw = null;
  if (store) {
    try {
      raw = JSON.parse(store.getItem(STORAGE_KEY) ?? 'null');
    } catch {
      raw = null;
    }
  }
  Object.assign(persisted, normalize(raw));
  return persisted;
}

export function saveState({ immediate = false } = {}) {
  if (immediate) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    writeStorage();
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeStorage();
  }, SAVE_DELAY);
}

export function setPersisted(patch, options) {
  Object.assign(persisted, patch);
  saveState(options);
}

export function initPersistence() {
  if (initialized) return;
  initialized = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveState({ immediate: true });
  });
  window.addEventListener('pagehide', () => saveState({ immediate: true }));
}
