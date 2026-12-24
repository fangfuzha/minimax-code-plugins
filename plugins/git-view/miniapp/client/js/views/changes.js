// 变更视图：分成“暂存”与“未暂存”两类 + 文件 diff 详情。
import { getJson } from '../api.js';
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { renderDiff } from '../diff.js';
import { sideLabel, splitPath } from '../format.js';
import { clearSelected, getChangesView, getSelected, isCollapsed, setChangesView, setCollapsed, setSelected, toggleCollapsed } from '../state.js';
import { ancestorDirPaths, buildChangeTree, flattenChangeTree } from '../tree.js';
import { backButton, emptyBlock, errorBlock, loadingBlock, statusBadge } from '../ui.js';

const SEP = '\u0000';

function selectionId(section, path) {
  return `${section}${SEP}${path}`;
}

function formatIndent(depth) {
  const level = Math.max(0, Math.min(Number(depth) || 0, 10));
  return { paddingLeft: `${6 + level * 14}px` };
}

function normalizeEntry(change, section, apiSide) {
  return { change, section, apiSide, path: change.path };
}

function buildSections(data) {
  const staged = (data?.staged ?? []).map((change) => normalizeEntry(change, 'staged', 'staged'));
  const unstaged = [
    ...(data?.conflicted ?? []).map((change) => normalizeEntry(change, 'unstaged', 'unstaged')),
    ...(data?.unstaged ?? []).map((change) => normalizeEntry(change, 'unstaged', 'unstaged')),
    ...(data?.untracked ?? []).map((change) => normalizeEntry(change, 'unstaged', 'untracked')),
  ];
  return [
    {
      key: 'staged',
      title: '暂存',
      emptyText: '没有暂存的更改',
      items: staged,
      metaTitle: '',
    },
    {
      key: 'unstaged',
      title: '未暂存',
      emptyText: '没有未暂存的更改',
      items: unstaged,
      metaTitle: unstagedMetaTitle(data),
    },
  ];
}

function unstagedMetaTitle(data) {
  const parts = [];
  const modified = (data?.unstaged ?? []).length;
  const untracked = (data?.untracked ?? []).length;
  const conflicted = (data?.conflicted ?? []).length;
  if (modified > 0) parts.push(`已修改 ${modified}`);
  if (untracked > 0) parts.push(`未跟踪 ${untracked}`);
  if (conflicted > 0) parts.push(`冲突 ${conflicted}`);
  return parts.join(' · ');
}

function totalChanges(data) {
  return (data?.staged?.length ?? 0) + (data?.unstaged?.length ?? 0) + (data?.untracked?.length ?? 0) + (data?.conflicted?.length ?? 0);
}

