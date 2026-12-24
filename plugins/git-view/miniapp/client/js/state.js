// 视图状态持久化：localStorage key `git-view:v1`（读取时兼容旧键 `git-insight:v1`），失败时静默。
const STORAGE_KEY = 'git-view:v1';
const LEGACY_STORAGE_KEY = 'git-insight:v1';
const SAVE_DELAY = 200;
const TABS = new Set(['changes', 'graph', 'branches', 'stashes']);
const SCOPES = new Set(['all', 'head', 'ref']);
const DIFF_LAYOUTS = new Set(['unified', 'split']);
const CHANGES_VIEWS = new Set(['list', 'tree']);

export const LIST_WIDTH_DEFAULT = 340;
export const LIST_WIDTH_MIN = 220;
export const LIST_WIDTH_MAX = 640;

export const persisted = {
  tab: 'changes',
  scope: 'all',
  ref: null,
  search: '',
  selected: {},
  collapsed: {},
  splitWidth: LIST_WIDTH_DEFAULT,
  diffLayout: 'unified',
  changesView: 'list',
};

let saveTimer = null;

function readStorage() {
  try {
    const newest = window.localStorage.getItem(STORAGE_KEY);
    const raw = newest ?? window.localStorage.getItem(LEGACY_STORAGE_KEY);
    return JSON.parse(raw ?? 'null');
  } catch {
    return null;
  }
}

function writeStorage() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // 隐私模式 / 配额不足：忽略
  }
}

function clampListWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return LIST_WIDTH_DEFAULT;
  return Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.round(n)));
}

export function loadState() {
  const raw = readStorage();
  if (!raw || typeof raw !== 'object') return persisted;
  if (TABS.has(raw.tab)) persisted.tab = raw.tab;
  if (SCOPES.has(raw.scope)) persisted.scope = raw.scope;
  if (typeof raw.ref === 'string' && raw.ref.length <= 300) persisted.ref = raw.ref;
  if (typeof raw.search === 'string') persisted.search = raw.search.slice(0, 200);
  if (raw.selected && typeof raw.selected === 'object' && !Array.isArray(raw.selected)) {
    for (const [key, value] of Object.entries(raw.selected)) {
      if (TABS.has(key) && typeof value === 'string' && value.length <= 600) persisted.selected[key] = value;
    }
  }
  if (raw.collapsed && typeof raw.collapsed === 'object' && !Array.isArray(raw.collapsed)) {
    for (const [key, value] of Object.entries(raw.collapsed)) {
      if (typeof value === 'boolean' && key.length <= 200) persisted.collapsed[key] = value;
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'splitWidth')) {
    persisted.splitWidth = clampListWidth(raw.splitWidth);
  }
  if (DIFF_LAYOUTS.has(raw.diffLayout)) persisted.diffLayout = raw.diffLayout;
  if (CHANGES_VIEWS.has(raw.changesView)) persisted.changesView = raw.changesView;
  if (persisted.scope !== 'ref') persisted.ref = null;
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

export function initPersistence() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveState({ immediate: true });
  });
  window.addEventListener('pagehide', () => saveState({ immediate: true }));
}

export function isCollapsed(key) {
  return persisted.collapsed[key] === true;
}

export function toggleCollapsed(key) {
  if (persisted.collapsed[key]) delete persisted.collapsed[key];
  else persisted.collapsed[key] = true;
  saveState();
  return isCollapsed(key);
}

export function setCollapsed(key, value) {
  const next = value === true;
  const changed = isCollapsed(key) !== next;
  if (changed) {
    if (next) persisted.collapsed[key] = true;
    else delete persisted.collapsed[key];
    saveState();
  }
  return isCollapsed(key);
}

export function getSelected(view) {
  return persisted.selected[view] ?? null;
}

export function setSelected(view, id) {
  if (id == null) delete persisted.selected[view];
  else persisted.selected[view] = String(id);
  saveState();
}

export function clearSelected(view) {
  setSelected(view, null);
}

export function getSplitWidth() {
  return clampListWidth(persisted.splitWidth);
}

export function setSplitWidth(width) {
  persisted.splitWidth = clampListWidth(width);
  saveState();
  return persisted.splitWidth;
}

export function getDiffLayout() {
  return DIFF_LAYOUTS.has(persisted.diffLayout) ? persisted.diffLayout : 'unified';
}

export function setDiffLayout(value) {
  persisted.diffLayout = DIFF_LAYOUTS.has(value) ? value : 'unified';
  saveState();
  return persisted.diffLayout;
}

export function getChangesView() {
  return CHANGES_VIEWS.has(persisted.changesView) ? persisted.changesView : 'list';
}

export function setChangesView(value) {
  persisted.changesView = CHANGES_VIEWS.has(value) ? value : 'list';
  saveState();
  return persisted.changesView;
}
