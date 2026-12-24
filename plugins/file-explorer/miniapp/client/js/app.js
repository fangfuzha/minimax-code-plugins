// 应用启动与编排：宿主会话 → 工作区 → 文件树/搜索/编辑区 → 实时事件。
import { fetchWorkspace, openEvents } from './api.js';
import { h, mount } from './dom.js';
import { errorInfo, formatBytes } from './format.js';
import { getLocale, plural, setLocale, t } from './i18n.js';
import { icon } from './icons.js';
import { MAX_CHANGED_PATHS, parseChangedPayload } from './refresh.js';
import { initScrollbars, refreshScrollbars } from './scrollbar.js';
import { bindPaneResizer, clampExplorerWidth, defaultExplorerWidth, explorerWidthBounds } from './splitter.js';
import { initPersistence, loadState, persisted, saveState } from './state.js';
import { createEditorView } from './views/editor.js';
import { createExplorerView } from './views/explorer.js';
import { createSearchView } from './views/search.js';

const $ = (id) => document.getElementById(id);
const els = {
  boot: $('boot'),
  fatal: $('fatal'),
  app: $('app'),
  workspaceIcon: $('workspace-icon'),
  workspaceName: $('workspace-name'),
  readonlyPill: $('readonly-pill'),
  liveBadge: $('live-badge'),
  refreshBtn: $('refresh-btn'),
  main: $('main'),
  explorerPane: $('explorer-pane'),
  editorPane: $('editor-pane'),
  resizer: $('pane-resizer'),
  listHost: $('list-host'),
  searchForm: $('search-form'),
  statusBar: $('status-bar'),
  toast: $('toast'),
};

let sessionId = null;
let workspace = null;
let activePath = null;
let fileMeta = null;
let events = null;
let refreshTimer = null;
let toastTimer = null;
let liveStatus = 'connecting';
let refreshing = false;
let connectedOnce = false;
let disconnectedSinceReady = false;
let explorer = null;
let searchView = null;
let editor = null;
let fatalState = null;
let resizerController = null;
let resizeObserver = null;
let layoutFrame = 0;
let scrollFrame = 0;
let refreshQueued = null;
const searchState = { query: '', mode: 'name', caseSensitive: false };
const SSE_DEBOUNCE = 180;
const pendingChanges = { full: false, paths: new Set() };

// ---------- 主题与语言 ----------
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const wideQuery = window.matchMedia('(min-width: 760px)');
const hostUi = window.miniapp?.host?.ui;
let explicitTheme = null;
let hostDisposer = null;

function resolveTheme() {
  return explicitTheme ?? (darkQuery.matches ? 'dark' : 'light');
}

function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme();
}

