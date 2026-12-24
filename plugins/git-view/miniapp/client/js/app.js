// 应用启动与编排：会话 → 概览 → 视图 → 实时事件。
import { getJson, openEvents, postJson } from './api.js';
import { h, mount } from './dom.js';
import { icon } from './icons.js';
import { describeError, operationLabel, syncLabel } from './format.js';
import {
  initPersistence,
  loadState,
  persisted,
  saveState,
  getSplitWidth,
  setSplitWidth,
  LIST_WIDTH_DEFAULT,
  LIST_WIDTH_MIN,
  LIST_WIDTH_MAX,
} from './state.js';
import { createChangesView } from './views/changes.js';
import { createGraphView } from './views/graph.js';
import { createBranchesView } from './views/branches.js';
import { createStashesView } from './views/stashes.js';

const TABS = ['changes', 'graph', 'branches', 'stashes'];

const els = {
  boot: document.getElementById('boot'),
  fatal: document.getElementById('fatal'),
  app: document.getElementById('app'),
  repoName: document.getElementById('repo-name'),
  readonlyPill: document.getElementById('readonly-pill'),
  githubBtn: document.getElementById('github-btn'),
  liveBadge: document.getElementById('live-badge'),
  liveLabel: document.getElementById('live-label'),
  refreshBtn: document.getElementById('refresh-btn'),
  branchPill: document.getElementById('branch-pill'),
  syncText: document.getElementById('sync-text'),
  opPill: document.getElementById('op-pill'),
  tabs: document.getElementById('tabs'),
  panelsWrap: document.getElementById('panels'),
  toast: document.getElementById('toast'),
  countChanges: document.getElementById('count-changes'),
  countStashes: document.getElementById('count-stashes'),
  tabButtons: Object.fromEntries(TABS.map((tab) => [tab, document.getElementById(`tab-${tab}`)])),
  panels: Object.fromEntries(TABS.map((tab) => [tab, document.getElementById(`panel-${tab}`)])),
};

let sessionId = null;
let events = null;
let activeTab = 'changes';
let refreshTimer = null;
let spinTimer = null;
let refreshing = null;
let refreshQueued = false;
let dirtyWhileHidden = false;
let toastTimer = null;
let overviewToken = 0;
let openingRemote = false;
const views = {};

// ---------- 主题与宽度 ----------
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  document.documentElement.dataset.theme = darkQuery.matches ? 'dark' : 'light';
}
applyTheme();
darkQuery.addEventListener?.('change', applyTheme);

const wideQuery = window.matchMedia('(min-width: 740px)');
function applyWidth() {
  const wide = wideQuery.matches;
  document.documentElement.classList.toggle('is-wide', wide);
  document.documentElement.classList.toggle('is-narrow', !wide);
  applyListWidth();
}
applyWidth();
wideQuery.addEventListener?.('change', () => applyWidth());
window.addEventListener('resize', () => applyListWidth());

// ---------- 轻提示 ----------
function toast(message) {
  if (!message) return;
  els.toast.textContent = message;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2000);
}

// ---------- 实时状态 ----------
const LIVE_TEXT = { connecting: '连接中', connected: '实时', disconnected: '已断开' };
const LIVE_TITLE = {
  connecting: '正在连接实时更新',
  connected: '已连接：仓库变化会自动刷新',
  disconnected: '实时连接已断开，正在重连；仍可手动刷新',
};

function setLive(status) {
  els.liveBadge.dataset.status = status;
  els.liveLabel.textContent = LIVE_TEXT[status] ?? status;
  els.liveBadge.title = LIVE_TITLE[status] ?? '';
}

// ---------- 启动 ----------
function showBoot(text) {
  els.fatal.hidden = true;
  els.app.hidden = true;
  els.boot.hidden = false;
  mount(els.boot, [h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { text })]);
}

