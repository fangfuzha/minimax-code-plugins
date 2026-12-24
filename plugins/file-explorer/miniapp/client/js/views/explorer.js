// 文件树视图：懒加载目录、roving tabindex、完整键盘操作。
import { fetchTree } from '../api.js';
import { h, mount } from '../dom.js';
import { errorInfo } from '../format.js';
import { plural, t } from '../i18n.js';
import { fileIcon, icon } from '../icons.js';
import { LOAD_CONCURRENCY, changedParentDirs, normalizeChangedPaths, runConcurrent } from '../refresh.js';
import { persisted, saveState } from '../state.js';
import { refreshScrollbars } from '../scrollbar.js';

const MAX_EXPANDED = 200;
const EXPAND_RENDER_INTERVAL = 120;

function depthOf(path) {
  return path ? path.split('/').length : 0;
}

function parentOf(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function groupPathsByDepth(paths) {
  const sorted = [...paths].sort((a, b) => depthOf(a) - depthOf(b));
  const groups = [];
  for (const path of sorted) {
    const depth = depthOf(path);
    const last = groups[groups.length - 1];
    if (!last || last.depth !== depth) groups.push({ depth, paths: [path] });
    else last.paths.push(path);
  }
  return groups;
}

export function createExplorerView({ getSessionId, onOpenFile, onToast } = {}) {
  const el = h('div', { class: 'view view-explorer' });
  const headTitle = h('h2', { class: 'section-title', id: 'explorer-heading' });
  const toggleBtn = h('button', {
    type: 'button',
    class: 'icon-btn',
    dataset: { mode: 'expand' },
    disabled: true,
    onclick: () => onToggleAll(),
  }, [icon('expand', { size: 13 })]);
  const head = h('div', { class: 'section-head' }, [
    headTitle,
    h('div', { class: 'section-actions' }, [toggleBtn]),
  ]);
  const stateHost = h('div', { class: 'state-host' });
  const tree = h('div', { class: 'tree', id: 'explorer-tree', attrs: { role: 'tree' } });
  const scroll = h('div', { class: 'scroll-region', dataset: { scrollbar: '' } }, [tree, stateHost]);
  el.append(head, scroll);

  const dirs = new Map();
  const expanded = new Set();
  const rowEntries = new Map();
  let activePath = null;
  let focusedPath = null;
  let expandedRestored = false;
  let toggleMode = 'expand';
  let toggleDisabled = true;
  let renderedToggleMode = null;
  let renderedSignature = null;
  let expandToken = 0;

  function persistExpanded() {
    persisted.expanded = [...expanded].slice(0, MAX_EXPANDED);
    saveState();
  }

  function applyToggleState(mode, disabled) {
    toggleMode = mode;
    toggleDisabled = disabled;
    const label = t(mode === 'collapse' ? 'common.collapseAll' : 'common.expandAll');
    toggleBtn.dataset.mode = mode;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.title = label;
    toggleBtn.disabled = disabled;
    if (renderedToggleMode !== mode) {
      renderedToggleMode = mode;
      mount(toggleBtn, icon(mode === 'collapse' ? 'collapse' : 'expand', { size: 13 }));
    }
  }

  function renderHead(rows) {
    headTitle.textContent = t('explorer.title');
    tree.setAttribute('aria-label', t('explorer.treeLabel'));
    let dirCount = 0;
    let expandedCount = 0;
    for (const row of rows) {
      if (row.type !== 'entry' || row.entry.kind !== 'dir') continue;
      dirCount += 1;
      if (expanded.has(row.entry.path)) expandedCount += 1;
    }
    const mode = expandedCount > 0 ? 'collapse' : 'expand';
    applyToggleState(mode, mode === 'expand' && dirCount === 0);
  }

  function entryRow({ entry, level }) {
    const isDir = entry.kind === 'dir';
    const isExpanded = isDir && expanded.has(entry.path);
    const info = isDir ? dirs.get(entry.path) : null;
    const loading = isExpanded && info?.state === 'loading';
    const row = h('div', {
      class: 'tree-row',
      dataset: { path: entry.path, kind: entry.kind },
      attrs: {
        role: 'treeitem',
        'aria-level': String(level),
        title: entry.path,
        tabindex: '-1',
        ...(isDir ? { 'aria-expanded': String(isExpanded) } : { 'aria-selected': String(entry.path === activePath) }),
      },
      onclick: () => handleRowClick(entry, row),
    }, [
      h('span', { class: 'tree-twisty', 'aria-hidden': 'true' }, isDir
        ? (loading ? h('span', { class: 'spinner spinner-xs' }) : icon(isExpanded ? 'chevronDown' : 'chevronRight', { size: 12 }))
        : null),
      h('span', { class: 'tree-icon', 'aria-hidden': 'true' }, fileIcon(entry.name, entry.kind, isExpanded)),
      h('span', { class: 'tree-name', text: entry.name }),
    ]);
    row.style.setProperty('--depth', String(Math.max(0, level - 1)));
    return row;
  }

  function noteRow({ level, text, spinner, error, dirPath }) {
    const note = h('div', {
      class: `tree-note${error ? ' tree-note-error' : ''}`,
      attrs: error ? { role: 'alert' } : { role: 'status' },
    });
    note.style.setProperty('--depth', String(Math.max(0, level - 1)));
    if (spinner) note.append(h('span', { class: 'spinner spinner-xs' }));
    if (error) note.append(icon('warning', { size: 12 }));
    note.append(h('span', { text }));
    if (error) {
      note.append(h('button', {
        type: 'button',
        class: 'text-btn',
        onclick: () => void loadDir(dirPath, { force: true }),
      }, t('common.retry')));
    }
    return note;
  }

  function buildRows() {
    const rows = [];
    const walk = (dirPath, level) => {
      const dir = dirs.get(dirPath);
      if (!dir) return;
      if (dir.state === 'loading' && !dir.entries) {
        rows.push({ type: 'note', level, text: t('common.loading'), spinner: true });
        return;
      }
      if (dir.state === 'error' && !dir.entries) {
        rows.push({ type: 'note', level, text: errorInfo(dir.error).title, error: true, dirPath });
        return;
      }
      const entries = dir.entries ?? [];
      for (const entry of entries) {
        rows.push({ type: 'entry', entry, level });
        if (entry.kind === 'dir' && expanded.has(entry.path)) walk(entry.path, level + 1);
      }
      if (dirPath && expanded.has(dirPath) && entries.length === 0) {
        rows.push({ type: 'note', level: level + 1, text: t('explorer.emptyDir') });
      }
      if (dir.error && entries.length) {
        rows.push({ type: 'note', level: level + 1, text: errorInfo(dir.error).title, error: true, dirPath });
      }
      if (dir.truncated) {
        rows.push({ type: 'note', level: level + 1, text: plural('explorer.truncated', entries.length) });
      }
    };
    walk('', 1);
    return rows;
  }

  function applyRoving({ focus = false } = {}) {
    const rows = [...tree.querySelectorAll('.tree-row')];
    if (!rows.length) {
      focusedPath = null;
      return;
    }
    const target = rows.find((row) => row.dataset.path === focusedPath)
      ?? rows.find((row) => row.dataset.path === activePath)
      ?? rows[0];
    for (const row of rows) row.tabIndex = row === target ? 0 : -1;
    focusedPath = target.dataset.path;
    if (focus) target.focus({ preventScroll: true });
  }

  function rowSignature(rows, busy) {
    const parts = ['T', busy ? '1' : '0'];
    for (const row of rows) {
      if (row.type === 'entry') {
        const isDir = row.entry.kind === 'dir';
        const isExpanded = isDir && expanded.has(row.entry.path);
        const info = isDir ? dirs.get(row.entry.path) : null;
        const loading = isExpanded && info?.state === 'loading';
        parts.push('E', String(row.level), row.entry.kind, row.entry.path, row.entry.name,
          isExpanded ? '1' : '0', loading ? '1' : '0');
      } else {
        parts.push('N', String(row.level), row.spinner ? '1' : '0', row.error ? '1' : '0',
          row.text, row.dirPath ?? '');
      }
    }
    return parts.join('\u001f');
  }

  function render() {
    const root = dirs.get('');
    const rootLoaded = root?.state === 'loaded';
    const rootError = root?.state === 'error' && !root?.entries;
    const rootEmpty = rootLoaded && (root.entries?.length ?? 0) === 0;
    const showEmpty = rootEmpty;
    const busy = root?.state === 'loading';
    tree.setAttribute('aria-busy', String(busy));
    tree.hidden = rootError || showEmpty;
    stateHost.hidden = !rootError && !showEmpty;
    if (rootError) {
      const info = errorInfo(root.error);
      mount(stateHost, h('div', { class: 'state-block', attrs: { role: 'alert' } }, [
        h('span', { class: 'state-icon' }, icon('warning', { size: 22 })),
        h('p', { class: 'state-title', text: info.title }),
        h('p', { class: 'state-desc', text: info.message }),
        h('div', { class: 'state-actions' }, [
          h('button', { type: 'button', class: 'btn', onclick: () => void loadRoot() }, [icon('refresh', { size: 12 }), t('common.retry')]),
        ]),
      ]));
    } else if (showEmpty) {
      mount(stateHost, h('div', { class: 'state-block' }, [
        h('span', { class: 'state-icon' }, icon('folderOpen', { size: 22 })),
        h('p', { class: 'state-title', text: t('explorer.empty') }),
        h('p', { class: 'state-desc', text: t('explorer.emptyHint') }),
      ]));
    } else {
      mount(stateHost, []);
    }

    if (tree.hidden) {
      renderedSignature = null;
      rowEntries.clear();
      renderHead([]);
      refreshScrollbars();
      return;
    }
    const rows = buildRows();
    renderHead(rows);
    const signature = rowSignature(rows, busy);
    if (renderedSignature === signature) {
      refreshScrollbars();
      return;
    }
    const hadFocus = tree.contains(document.activeElement);
    const scrollTop = scroll.scrollTop;
    rowEntries.clear();
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      if (row.type === 'entry') {
        rowEntries.set(row.entry.path, row.entry);
        fragment.appendChild(entryRow(row));
      } else {
        fragment.appendChild(noteRow(row));
      }
    }
    mount(tree, fragment);
    applyRoving({ focus: hadFocus });
    scroll.scrollTop = scrollTop;
    renderedSignature = signature;
    refreshScrollbars();
  }

  async function loadDir(path, { force = false, silent = false } = {}) {
    const existing = dirs.get(path);
    if (existing?.state === 'loading') return;
    if (existing?.state === 'loaded' && !force && !existing.error) return;
    const keptEntries = existing?.entries ?? null;
    dirs.set(path, {
      state: keptEntries ? 'loaded' : 'loading',
      entries: keptEntries,
      truncated: existing?.truncated ?? false,
      error: null,
      refreshing: true,
    });
    if (!silent) render();
    try {
      const body = await fetchTree(getSessionId(), path);
      dirs.set(path, {
        state: 'loaded',
        entries: Array.isArray(body.entries) ? body.entries : [],
        truncated: Boolean(body.truncated),
        error: null,
        refreshing: false,
      });
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (keptEntries) {
        dirs.set(path, { state: 'loaded', entries: keptEntries, truncated: existing?.truncated ?? false, error, refreshing: false });
      } else {
        dirs.set(path, { state: 'error', entries: null, truncated: false, error, refreshing: false });
      }
      if (expanded.has(path) && (error?.code === 'not_found' || error?.code === 'not_a_directory')) {
        expanded.delete(path);
        if (!silent) persistExpanded();
      }
    }
    if (!silent) render();
  }

  function toggleDir(path) {
    const dir = dirs.get(path);
    if (expanded.has(path)) {
      if (dir?.state === 'error') {
        void loadDir(path, { force: true });
        return;
      }
      expanded.delete(path);
    } else {
      expanded.add(path);
      if (!dir || dir.state === 'idle' || dir.state === 'error') void loadDir(path);
    }
    persistExpanded();
    render();
  }

  function handleRowClick(entry, row) {
    focusedPath = entry.path;
    for (const item of tree.querySelectorAll('.tree-row')) item.tabIndex = item === row ? 0 : -1;
    row.focus({ preventScroll: true });
    if (entry.kind === 'dir') toggleDir(entry.path);
    else onOpenFile?.(entry.path);
  }

  function focusRow(row) {
    if (!row) return;
    focusedPath = row.dataset.path;
    for (const item of tree.querySelectorAll('.tree-row')) item.tabIndex = item === row ? 0 : -1;
    row.focus();
  }

  tree.addEventListener('keydown', (event) => {
    if (event.target.closest('button')) return;
    const rows = [...tree.querySelectorAll('.tree-row')];
    if (!rows.length) return;
    const current = event.target.closest('.tree-row') ?? rows.find((row) => row.dataset.path === focusedPath) ?? rows[0];
    const index = rows.indexOf(current);
    const path = current.dataset.path;
    const entry = rowEntries.get(path);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(rows[Math.min(index + 1, rows.length - 1)]);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(rows[Math.max(index - 1, 0)]);
        break;
      case 'Home':
        event.preventDefault();
        focusRow(rows[0]);
        break;
      case 'End':
        event.preventDefault();
        focusRow(rows[rows.length - 1]);
        break;
      case 'ArrowRight':
        if (entry?.kind === 'dir') {
          if (!expanded.has(path)) {
            event.preventDefault();
            toggleDir(path);
          } else {
            const child = rows[index + 1];
            if (child && child.dataset.path.startsWith(`${path}/`)) {
              event.preventDefault();
              focusRow(child);
            }
          }
        }
        break;
      case 'ArrowLeft':
        if (entry?.kind === 'dir' && expanded.has(path)) {
          event.preventDefault();
          toggleDir(path);
        } else {
          const parentRow = rows.find((row) => row.dataset.path === parentOf(path));
          if (parentRow) {
            event.preventDefault();
            focusRow(parentRow);
          }
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (entry?.kind === 'dir') toggleDir(path);
        else if (entry) onOpenFile?.(path);
        break;
      default:
        break;
    }
  });

  function onToggleAll() {
    if (toggleDisabled) return;
    if (toggleMode === 'collapse') collapseAll();
    else void expandAll();
  }

  function collapseAll() {
    expandToken += 1;
    expanded.clear();
    persistExpanded();
    render();
    focusFirst();
  }

  function chainExpanded(path) {
    let parent = parentOf(path);
    while (parent) {
      if (!expanded.has(parent)) return false;
      parent = parentOf(parent);
    }
    return true;
  }

  async function expandAll() {
    const root = dirs.get('');
    if (root?.state !== 'loaded') return;
    const rootDirs = (root.entries ?? []).filter((entry) => entry.kind === 'dir');
    if (!rootDirs.length) return;

    const token = ++expandToken;
    expanded.clear();
    const queue = [];
    let limitHit = false;
    for (const entry of rootDirs) {
      if (expanded.size >= MAX_EXPANDED) {
        limitHit = true;
        break;
      }
      expanded.add(entry.path);
      queue.push(entry.path);
    }
    persistExpanded();
    render();
    let lastRenderAt = Date.now();
    let dirty = false;

    while (queue.length && token === expandToken) {
      const batch = [];
      while (batch.length < LOAD_CONCURRENCY && queue.length) {
        const path = queue.shift();
        if (!expanded.has(path) || !chainExpanded(path)) continue;
        batch.push(path);
      }
      if (!batch.length) break;
      await Promise.all(batch.map((path) => loadDir(path, { silent: true })));
      if (token !== expandToken) return;
      for (const path of batch) {
        if (!expanded.has(path) || !chainExpanded(path)) continue;
        const dir = dirs.get(path);
        if (dir?.state !== 'loaded') continue;
        for (const entry of dir.entries ?? []) {
          if (entry.kind !== 'dir' || expanded.has(entry.path)) continue;
          if (expanded.size >= MAX_EXPANDED) {
            limitHit = true;
            break;
          }
          expanded.add(entry.path);
          queue.push(entry.path);
          dirty = true;
        }
      }
      if (dirty) {
        persistExpanded();
        dirty = false;
      }
      const now = Date.now();
      if (now - lastRenderAt >= EXPAND_RENDER_INTERVAL) {
        render();
        lastRenderAt = now;
      }
    }
    if (token !== expandToken) return;
    persistExpanded();
    render();
    if (limitHit) onToast?.(t('explorer.expandLimit', { count: MAX_EXPANDED }));
  }

  function focusFirst() {
    const first = tree.querySelector('.tree-row');
    if (first) focusRow(first);
  }

  function restoreExpanded() {
    if (expandedRestored) return;
    expandedRestored = true;
    for (const path of persisted.expanded.slice(0, MAX_EXPANDED)) expanded.add(path);
  }

  async function restoreDirs() {
    const groups = groupPathsByDepth([...expanded]);
    for (const group of groups) {
      const pending = [];
      for (const path of group.paths) {
        if (!expanded.has(path)) continue;
        const parent = parentOf(path);
        const parentDir = dirs.get(parent);
        if (parent && !expanded.has(parent)) {
          expanded.delete(path);
          continue;
        }
        if (parent && parentDir?.state === 'loaded'
          && !(parentDir.entries ?? []).some((entry) => entry.kind === 'dir' && entry.path === path)) {
          expanded.delete(path);
          continue;
        }
        pending.push(path);
      }
      await runConcurrent(pending, LOAD_CONCURRENCY, (path) => loadDir(path, { silent: true }));
      for (const path of pending) {
        if (dirs.get(path)?.state === 'error') expanded.delete(path);
      }
    }
    persistExpanded();
    render();
  }

  async function loadRoot() {
    expandToken += 1;
    restoreExpanded();
    await loadDir('', { force: true });
    if (dirs.get('')?.state === 'error' && !dirs.get('')?.entries) {
      render();
      return;
    }
    await restoreDirs();
    render();
  }

  async function refreshFull() {
    await loadDir('', { force: true, silent: true });
    const groups = groupPathsByDepth([...expanded]);
    for (const group of groups) {
      const pending = [];
      for (const path of group.paths) {
        if (!expanded.has(path)) continue;
        const parent = parentOf(path);
        const parentDir = dirs.get(parent);
        if (parent && !expanded.has(parent)) {
          expanded.delete(path);
          continue;
        }
        if (parent && parentDir?.state === 'loaded'
          && !(parentDir.entries ?? []).some((entry) => entry.kind === 'dir' && entry.path === path)) {
          expanded.delete(path);
          continue;
        }
        pending.push(path);
      }
      await runConcurrent(pending, LOAD_CONCURRENCY, (path) => loadDir(path, { force: true, silent: true }));
      for (const path of pending) {
        if (dirs.get(path)?.state === 'error') expanded.delete(path);
      }
    }
    persistExpanded();
    const scrollTop = scroll.scrollTop;
    render();
    scroll.scrollTop = scrollTop;
  }

  function pruneExpandedTree(rootPath) {
    let changed = false;
    for (const path of [...expanded]) {
      if (path === rootPath || path.startsWith(`${rootPath}/`)) {
        expanded.delete(path);
        changed = true;
      }
    }
    for (const path of [...dirs.keys()]) {
      if (path === rootPath || path.startsWith(`${rootPath}/`)) dirs.delete(path);
    }
    return changed;
  }

  function pruneMissingChildren(parentPath, entries) {
    const present = new Set();
    for (const entry of entries) {
      if (entry.kind === 'dir') present.add(entry.path);
    }
    let changed = false;
    for (const path of [...expanded]) {
      if (parentOf(path) !== parentPath || present.has(path)) continue;
      if (pruneExpandedTree(path)) changed = true;
    }
    return changed;
  }

  async function refreshChanged(validPaths) {
    const wanted = changedParentDirs(validPaths);
    const targets = [];
    for (const dirPath of wanted) {
      if (dirPath === '') targets.push('');
      else if (dirs.has(dirPath) || expanded.has(dirPath)) targets.push(dirPath);
    }
    if (!targets.length) return;
    const groups = groupPathsByDepth(targets);
    let changed = false;
    for (const group of groups) {
      const pending = [];
      for (const dirPath of group.paths) {
        if (dirPath !== '' && !dirs.has(dirPath) && !expanded.has(dirPath)) continue;
        pending.push({ dirPath, wasExpanded: dirPath !== '' && expanded.has(dirPath) });
      }
      if (!pending.length) continue;
      await runConcurrent(pending, LOAD_CONCURRENCY, (item) => loadDir(item.dirPath, { force: true, silent: true }));
      for (const item of pending) {
        const { dirPath, wasExpanded } = item;
        const dir = dirs.get(dirPath);
        if (wasExpanded && !expanded.has(dirPath)) {
          changed = pruneExpandedTree(dirPath) || changed;
          continue;
        }
        if (dir?.state === 'loaded' && !dir.error) {
          changed = pruneMissingChildren(dirPath, dir.entries ?? []) || changed;
        }
      }
    }
    if (changed) persistExpanded();
    render();
  }

  async function refreshAll({ changedPaths = null, full = false } = {}) {
    const validPaths = full ? null : normalizeChangedPaths(changedPaths);
    if (!validPaths) {
      await refreshFull();
      return;
    }
    await refreshChanged(validPaths);
  }

  function setActivePath(path) {
    activePath = path || null;
    for (const row of tree.querySelectorAll('.tree-row[data-kind="file"]')) {
      row.setAttribute('aria-selected', String(row.dataset.path === activePath));
    }
    applyRoving();
  }

  function setVisible(visible) {
    el.hidden = !visible;
    if (visible) refreshScrollbars();
  }

  function focus() {
    const rows = [...tree.querySelectorAll('.tree-row')];
    if (!rows.length) return;
    const target = rows.find((row) => row.dataset.path === focusedPath)
      ?? rows.find((row) => row.dataset.path === activePath)
      ?? rows[0];
    focusRow(target);
  }

  function refreshText() {
    render();
  }

  return {
    element: el,
    loadRoot,
    refreshAll,
    setActivePath,
    setVisible,
    focus,
    refreshText,
    getExpanded: () => [...expanded],
  };
}