function normalizeLang(value) {
  return String(value ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function applyLanguage(value) {
  const lang = normalizeLang(value);
  const changed = lang !== getLocale();
  setLocale(lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = workspace ? `${workspace.name} · ${t('app.title')}` : t('app.title');
  if (changed) afterLanguageChange();
}

function afterLanguageChange() {
  document.title = workspace ? `${workspace.name} · ${t('app.title')}` : t('app.title');
  renderHeader();
  setLive(liveStatus);
  renderStatus();
  renderSearchForm();
  syncResizerAria();
  explorer?.refreshText();
  searchView?.refreshText();
  editor?.refreshText();
  if (!els.boot.hidden) showBoot();
  if (fatalState && !els.fatal.hidden) renderFatal(fatalState);
}

function applyHostUi(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  explicitTheme = snapshot.theme === 'light' || snapshot.theme === 'dark' ? snapshot.theme : null;
  applyTheme();
  applyLanguage(snapshot.language ?? navigator.language);
}

function normalizeDisposer(disposable) {
  if (typeof disposable === 'function') return disposable;
  if (disposable && typeof disposable.dispose === 'function') {
    return () => disposable.dispose();
  }
  return null;
}

function setupHostUi() {
  applyTheme();
  if (hostUi && typeof hostUi.getState === 'function') {
    let stateResult = null;
    try {
      // Host API: getState() returns a Promise of { theme, language } (older hosts may return it directly).
      stateResult = hostUi.getState();
    } catch (error) {
      console.debug('host.ui.getState failed', error?.code ?? '');
    }
    Promise.resolve(stateResult)
      .then((snapshot) => {
        if (snapshot && typeof snapshot === 'object') applyHostUi(snapshot);
        else applyLanguage(navigator.language);
      })
      .catch((error) => {
        console.debug('host.ui.getState failed', error?.code ?? '');
        applyLanguage(navigator.language);
      });
    try {
      const disposable = hostUi.subscribe?.(
        (next) => applyHostUi(next),
        { onError: (hostError) => console.debug('host.ui error', hostError?.code ?? '') },
      );
      // Disposable ({ dispose() }) on current hosts; older hosts may return a function.
      hostDisposer = normalizeDisposer(disposable);
    } catch (error) {
      console.debug('host.ui.subscribe failed', error?.code ?? '');
    }
  } else {
    applyLanguage(navigator.language);
  }
  darkQuery.addEventListener?.('change', () => {
    if (!explicitTheme) applyTheme();
  });
}

// ---------- 布局与左侧栏宽度 ----------
function isWide() {
  return wideQuery.matches;
}

function setPane(pane) {
  els.app.dataset.pane = pane === 'editor' ? 'editor' : 'explorer';
}

function mainWidth() {
  const rect = els.main?.getBoundingClientRect();
  const width = rect?.width ?? 0;
  if (Number.isFinite(width) && width > 0) return width;
  const fallback = els.main?.clientWidth ?? 0;
  if (fallback > 0) return fallback;
  return window.innerWidth || 0;
}

function applyExplorerVar(width) {
  if (width == null || !Number.isFinite(width)) {
    els.app.style.removeProperty('--explorer-width');
  } else {
    els.app.style.setProperty('--explorer-width', Math.round(width) + 'px');
  }
}

function currentExplorerWidth() {
  const main = mainWidth();
  if (persisted.paneWidth != null) return clampExplorerWidth(persisted.paneWidth, main);
  const rect = els.explorerPane?.getBoundingClientRect();
  if (isWide() && rect && rect.width > 0) return Math.round(rect.width);
  return clampExplorerWidth(defaultExplorerWidth(main), main);
}

function updateResizerAria(width, bounds) {
  if (!els.resizer) return;
  els.resizer.setAttribute('aria-valuemin', String(bounds.min));
  els.resizer.setAttribute('aria-valuemax', String(bounds.max));
  els.resizer.setAttribute('aria-valuenow', String(width));
  els.resizer.setAttribute('aria-valuetext', t('layout.explorerWidthValue', { width }));
  els.resizer.setAttribute('aria-label', t('layout.resizerLabel'));
  els.resizer.title = t('layout.resizerHint');
}

function syncResizerAria() {
  if (!els.resizer) return;
  const main = mainWidth();
  const bounds = explorerWidthBounds(main);
  const preferred = persisted.paneWidth;
  const now = preferred != null
    ? clampExplorerWidth(preferred, main)
    : clampExplorerWidth(defaultExplorerWidth(main), main);
  updateResizerAria(now, bounds);
}

function syncExplorerWidth() {
  const main = mainWidth();
  if (persisted.paneWidth != null) {
    applyExplorerVar(clampExplorerWidth(persisted.paneWidth, main));
  } else {
    applyExplorerVar(null);
  }
  syncResizerAria();
}

function scheduleLayoutSync() {
  if (layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    if (els.resizer?.classList.contains('is-resizing')) return;
    syncExplorerWidth();
    refreshScrollbars();
  });
}

function scheduleScrollbarRefresh() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    refreshScrollbars();
  });
}