function renderFatal(error) {
  const { title, message } = describeError(error);
  els.boot.hidden = true;
  els.app.hidden = true;
  els.fatal.hidden = false;
  mount(
    els.fatal,
    h('div', { class: 'fatal-inner' }, [
      icon('warning', { size: 26, className: 'fatal-icon' }),
      h('h2', { class: 'fatal-title', text: title }),
      h('p', { class: 'fatal-desc', text: message }),
      h('p', { class: 'fatal-hint', text: '如果刚在宿主中授权，点“重试”重新连接；也可在插件详情中检查“会话读取”权限。' }),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => window.location.reload() }, [
        icon('refresh', { size: 13 }),
        '重试',
      ]),
    ]),
  );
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
  showBoot('正在连接宿主会话…');
  const sessionApi = window.miniapp?.session;
  if (!sessionApi || typeof sessionApi.get !== 'function') {
    renderFatal({ code: 'no_session_api' });
    return;
  }

  let nextSession;
  try {
    nextSession = await sessionApi.get();
  } catch (error) {
    renderFatal({ code: 'session_unavailable', reason: mapSessionReason(error) });
    return;
  }

  if (!nextSession || !nextSession.sessionId) {
    renderFatal({ code: 'no_session' });
    return;
  }

  sessionId = nextSession.sessionId;
  await startApp();
}

async function startApp() {
  els.boot.hidden = true;
  els.fatal.hidden = true;
  els.app.hidden = false;

  createViews();
  setupSplitResizers();
  bindTabs();
  setLive('connecting');

  const ok = await loadOverview({ fatal: true });
  if (!ok) return;

  activateTab(persisted.tab);
  startEvents();
}

// ---------- 视图与标签页 ----------
function createViews() {
  if (views.changes) return;
  const deps = { getSessionId: () => sessionId, toast, openGraphRef };
  views.changes = createChangesView(deps);
  views.graph = createGraphView(deps);
  views.branches = createBranchesView(deps);
  views.stashes = createStashesView(deps);
  for (const tab of TABS) views[tab].mount(els.panels[tab]);
}

function bindTabs() {
  for (const tab of TABS) {
    els.tabButtons[tab].addEventListener('click', () => activateTab(tab));
  }
  els.tabs.addEventListener('keydown', (event) => {
    const index = TABS.indexOf(activeTab);
    let next = null;
    if (event.key === 'ArrowRight') next = TABS[(index + 1) % TABS.length];
    else if (event.key === 'ArrowLeft') next = TABS[(index - 1 + TABS.length) % TABS.length];
    else if (event.key === 'Home') next = TABS[0];
    else if (event.key === 'End') next = TABS[TABS.length - 1];
    if (!next) return;
    event.preventDefault();
    activateTab(next);
    els.tabButtons[next].focus();
  });
}

function activateTab(tab, { load = true } = {}) {
  if (!TABS.includes(tab)) tab = 'changes';
  activeTab = tab;
  persisted.tab = tab;
  saveState();
  for (const id of TABS) {
    const selected = id === tab;
    els.tabButtons[id].setAttribute('aria-selected', String(selected));
    els.tabButtons[id].tabIndex = selected ? 0 : -1;
    els.panels[id].hidden = !selected;
  }
  if (load) void views[tab]?.ensureLoaded?.();
}

function openGraphRef(refName) {
  activateTab('graph', { load: false });
  views.graph?.setScopeRef(refName);
}

// ---------- 概览与头部 ----------
async function loadOverview({ fatal = false } = {}) {
  const token = ++overviewToken;
  try {
    const body = await getJson('/api/overview', { sessionId });
    if (token !== overviewToken) return false;
    renderHeader(body);
    updateCounts(body.counts);
    return true;
  } catch (error) {
    if (token !== overviewToken) return false;
    if (fatal) renderFatal(error);
    else toast(describeError(error).title);
    return false;
  }
}

function branchText(head) {
  if (head.branch) return head.branch;
  if (head.detached) return `游离 HEAD ${head.shortHash ?? ''}`.trim();
  if (head.unborn) return '未出生分支';
  return '未知分支';
}