export function createChangesView({ getSessionId, toast }) {
  const split = h('div', { class: 'split' });
  const listPane = h('div', { class: 'list-pane', 'aria-label': '变更列表' });
  const detailPane = h('div', { class: 'detail-pane', 'aria-label': '变更详情' });
  split.append(listPane, detailPane);

  const sessionId = () => getSessionId();

  let data = null;
  let loaded = false;
  let listToken = 0;
  let detailToken = 0;
  let currentSelection = null; // { section, path, apiSide }
  let sectionsCache = { data: undefined, sections: null };
  const treeCache = new WeakMap();
  let treeSections = new Map();

  function getSections() {
    if (!sectionsCache.sections || sectionsCache.data !== data) {
      sectionsCache = { data, sections: buildSections(data) };
    }
    return sectionsCache.sections;
  }

  function getSectionTree(section) {
    let tree = treeCache.get(section);
    if (!tree) {
      tree = buildChangeTree(section.items);
      treeCache.set(section, tree);
    }
    return tree;
  }

  function parseSelection() {
    const raw = getSelected('changes');
    if (!raw) return null;
    const index = raw.indexOf(SEP);
    if (index < 0) return null;
    return { section: raw.slice(0, index), path: raw.slice(index + 1) };
  }

  function findEntry(sectionKey, path) {
    const sections = getSections();
    const section = sections.find((s) => s.key === sectionKey);
    if (!section) return null;
    return section.items.find((item) => item.path === path) ?? null;
  }

  function resolveSelection(entry) {
    if (!entry || !data) return null;
    const sections = getSections();
    if (entry.section === 'staged') {
      const found = sections[0].items.find((item) => item.path === entry.path) ?? null;
      return found;
    }
    // 旧值 unstaged/untracked/conflicted 或新值 unstaged：都在未暂存分组里按 path 查找
    const unstaged = sections[1];
    return unstaged.items.find((item) => item.path === entry.path) ?? null;
  }

  function highlightRows() {
    const current = getSelected('changes');
    for (const row of listPane.querySelectorAll('.change-row')) {
      if (row.dataset.key === current) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
  }

  function renderDetailEmpty() {
    detailToken += 1;
    currentSelection = null;
    mount(
      detailPane,
      emptyBlock({ iconName: 'file', title: '选择一项查看详情', description: '点击左侧文件查看差异。' }),
    );
  }

  function closeDetail() {
    currentSelection = null;
    clearSelected('changes');
    split.classList.remove('show-detail');
    renderDetailEmpty();
    highlightRows();
  }

  function detailHead(change, apiSide) {
    const oldPath = change.oldPath && change.oldPath !== change.path ? change.oldPath : null;
    return h('div', { class: 'detail-head' }, [
      h('div', { class: 'detail-head-main' }, [
        backButton(closeDetail),
        h('span', { class: 'detail-title mono', text: change.path, title: change.path }),
        h('span', { class: 'detail-head-meta' }, [
          h('span', { class: 'pill', text: sideLabel(apiSide) }),
          change.status ? statusBadge(change.status) : null,
        ]),
      ]),
      oldPath
        ? h('div', { class: 'detail-sub' }, [
            h('span', { class: 'truncate', text: `原路径 ${oldPath}`, title: oldPath }),
          ])
        : null,
    ]);
  }

  // 仅在选中/恢复选中文件时展开其祖先目录（一次），之后用户仍可手动折叠。
  function expandAncestorsFor(sectionKey, filePath) {
    const expanded = [];
    for (const dir of ancestorDirPaths(filePath)) {
      const key = `changesTree:${sectionKey}:${dir}`;
      if (isCollapsed(key)) {
        setCollapsed(key, false);
        expanded.push(dir);
      }
    }
    return expanded;
  }

  function syncTreeRows(state) {
    const { sectionKey, rows } = state;
    for (const rec of rows) {
      if (rec.kind === 'dir') {
        const collapsed = isCollapsed(`changesTree:${sectionKey}:${rec.path}`);
        rec.el.setAttribute('aria-expanded', String(!collapsed));
      }
      const hidden = rec.ancestors.some((p) => isCollapsed(`changesTree:${sectionKey}:${p}`));
      if (rec.el.hidden !== hidden) rec.el.hidden = hidden;
    }
  }

  // 原地折叠/展开单个目录：仅更新该目录行与子树行的 aria-expanded/hidden，不重建 DOM。
  function toggleTreeDir(sectionKey, dirPath) {
    const collapsed = toggleCollapsed(`changesTree:${sectionKey}:${dirPath}`);
    const state = treeSections.get(sectionKey);
    const start = state?.dirIndex.get(dirPath);
    if (!state || start == null) {
      renderList({ keepScroll: true });
      return;
    }
    const dirRec = state.rows[start];
    dirRec.el.setAttribute('aria-expanded', String(!collapsed));
    const depth = dirRec.depth;
    for (let i = start + 1; i < state.rows.length; i += 1) {
      const rec = state.rows[i];
      if (rec.depth <= depth) break;
      const hidden = rec.ancestors.some((p) => isCollapsed(`changesTree:${sectionKey}:${p}`));
      if (rec.el.hidden !== hidden) rec.el.hidden = hidden;
    }
  }

  async function openChange(entry) {
    const { section, path, apiSide } = entry;
    const change = entry.change ?? { path, status: 'M', oldPath: null };
    currentSelection = { section, path, apiSide };
    setSelected('changes', selectionId(section, path));
    if (getChangesView() === 'tree') {
      const expanded = expandAncestorsFor(section, path);
      if (expanded.length) {
        const state = treeSections.get(section);
        if (state) syncTreeRows(state);
        else renderList({ keepScroll: true });
      }
    }
    split.classList.add('show-detail');
    highlightRows();

    mount(detailPane, [detailHead(change, apiSide), h('div', { class: 'detail-body' }, loadingBlock('正在读取差异…'))]);
    const token = ++detailToken;
    try {
      const diff = await getJson('/api/changes/diff', { sessionId: sessionId(), path, side: apiSide });
      if (token !== detailToken) return;
      mount(detailPane, [
        detailHead(change, apiSide),
        h('div', { class: 'detail-body' }, renderDiff(diff, { emptyText: '没有文本差异（可能只是模式变化）' })),
      ]);
    } catch (error) {
      if (token !== detailToken || error?.name === 'AbortError') return;
      mount(detailPane, [
        detailHead(change, apiSide),
        h('div', { class: 'detail-body' }, errorBlock(error, () => openChange(entry))),
      ]);
    }
  }

  async function syncSelection({ silent = false } = {}) {
    const raw = parseSelection();
    if (!raw) {
      renderDetailEmpty();
      return;
    }
    const resolved = resolveSelection(raw);
    if (!resolved) {
      closeDetail();
      if (data && !silent) toast('该文件已不在变更列表中');
      return;
    }
    // 同一文件同一分组（同一位置）已打开：保留详情 DOM 与 diff 滚动位置
    if (
      currentSelection &&
      currentSelection.section === resolved.section &&
      currentSelection.path === resolved.path
    ) {
      // 选中 key 可能来自旧格式（unstaged/conflicted/untracked），规范化为新 key
      setSelected('changes', selectionId(resolved.section, resolved.path));
      highlightRows();
      return;
    }
    await openChange(resolved);
  }

  function renderChangeRow(entry, { showDir = true, depth = null } = {}) {
    const { change, section } = entry;
    const { dir, name } = splitPath(change.path);
    const renamed = change.oldPath && change.oldPath !== change.path;
    const props = {
      type: 'button',
      class: depth == null ? 'row change-row' : 'row change-row tree-file',
      'data-key': selectionId(section, change.path),
      title: renamed ? `${change.oldPath} → ${change.path}` : change.path,
      onclick: () => openChange(entry),
    };
    if (depth != null) props.style = formatIndent(depth);
    return h('button', props, [
      statusBadge(change.status ?? '?'),
      h('span', { class: 'row-main' }, [
        h('span', { class: 'file-name', text: name }),
        showDir && dir ? h('span', { class: 'file-dir', text: dir }) : null,
      ]),
    ]);
  }

  // 收集当前所有非空分组里的目录（含嵌套目录），用于一键折叠/展开。
  function collectTreeDirs() {
    const dirs = [];
    if (!data) return dirs;
    for (const section of getSections()) {
      if (!section.items.length) continue;
      for (const row of flattenChangeTree(getSectionTree(section), {})) {
        if (row.kind === 'dir') dirs.push({ sectionKey: section.key, dirPath: row.path });
      }
    }
    return dirs;
  }

  function collapseAllTreeDirs() {
    for (const { sectionKey, dirPath } of collectTreeDirs()) {
      setCollapsed(`changesTree:${sectionKey}:${dirPath}`, true);
    }
    if (getChangesView() === 'tree' && treeSections.size) {
      for (const state of treeSections.values()) syncTreeRows(state);
      return;
    }
    renderList({ keepScroll: true });
  }

  function expandAllTreeDirs() {
    for (const { sectionKey, dirPath } of collectTreeDirs()) {
      setCollapsed(`changesTree:${sectionKey}:${dirPath}`, false);
    }
    for (const section of getSections()) {
      setCollapsed(`changes:${section.key}`, false);
    }
    if (getChangesView() === 'tree' && treeSections.size) {
      for (const state of treeSections.values()) {
        const collapsed = isCollapsed(`changes:${state.sectionKey}`);
        state.head?.setAttribute('aria-expanded', String(!collapsed));
        state.body.hidden = collapsed;
        syncTreeRows(state);
      }
      return;
    }
    renderList({ keepScroll: true });
  }

  function renderTreeActions() {
    if (getChangesView() !== 'tree') return null;
    const empty = collectTreeDirs().length === 0;
    const collapseTitle = empty ? '没有可折叠的目录' : '折叠所有目录';
    const expandTitle = empty ? '没有可折叠的目录' : '展开所有目录';
    return h('div', { class: 'changes-tree-actions', role: 'group', 'aria-label': '树形折叠' }, [
      h(
        'button',
        {
          type: 'button',
          class: 'btn tree-action-btn',
          title: collapseTitle,
          'aria-label': '折叠所有目录',
          disabled: empty,
          onclick: collapseAllTreeDirs,
        },
        [icon('minus', { size: 12 }), h('span', { text: '折叠全部' })],
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn tree-action-btn',
          title: expandTitle,
          'aria-label': '展开所有目录',
          disabled: empty,
          onclick: expandAllTreeDirs,
        },
        [icon('plus', { size: 12 }), h('span', { text: '展开全部' })],
      ),
    ]);
  }

  function renderChangesToolbar() {
    const view = getChangesView();
    const options = [
      ['list', '列表', 'list'],
      ['tree', '树形', 'tree'],
    ];
    return h('div', { class: 'changes-toolbar' }, [
      h(
        'div',
        { class: 'segmented is-compact', role: 'group', 'aria-label': '变更显示方式' },
        options.map(([value, label, iconName]) =>
          h(
            'button',
            {
              type: 'button',
              class: 'seg-btn',
              'data-changes-view': value,
              'aria-pressed': String(view === value),
              onclick: () => {
                if (getChangesView() === value) return;
                setChangesView(value);
                renderList({ keepScroll: true });
              },
            },
            [icon(iconName, { size: 12 }), h('span', { text: label })],
          ),
        ),
      ),
      renderTreeActions(),
    ]);
  }

  function renderTreeDirRow(section, row) {
    const collapsed = row.collapsed === true;
    return h(
      'button',
      {
        type: 'button',
        class: 'row tree-dir',
        'aria-expanded': String(!collapsed),
        title: row.path,
        style: formatIndent(row.depth),
        onclick: () => toggleTreeDir(section.key, row.path),
      },
      [
        icon('chevron', { size: 12, className: 'chevron tree-chevron' }),
        icon('folder', { size: 14, className: 'tree-folder' }),
        h('span', { class: 'tree-dir-name', text: row.name }),
        h('span', { class: 'tree-count', text: String(row.count) }),
      ],
    );
  }

  function renderTreeRows(section) {
    const tree = getSectionTree(section);
    const body = h('div', { class: 'section-body section-body-tree' });
    const rows = [];
    const dirIndex = new Map();
    const frag = document.createDocumentFragment();
    const isHidden = (ancestors) => ancestors.some((p) => isCollapsed(`changesTree:${section.key}:${p}`));
    const walk = (node, ancestors) => {
      for (const dir of node.dirs ?? []) {
        const collapsed = isCollapsed(`changesTree:${section.key}:${dir.path}`);
        const el = renderTreeDirRow(section, {
          path: dir.path,
          name: dir.name,
          depth: dir.depth,
          count: dir.count,
          collapsed,
        });
        el.hidden = isHidden(ancestors);
        frag.append(el);
        dirIndex.set(dir.path, rows.length);
        rows.push({ el, kind: 'dir', path: dir.path, depth: dir.depth, ancestors });
        walk(dir, [...ancestors, dir.path]);
      }
      for (const file of node.files ?? []) {
        const el = renderChangeRow(file.item, { showDir: false, depth: file.depth });
        el.hidden = isHidden(ancestors);
        frag.append(el);
        rows.push({ el, kind: 'file', path: file.path, depth: file.depth, ancestors });
      }
    };
    walk(tree, []);
    body.append(frag);
    treeSections.set(section.key, { sectionKey: section.key, body, rows, dirIndex, head: null });
    return body;
  }

  function renderList({ keepScroll = false } = {}) {
    const scrollTop = keepScroll ? listPane.scrollTop : 0;
    treeSections = new Map();
    const frag = document.createDocumentFragment();
    if (!totalChanges(data)) {
      listPane.classList.remove('has-toolbar');
      frag.append(emptyBlock({ iconName: 'check', title: '工作区干净', description: '没有未提交的改动。' }));
      mount(listPane, frag);
      return;
    }

    listPane.classList.add('has-toolbar');
    frag.append(renderChangesToolbar());
    const view = getChangesView();

    for (const section of getSections()) {
      const items = section.items;
      const count = items.length;
      if (count === 0) {
        frag.append(
          h('section', { class: 'section' }, [
            h('div', { class: 'section-head section-head-static', title: section.metaTitle || section.title }, [
              h('span', { text: section.title }),
              h('span', { class: 'section-count', text: '0' }),
            ]),
            h('div', { class: 'section-body' }, [h('div', { class: 'group-empty', text: section.emptyText })]),
          ]),
        );
        continue;
      }

      const collapsed = isCollapsed(`changes:${section.key}`);
      let body;
      if (view === 'tree') {
        body = renderTreeRows(section);
      } else {
        const bodyFrag = document.createDocumentFragment();
        for (const entry of items) bodyFrag.append(renderChangeRow(entry));
        body = h('div', { class: 'section-body' }, bodyFrag);
      }
      body.hidden = collapsed;
      const head = h(
        'button',
        {
          type: 'button',
          class: 'section-head',
          'aria-expanded': String(!collapsed),
          title: section.metaTitle || section.title,
          onclick: (event) => {
            const next = toggleCollapsed(`changes:${section.key}`);
            event.currentTarget.setAttribute('aria-expanded', String(!next));
            body.hidden = next;
          },
        },
        [
          icon('chevron', { size: 12, className: 'chevron' }),
          h('span', { text: section.title }),
          h('span', { class: 'section-count', text: String(count) }),
        ],
      );
      const treeState = treeSections.get(section.key);
      if (treeState) treeState.head = head;
      frag.append(h('section', { class: 'section' }, [head, body]));
    }

    if (data?.truncated) {
      frag.append(h('div', { class: 'list-footer', text: '变更过多，仅显示前 5000 项。' }));
    }
    mount(listPane, frag);
    highlightRows();
    if (keepScroll) listPane.scrollTop = scrollTop;
  }

  async function reload({ silent = false } = {}) {
    const token = ++listToken;
    if (!data) mount(listPane, loadingBlock('正在读取变更…'));
    try {
      const body = await getJson('/api/changes', { sessionId: sessionId() });
      if (token !== listToken) return;
      data = body;
      loaded = true;
      renderList();
      await syncSelection({ silent });
    } catch (error) {
      if (token !== listToken || error?.name === 'AbortError') return;
      listPane.classList.remove('has-toolbar');
      mount(listPane, errorBlock(error, () => reload()));
    }
  }

  async function ensureLoaded() {
    if (!loaded) await reload();
  }

  return {
    id: 'changes',
    mount(panel) {
      panel.append(split);
      renderDetailEmpty();
    },
    ensureLoaded,
    refresh: () => reload({ silent: false }),
  };
}