function previewExplorerWidth(width) {
  const main = mainWidth();
  const bounds = explorerWidthBounds(main);
  const now = clampExplorerWidth(width, main);
  applyExplorerVar(now);
  updateResizerAria(now, bounds);
  scheduleScrollbarRefresh();
}

function commitExplorerWidth(width) {
  const main = mainWidth();
  const now = clampExplorerWidth(width, main);
  persisted.paneWidth = now;
  saveState({ immediate: true });
  applyExplorerVar(now);
  updateResizerAria(now, explorerWidthBounds(main));
  refreshScrollbars();
}

function resetExplorerWidth() {
  persisted.paneWidth = null;
  saveState({ immediate: true });
  applyExplorerVar(null);
  syncResizerAria();
  refreshScrollbars();
  toast(t('layout.explorerWidthReset'));
}

function bindLayoutObservers() {
  if (!resizerController && els.resizer) {
    resizerController = bindPaneResizer(els.resizer, {
      getMainWidth: mainWidth,
      getCurrentWidth: currentExplorerWidth,
      canInteract: () => isWide(),
      onPreview: previewExplorerWidth,
      onCommit: commitExplorerWidth,
      onReset: resetExplorerWidth,
    });
  }
  if (!resizeObserver && typeof ResizeObserver === 'function' && els.main) {
    resizeObserver = new ResizeObserver(() => scheduleLayoutSync());
    resizeObserver.observe(els.main);
  }
}

function applyLayout() {
  const wide = wideQuery.matches;
  els.app.classList.toggle('is-wide', wide);
  els.app.classList.toggle('is-narrow', !wide);
  if (els.resizer) {
    els.resizer.tabIndex = wide ? 0 : -1;
    if (!wide && document.activeElement === els.resizer) els.resizer.blur();
  }
  if (!wide) setPane(activePath ? 'editor' : 'explorer');
  bindLayoutObservers();
  syncExplorerWidth();
}

wideQuery.addEventListener?.('change', applyLayout);
window.addEventListener('resize', scheduleLayoutSync);

// ---------- 轻提示 ----------
function toast(message) {
  if (!message) return;
  els.toast.textContent = message;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2400);
}

// ---------- 实时状态 ----------
function setLive(status) {
  liveStatus = status;
  els.liveBadge.dataset.status = status;
  els.liveBadge.title = t(`live.title.${status}`);
  mount(els.liveBadge, [
    h('span', { class: 'live-dot', 'aria-hidden': 'true' }),
    h('span', { text: t(`live.${status}`) }),
  ]);
}

// ---------- 头部与状态栏 ----------
function renderHeader() {
  const name = workspace?.name ?? t('app.workspaceFallback');
  mount(els.workspaceIcon, icon('folder', { size: 15 }));
  els.workspaceName.textContent = name;
  els.workspaceName.title = name;
  mount(els.readonlyPill, [icon('lock', { size: 11 }), h('span', { class: 'pill-text', text: t('common.readOnly') })]);
  els.readonlyPill.title = t('common.readOnly');
  mount(els.refreshBtn, icon('refresh', { size: 14 }));
  els.refreshBtn.setAttribute('aria-label', t('common.refresh'));
  els.refreshBtn.title = t('common.refresh');
}

function separator() {
  return h('span', { class: 'status-sep', 'aria-hidden': 'true', text: '·' });
}