function renderHeader(body) {
  const repo = body.repo ?? {};
  els.repoName.textContent = repo.name || 'git 视图';
  els.repoName.title = repo.root || '';
  document.title = `${repo.name || 'git 视图'} · git 视图`;

  const head = body.head ?? {};
  const branch = branchText(head);
  mount(els.branchPill, [
    icon(head.detached ? 'detached' : head.unborn ? 'commit' : 'branch', { size: 11 }),
    h('span', { text: branch }),
  ]);
  els.branchPill.hidden = false;
  els.branchPill.title = branch;

  const sync = syncLabel(head);
  els.syncText.hidden = !sync;
  if (sync) {
    els.syncText.textContent = sync;
    els.syncText.title = head.upstream ? `上游 ${head.upstream}` : '';
  } else {
    els.syncText.textContent = '';
    els.syncText.title = '';
  }

  const label = operationLabel(body.state?.operation);
  els.opPill.hidden = !label;
  if (label) {
    mount(els.opPill, [icon('warning', { size: 11 }), h('span', { text: label })]);
    els.opPill.title = body.state?.detail || label;
  }

  const remoteUrl = typeof body.remoteWebUrl === 'string' && body.remoteWebUrl ? body.remoteWebUrl : null;
  if (remoteUrl) {
    els.githubBtn.href = remoteUrl;
    els.githubBtn.hidden = false;
    els.githubBtn.title = `用系统默认浏览器打开远程仓库：${remoteUrl}`;
    els.githubBtn.setAttribute('aria-label', '用系统默认浏览器打开远程仓库');
  } else {
    els.githubBtn.removeAttribute('href');
    els.githubBtn.hidden = true;
    els.githubBtn.removeAttribute('title');
    els.githubBtn.setAttribute('aria-label', '用系统默认浏览器打开远程仓库');
  }
}

// ---------- 用系统默认浏览器打开远程仓库 ----------
async function openRemoteInBrowser(url) {
  try {
    await postJson('/api/open-remote', { sessionId });
    toast('已在系统默认浏览器打开远程仓库');
  } catch {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
      }
    } catch {
      copied = false;
    }
    toast(copied ? '未能用系统浏览器打开，已复制仓库地址' : '未能用系统浏览器打开，请手动复制链接');
  }
}

function onGithubActivate(event) {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const url = els.githubBtn.getAttribute('href');
  if (!url) return;
  event.preventDefault();
  if (openingRemote) return;
  openingRemote = true;
  void openRemoteInBrowser(url).finally(() => {
    openingRemote = false;
  });
}

function setTabCount(el, value) {
  const count = Number(value) || 0;
  el.hidden = count <= 0;
  el.textContent = count > 99 ? '99+' : String(count);
}

function updateCounts(counts) {
  setTabCount(els.countChanges, counts?.changesTotal);
  setTabCount(els.countStashes, counts?.stashes);
}

// ---------- 刷新 ----------
function spinRefresh() {
  els.refreshBtn.classList.add('is-spinning');
  clearTimeout(spinTimer);
  spinTimer = setTimeout(() => els.refreshBtn.classList.remove('is-spinning'), 700);
}

async function runRefresh() {
  await Promise.allSettled([loadOverview(), views[activeTab]?.refresh()]);
}

function refreshAll({ spin = false } = {}) {
  if (spin) spinRefresh();
  if (refreshing) {
    refreshQueued = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        refreshQueued = false;
        await runRefresh();
      } while (refreshQueued);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// ---------- 实时事件 ----------
function startEvents() {
  events?.close();
  events = openEvents(sessionId, {
    onStatus: setLive,
    onReady: () => setLive('connected'),
    onRepoChanged: () => {
      if (document.visibilityState === 'hidden') {
        dirtyWhileHidden = true;
        return;
      }
      scheduleRefresh();
    },
  });
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (document.visibilityState === 'hidden') {
      dirtyWhileHidden = true;
      return;
    }
    void refreshAll();
  }, 400);
}

// ---------- 列表宽度 / 分隔条 ----------
const DETAIL_MIN = 320;

function visibleSplit() {
  for (const tab of TABS) {
    const panel = els.panels[tab];
    if (!panel || panel.hidden) continue;
    const split = panel.querySelector('.split');
    if (split) return split;
  }
  return els.panels[activeTab]?.querySelector('.split') ?? null;
}

function maxListWidth() {
  const split = visibleSplit();
  const width = split?.getBoundingClientRect().width ?? els.panelsWrap.getBoundingClientRect().width ?? 0;
  if (width <= 0) return LIST_WIDTH_MAX;
  return Math.max(LIST_WIDTH_MIN, Math.floor(width - DETAIL_MIN));
}

function effectiveListWidth(preferred = getSplitWidth()) {
  return Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.min(preferred, maxListWidth())));
}