function renderStatus() {
  const parts = [];
  if (fileMeta) {
    parts.push(h('span', { class: 'status-item status-path', text: fileMeta.path, title: fileMeta.path }));
    if (fileMeta.encoding) parts.push(separator(), h('span', { class: 'status-item', text: fileMeta.encoding }));
    if (Number.isFinite(fileMeta.lineCount)) parts.push(separator(), h('span', { class: 'status-item tabular', text: plural('status.lines', fileMeta.lineCount) }));
    if (Number.isFinite(fileMeta.size)) parts.push(separator(), h('span', { class: 'status-item tabular', text: formatBytes(fileMeta.size) }));
    parts.push(separator(), h('span', { class: 'status-item', text: t('common.readOnly') }));
  } else {
    parts.push(h('span', { class: 'status-item', text: workspace?.name ?? t('app.workspaceFallback') }));
    parts.push(separator(), h('span', { class: 'status-item', text: t('status.readOnlyMode') }));
    parts.push(separator(), h('span', { class: 'status-item', text: t('status.liveUpdates') }));
  }
  mount(els.statusBar, parts);
}

// ---------- 启动与致命错误 ----------
function showBoot() {
  els.fatal.hidden = true;
  els.app.hidden = true;
  els.boot.hidden = false;
  mount(els.boot, [h('span', { class: 'spinner' }), h('span', { text: t('boot.connecting') })]);
}

function renderFatal(error) {
  fatalState = error;
  const info = errorInfo(error);
  els.boot.hidden = true;
  els.app.hidden = true;
  els.fatal.hidden = false;
  mount(els.fatal, h('div', { class: 'fatal-inner' }, [
    icon('warning', { size: 26, className: 'fatal-icon' }),
    h('h2', { class: 'fatal-title', text: info.title }),
    h('p', { class: 'fatal-desc', text: info.message }),
    h('p', { class: 'fatal-hint', text: t('fatal.hint') }),
    h('button', { type: 'button', class: 'btn btn-primary', onclick: () => window.location.reload() }, [
      icon('refresh', { size: 13 }),
      t('common.reload'),
    ]),
  ]));
}

function mapSessionReason(error) {
  const raw = `${error?.code ?? ''} ${error?.message ?? ''}`.toUpperCase();
  if (raw.includes('APPROVAL_REQUIRED')) return 'APPROVAL_REQUIRED';
  if (raw.includes('NOT_PERMITTED')) return 'NOT_PERMITTED';
  if (raw.includes('PERMISSION_DENIED')) return 'PERMISSION_DENIED';
  if (raw.includes('NOT_FOUND')) return 'session_not_found';
  return 'unknown';
}

async function boot() {
  showBoot();
  const sessionApi = window.miniapp?.session;
  if (!sessionApi || typeof sessionApi.get !== 'function') {
    renderFatal({ code: 'no_session_api' });
    return;
  }
  let current = null;
  try {
    current = await sessionApi.get();
  } catch (error) {
    renderFatal({ code: 'session_unavailable', reason: mapSessionReason(error) });
    return;
  }
  if (!current || !current.sessionId) {
    renderFatal({ code: 'no_session' });
    return;
  }
  sessionId = current.sessionId;
  await startApp();
}

async function startApp() {
  els.boot.hidden = true;
  els.fatal.hidden = true;
  els.app.hidden = false;
  applyLayout();
  renderHeader();
  setLive('connecting');
  renderStatus();
  createViews();
  applySearchVisibility();

  try {
    const body = await fetchWorkspace(sessionId);
    workspace = body.workspace ?? null;
  } catch (error) {
    renderFatal(error);
    return;
  }

  renderHeader();
  document.title = `${workspace?.name ?? t('app.workspaceFallback')} · ${t('app.title')}`;
  renderStatus();

  searchState.query = persisted.query;
  searchState.mode = persisted.searchMode;
  searchState.caseSensitive = persisted.caseSensitive;
  searchInput.value = persisted.query;
  renderSearchForm();
  applySearchVisibility();
  if (searchState.query.trim()) {
    searchView.update({ ...searchState }, { immediate: true });
  }

  await explorer.loadRoot();

  if (persisted.activePath) {
    const result = await openFile(persisted.activePath);
    if (result?.code === 'not_found') {
      editor?.clear();
      setPane('explorer');
    }
  }
  if (!activePath) setPane('explorer');

  startEvents();
  refreshScrollbars();
}

// ---------- 视图 ----------
function createViews() {
  if (explorer) return;
  explorer = createExplorerView({
    getSessionId: () => sessionId,
    onOpenFile: (path) => void openFile(path),
    onToast: toast,
  });
  searchView = createSearchView({
    getSessionId: () => sessionId,
    onOpenFile: (path, line) => void openFile(path, { line }),
  });
  els.listHost.append(explorer.element, searchView.element);
  editor = createEditorView({
    getSessionId: () => sessionId,
    onStatus: (meta) => {
      fileMeta = meta;
      renderStatus();
    },
    onToast: toast,
    onRefreshTree: () => void refreshAll({ manual: true }),
    onBack: () => goBack(),
    onOpenFile: (nextPath) => void openFile(nextPath),
  });
  els.editorPane.append(editor.element);
}

async function openFile(path, { line = null } = {}) {
  if (!path) return { ok: false };
  activePath = path;
  persisted.activePath = path;
  saveState();
  explorer?.setActivePath(path);
  if (!isWide()) setPane('editor');
  const result = await editor.open(path, { line });
  if (result?.ok === false && result.code === 'not_found') {
    activePath = null;
    persisted.activePath = null;
    saveState();
    explorer?.setActivePath(null);
    if (!isWide()) setPane('explorer');
  }
  return result;
}

function goBack() {
  setPane('explorer');
  if (searchState.query.trim()) {
    if (!searchView?.focus?.()) searchInput.focus();
  } else {
    explorer?.focus();
  }
}

// ---------- 搜索控件 ----------
const searchInput = h('input', {
  type: 'text',
  class: 'search-input',
  id: 'search-input',
  attrs: { inputmode: 'search', autocomplete: 'off', spellcheck: 'false' },
});
const clearBtn = h('button', { type: 'button', class: 'icon-btn search-clear', id: 'search-clear' }, [icon('close', { size: 12 })]);
const modeGroup = h('div', { class: 'segmented', attrs: { role: 'radiogroup' } });
const modeNameBtn = h('button', { type: 'button', dataset: { mode: 'name' }, attrs: { role: 'radio' } });
const modeContentBtn = h('button', { type: 'button', dataset: { mode: 'content' }, attrs: { role: 'radio' } });
const caseBtn = h('button', { type: 'button', class: 'case-btn', text: 'Aa' });

function buildSearchForm() {
  modeGroup.append(modeNameBtn, modeContentBtn);
  mount(els.searchForm, [
    h('div', { class: 'search-row' }, [
      h('div', { class: 'search-field' }, [
        h('span', { class: 'search-field-icon', 'aria-hidden': 'true' }, icon('search', { size: 13 })),
        searchInput,
        clearBtn,
      ]),
    ]),
    h('div', { class: 'search-tools' }, [modeGroup, caseBtn]),
  ]);
}

function modeButton(mode) {
  return mode === 'content' ? modeContentBtn : modeNameBtn;
}

function renderSearchForm() {
  els.searchForm.setAttribute('aria-label', t('search.label'));
  searchInput.setAttribute('aria-label', t('search.label'));
  searchInput.placeholder = t(searchState.mode === 'content' ? 'search.placeholder.content' : 'search.placeholder.name');
  searchInput.title = t(searchState.mode === 'content' ? 'search.shortcut.content' : 'search.shortcut.name');
  clearBtn.hidden = searchInput.value.length === 0;
  clearBtn.setAttribute('aria-label', t('common.clearSearch'));
  clearBtn.title = t('common.clearSearch');
  modeGroup.setAttribute('aria-label', t('search.modeLabel'));
  for (const mode of ['name', 'content']) {
    const btn = modeButton(mode);
    const checked = searchState.mode === mode;
    btn.textContent = t(`search.mode.${mode}`);
    btn.setAttribute('aria-checked', String(checked));
    btn.tabIndex = checked ? 0 : -1;
  }
  caseBtn.hidden = searchState.mode !== 'content';
  caseBtn.setAttribute('aria-pressed', String(searchState.caseSensitive));
  caseBtn.setAttribute('aria-label', t('search.caseSensitive'));
  caseBtn.title = t('search.caseSensitive');
}