function applyListWidth(preferred = getSplitWidth()) {
  const width = effectiveListWidth(preferred);
  document.documentElement.style.setProperty('--gi-list-width', width + 'px');
  const max = maxListWidth();
  for (const resizer of document.querySelectorAll('.split-resizer')) {
    resizer.setAttribute('aria-valuemin', String(LIST_WIDTH_MIN));
    resizer.setAttribute('aria-valuemax', String(Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, max))));
    resizer.setAttribute('aria-valuenow', String(width));
  }
  return width;
}

function setupSplitResizers() {
  for (const tab of TABS) {
    const split = els.panels[tab]?.querySelector('.split');
    if (!split || split.querySelector('.split-resizer')) continue;
    const resizer = h('div', {
      class: 'split-resizer',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': '调整左侧列表宽度',
      title: '拖动调整列表宽度，双击恢复默认',
      tabindex: '0',
      'aria-valuemin': String(LIST_WIDTH_MIN),
      'aria-valuemax': String(LIST_WIDTH_MAX),
      'aria-valuenow': String(getSplitWidth()),
    });
    split.append(resizer);
    bindResizer(split, resizer);
  }
  applyListWidth();
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => applyListWidth());
    ro.observe(els.panelsWrap);
  }
}

function bindResizer(split, resizer) {
  let pointerId = null;

  function stopResize() {
    if (pointerId == null) return;
    pointerId = null;
    resizer.classList.remove('is-dragging');
    document.documentElement.classList.remove('is-resizing');
  }

  resizer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    pointerId = event.pointerId;
    resizer.setPointerCapture?.(event.pointerId);
    resizer.classList.add('is-dragging');
    document.documentElement.classList.add('is-resizing');
    const rect = split.getBoundingClientRect();
    const width = Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.round(event.clientX - rect.left)));
    applyListWidth(width);
  });

  resizer.addEventListener('pointermove', (event) => {
    if (pointerId == null || event.pointerId !== pointerId) return;
    const rect = split.getBoundingClientRect();
    const width = Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.round(event.clientX - rect.left)));
    applyListWidth(width);
  });

  resizer.addEventListener('pointerup', (event) => {
    if (pointerId == null || event.pointerId !== pointerId) return;
    const rect = split.getBoundingClientRect();
    const width = Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.round(event.clientX - rect.left)));
    setSplitWidth(width);
    applyListWidth(width);
    stopResize();
  });

  resizer.addEventListener('pointercancel', () => {
    stopResize();
    applyListWidth();
  });

  resizer.addEventListener('lostpointercapture', () => {
    if (pointerId == null) return;
    stopResize();
    applyListWidth();
  });

  resizer.addEventListener('keydown', (event) => {
    let next = null;
    const current = getSplitWidth();
    const max = Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, maxListWidth()));
    if (event.key === 'ArrowLeft') next = current - (event.shiftKey ? 64 : 16);
    else if (event.key === 'ArrowRight') next = current + (event.shiftKey ? 64 : 16);
    else if (event.key === 'Home') next = LIST_WIDTH_MIN;
    else if (event.key === 'End') next = max;
    else return;
    event.preventDefault();
    const clamped = Math.min(max, Math.max(LIST_WIDTH_MIN, Math.round(next)));
    setSplitWidth(clamped);
    applyListWidth(clamped);
  });

  resizer.addEventListener('dblclick', (event) => {
    event.preventDefault();
    setSplitWidth(LIST_WIDTH_DEFAULT);
    applyListWidth(LIST_WIDTH_DEFAULT);
  });
}

// ---------- 初始化 ----------
mount(els.readonlyPill, [icon('lock', { size: 11 }), h('span', { text: '只读' })]);
els.githubBtn.append(icon('github', { size: 14 }));
els.githubBtn.addEventListener('click', onGithubActivate);
els.githubBtn.addEventListener('auxclick', onGithubActivate);
els.refreshBtn.append(icon('refresh', { size: 14 }));
els.refreshBtn.addEventListener('click', () => {
  void refreshAll({ spin: true });
});

window.addEventListener('pagehide', () => {
  events?.close();
  events = null;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!events && sessionId) startEvents();
  if (dirtyWhileHidden) {
    dirtyWhileHidden = false;
    void refreshAll();
  }
});

loadState();
initPersistence();
void boot();