function applySearchVisibility() {
  const active = searchState.query.trim().length > 0;
  explorer?.setVisible(!active);
  searchView?.setVisible(active);
}

function setSearchMode(mode, { focus = false, immediate = false } = {}) {
  if (mode !== 'name' && mode !== 'content') return;
  searchState.mode = mode;
  persisted.searchMode = mode;
  saveState();
  renderSearchForm();
  if (focus) modeButton(mode).focus();
  searchView?.update({ ...searchState }, { immediate: immediate || searchState.query.trim().length > 0 });
}

function clearSearch({ focus = false } = {}) {
  searchInput.value = '';
  searchState.query = '';
  persisted.query = '';
  saveState();
  renderSearchForm();
  applySearchVisibility();
  searchView?.update({ ...searchState });
  if (!isWide()) setPane('explorer');
  if (focus) searchInput.focus();
}

function focusSearch(mode) {
  setSearchMode(mode);
  if (!isWide()) setPane('explorer');
  searchInput.focus();
  searchInput.select();
}

function bindSearchEvents() {
  searchInput.addEventListener('input', () => {
    let value = searchInput.value;
    if (value.length > 200) {
      value = value.slice(0, 200);
      searchInput.value = value;
    }
    searchState.query = value;
    persisted.query = value;
    saveState();
    clearBtn.hidden = value.length === 0;
    applySearchVisibility();
    searchView?.update({ ...searchState });
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (searchInput.value) {
      event.preventDefault();
      clearSearch({ focus: true });
    } else {
      searchInput.blur();
    }
  });
  els.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    searchView?.update({ ...searchState }, { immediate: true });
  });
  clearBtn.addEventListener('click', () => clearSearch({ focus: true }));
  caseBtn.addEventListener('click', () => {
    searchState.caseSensitive = !searchState.caseSensitive;
    persisted.caseSensitive = searchState.caseSensitive;
    saveState();
    renderSearchForm();
    if (searchState.mode === 'content') searchView?.update({ ...searchState }, { immediate: true });
  });
  for (const mode of ['name', 'content']) {
    const btn = modeButton(mode);
    btn.addEventListener('click', () => setSearchMode(mode, { immediate: true }));
    btn.addEventListener('keydown', (event) => {
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const modes = ['name', 'content'];
      const index = modes.indexOf(searchState.mode);
      let next = index;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 1;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + modes.length) % modes.length;
      else next = (index + 1) % modes.length;
      setSearchMode(modes[next], { focus: true, immediate: true });
    });
  }
  document.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return;
    const key = String(event.key ?? '').toLowerCase();
    if (key === 'p' && !event.shiftKey) {
      event.preventDefault();
      focusSearch('name');
    } else if (key === 'f' && event.shiftKey) {
      event.preventDefault();
      focusSearch('content');
    }
  });
}

// ---------- 刷新 ----------
function queueChangedPayload(payload) {
  const parsed = parseChangedPayload(payload);
  if (parsed.full) {
    pendingChanges.full = true;
    pendingChanges.paths.clear();
    return;
  }
  if (pendingChanges.full) return;
  for (const path of parsed.paths) pendingChanges.paths.add(path);
  if (pendingChanges.paths.size > MAX_CHANGED_PATHS) {
    pendingChanges.full = true;
    pendingChanges.paths.clear();
  }
}

function takePendingChanges() {
  const full = pendingChanges.full || pendingChanges.paths.size === 0;
  const changedPaths = full ? [] : [...pendingChanges.paths];
  pendingChanges.full = false;
  pendingChanges.paths.clear();
  return { full, changedPaths };
}

function mergeQueuedRefresh({ manual = false, full = false, changedPaths = null } = {}) {
  if (!refreshQueued) refreshQueued = { full: false, paths: new Set(), manual: false };
  if (manual) refreshQueued.manual = true;
  if (full) {
    refreshQueued.full = true;
    refreshQueued.paths.clear();
    return;
  }
  if (refreshQueued.full) return;
  for (const path of changedPaths ?? []) refreshQueued.paths.add(path);
  if (refreshQueued.paths.size > MAX_CHANGED_PATHS) {
    refreshQueued.full = true;
    refreshQueued.paths.clear();
  }
}

function setManualRefreshBusy(busy) {
  els.refreshBtn.disabled = busy;
  els.refreshBtn.classList.toggle('is-spinning', busy);
}

async function refreshAll({ manual = false, full = false, changedPaths = null } = {}) {
  if (!sessionId) return;
  const wantsFull = manual || full || !Array.isArray(changedPaths) || changedPaths.length === 0;
  const options = wantsFull
    ? { full: true, changedPaths: null }
    : { full: false, changedPaths };
  if (refreshing) {
    mergeQueuedRefresh({ manual, full: options.full, changedPaths: options.changedPaths });
    if (manual) setManualRefreshBusy(true);
    return;
  }
  refreshing = true;
  if (manual) setManualRefreshBusy(true);
  try {
    const tasks = [Promise.resolve().then(() => explorer?.refreshAll(options))];
    if (activePath) tasks.push(Promise.resolve().then(() => editor?.refresh()));
    if (searchState.query.trim()) tasks.push(Promise.resolve().then(() => searchView?.refresh()));
    await Promise.all(tasks.map((task) => task.catch(() => {})));
  } finally {
    refreshing = false;
    if (manual) {
      setManualRefreshBusy(false);
      toast(t('toast.refreshed'));
    }
    refreshScrollbars();
    if (refreshQueued) {
      const queued = refreshQueued;
      refreshQueued = null;
      const queuedFull = queued.full || queued.paths.size === 0;
      void refreshAll({
        manual: queued.manual,
        full: queuedFull,
        changedPaths: queuedFull ? null : [...queued.paths],
      });
    }
  }
}

// ---------- 实时事件 ----------
function startEvents() {
  events?.close();
  events = openEvents(sessionId, {
    onStatus(status) {
      setLive(status);
      if (status === 'disconnected') disconnectedSinceReady = true;
    },
    onReady() {
      setLive('connected');
      if (connectedOnce && disconnectedSinceReady) scheduleRefresh(0, { full: true });
      connectedOnce = true;
      disconnectedSinceReady = false;
    },
    onWorkspaceChanged(payload) {
      queueChangedPayload(payload);
      scheduleRefresh();
    },
  });
}

function scheduleRefresh(delay = SSE_DEBOUNCE, { full = false } = {}) {
  if (full) {
    pendingChanges.full = true;
    pendingChanges.paths.clear();
  }
  if (delay <= 0) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    void refreshAll(takePendingChanges());
    return;
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshAll(takePendingChanges());
  }, delay);
}

// ---------- 初始化 ----------
els.refreshBtn.addEventListener('click', () => void refreshAll({ manual: true, full: true }));

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!events && sessionId) startEvents();
  else if (liveStatus === 'disconnected') scheduleRefresh(0, { full: true });
});

window.addEventListener('pagehide', () => {
  hostDisposer?.();
  hostDisposer = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  resizerController?.destroy();
  resizerController = null;
  if (layoutFrame) cancelAnimationFrame(layoutFrame);
  layoutFrame = 0;
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  events?.close();
  events = null;
});

loadState();
initPersistence();
initScrollbars();
buildSearchForm();
bindSearchEvents();
setupHostUi();
renderSearchForm();
applyLayout();
renderStatus();
void boot();
