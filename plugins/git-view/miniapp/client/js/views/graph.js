// 图谱视图：提交泳道图列表 + 提交详情 + 文件 diff 懒加载。
import { getJson } from '../api.js';
import { append, h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { graphMaxColumns, graphMetrics, renderGraphRow } from '../graph.js';
import { renderDiff } from '../diff.js';
import { describeError, relativeTime, shortHash, shortRefName, timeWithRelative } from '../format.js';
import { clearSelected, getSelected, persisted, saveState, setSelected } from '../state.js';
import { backButton, emptyBlock, errorBlock, loadingBlock, spinner, statusBadge } from '../ui.js';

const PAGE_SIZE = 120;
const DIFF_CACHE_LIMIT = 200;

export function createGraphView({ getSessionId, toast }) {
  const sessionId = () => getSessionId();

  let scope = persisted.scope === 'ref' && !persisted.ref ? 'all' : persisted.scope;
  let ref = scope === 'ref' ? persisted.ref : null;
  let search = String(persisted.search ?? '').slice(0, 200);

  let commits = [];
  let hasMore = false;
  let nextSkip = 0;
  let loading = false;
  let loaded = false;
  let listError = null;
  let footerError = null;
  let footerRetry = null;
  let listToken = 0;
  let detailToken = 0;
  let detailHash = null;
  let searchTimer = null;
  const diffCache = new Map();
  const expandedFiles = new Set();

  // ---------- 工具条 ----------
  const segAll = h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': 'true', onclick: () => setScope('all') }, '全部');
  const segHead = h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': 'false', onclick: () => setScope('head') }, '当前分支');
  const segmented = h('div', { class: 'segmented', role: 'group', 'aria-label': '图谱范围' }, [segAll, segHead]);

  const refNameEl = h('span', { class: 'ref-scope-name' });
  const refPill = h('span', { class: 'pill ref-scope-pill', hidden: true }, [
    icon('branch', { size: 11 }),
    h('span', { text: '分支：' }),
    refNameEl,
    h('button', { type: 'button', class: 'pill-clear', 'aria-label': '清除分支范围', onclick: () => setScope('all') }, icon('close', { size: 11 })),
  ]);

  const searchInput = h('input', {
    type: 'search',
    placeholder: '搜索提交信息',
    'aria-label': '搜索提交信息',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  searchInput.value = search;
  const searchClear = h(
    'button',
    { type: 'button', class: 'search-clear', 'aria-label': '清除搜索', hidden: !searchInput.value },
    icon('close', { size: 12 }),
  );
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    applySearch('', { immediate: true });
    searchInput.focus();
  });
  const searchBox = h('div', { class: 'search-box' }, [icon('search', { size: 13 }), searchInput, searchClear]);

  searchInput.addEventListener('input', () => {
    searchClear.hidden = !searchInput.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(searchInput.value), 300);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applySearch(searchInput.value, { immediate: true });
    } else if (event.key === 'Escape' && searchInput.value) {
      event.preventDefault();
      searchInput.value = '';
      applySearch('', { immediate: true });
    }
  });
  searchInput.addEventListener('search', () => {
    searchClear.hidden = !searchInput.value;
    if (!searchInput.value) applySearch('', { immediate: true });
  });

  const toolbar = h('div', { class: 'toolbar' }, [segmented, refPill, searchBox]);

  // ---------- 列表 / 详情 ----------
  const split = h('div', { class: 'split' });
  const listPane = h('div', { class: 'list-pane', 'aria-label': '提交列表' });
  const detailPane = h('div', { class: 'detail-pane', 'aria-label': '提交详情' });
  split.append(listPane, detailPane);

  function updateToolbar() {
    segAll.setAttribute('aria-pressed', String(scope === 'all'));
    segHead.setAttribute('aria-pressed', String(scope === 'head'));
    refPill.hidden = scope !== 'ref' || !ref;
    refNameEl.textContent = shortRefName(ref);
    refNameEl.title = ref ?? '';
    searchClear.hidden = !searchInput.value;
  }

  function persistQuery() {
    persisted.scope = scope;
    persisted.ref = ref;
    persisted.search = search;
    saveState();
  }

  function setScope(nextScope, nextRef = null) {
    if (nextScope === 'ref' && !nextRef) return;
    scope = nextScope;
    ref = nextScope === 'ref' ? nextRef : null;
    persistQuery();
    updateToolbar();
    void loadGraph({ reset: true });
  }

  function applySearch(value, { immediate = false } = {}) {
    const next = String(value ?? '').trim().slice(0, 200);
    if (immediate) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (next === search) {
      updateToolbar();
      return;
    }
    search = next;
    persistQuery();
    updateToolbar();
    void loadGraph({ reset: true });
  }

  // ---------- 列表渲染 ----------
  function renderDecorations(decorations) {
    const items = Array.isArray(decorations) ? decorations : [];
    if (!items.length) return null;
    const pills = items.slice(0, 2).map(decoPill);
    if (items.length > 2) {
      pills.push(
        h('span', {
          class: 'deco-more',
          title: items.map((item) => item.name ?? item.type).join('、'),
          text: `+${items.length - 2}`,
        }),
      );
    }
    return h('span', { class: 'deco-list' }, pills);
  }

  function decoPill(deco) {
    const type = deco?.type ?? 'other';
    const name = deco?.name ?? '';
    const iconName =
      type === 'tag' ? 'tag' : type === 'remote' ? 'remote' : type === 'head' ? 'head' : type === 'branch' ? 'branch' : 'commit';
    const tone = ['head', 'branch', 'tag', 'remote'].includes(type) ? type : 'other';
    const label = type === 'head' ? 'HEAD' : name || type;
    return h('span', { class: `deco deco-${tone}`, title: name ? `${type}: ${name}` : type }, [
      icon(iconName, { size: 10 }),
      h('span', { class: 'deco-name truncate', text: label }),
    ]);
  }

  function renderCommitRow(commit, metrics) {
    const selected = detailHash === commit.hash;
    return h(
      'button',
      {
        type: 'button',
        class: 'row commit-row',
        'data-hash': commit.hash,
        'aria-current': selected ? 'true' : null,
        title: commit.subject,
        onclick: () => openCommit(commit.hash),
      },
      [
        h('span', { class: 'graph-cell' }, renderGraphRow(commit, metrics, { selected })),
        h('span', { class: 'commit-main' }, [
          h('span', { class: 'commit-line-1' }, [
            renderDecorations(commit.decorations),
            h('span', { class: 'commit-subject', text: commit.subject || '(无提交信息)' }),
          ]),
          h('span', { class: 'commit-line-2' }, [
            h('span', { class: 'commit-author', text: commit.author?.name || '未知作者' }),
            h('span', { text: '·' }),
            h('span', { text: relativeTime(commit.authorDate) }),
            h('span', { text: '·' }),
            h('span', { class: 'mono', text: shortHash(commit.hash) }),
          ]),
        ]),
      ],
    );
  }

  function renderFooter() {
    if (loading) {
      return h('div', { class: 'list-footer' }, [spinner(), h('span', { text: '加载中…' })]);
    }
    if (footerError) {
      return h('div', { class: 'list-footer' }, [
        h('span', { class: 'inline-error', text: describeError(footerError).title }),
        h('button', { type: 'button', class: 'btn', onclick: () => (footerRetry ?? (() => loadGraph()))() }, [icon('refresh', { size: 13 }), '重试']),
      ]);
    }
    if (hasMore) {
      return h('div', { class: 'list-footer' }, [
        h('button', { type: 'button', class: 'load-more', onclick: () => loadGraph() }, [
          icon('chevron', { size: 12, className: 'chevron-down' }),
          `加载更多（已显示 ${commits.length}）`,
        ]),
      ]);
    }
    return h('div', { class: 'list-footer', text: `已显示全部 ${commits.length} 个提交` });
  }

  function renderList() {
    const scrollTop = listPane.scrollTop;
    const frag = document.createDocumentFragment();
    if (!commits.length) {
      if (loading) frag.append(loadingBlock('正在读取提交…'));
      else if (listError) frag.append(errorBlock(listError, () => loadGraph({ reset: true })));
      else {
        frag.append(
          emptyBlock({
            iconName: 'commit',
            title: search ? '没有匹配的提交' : '没有提交',
            description: search ? `没有提交信息匹配“${search}”。` : '这个仓库还没有提交。',
          }),
        );
      }
      mount(listPane, frag);
      return;
    }
    const metrics = graphMetrics(graphMaxColumns(commits));
    for (const commit of commits) frag.append(renderCommitRow(commit, metrics));
    frag.append(renderFooter());
    mount(listPane, frag);
    listPane.scrollTop = scrollTop;
  }

  async function loadGraph({ reset = false, soft = false } = {}) {
    if (loading && !reset) return;
    const token = ++listToken;
    loading = true;
    listError = null;
    footerRetry = null;
    if (!soft) footerError = null;
    const skip = reset ? 0 : nextSkip;
    const limit = reset && soft ? Math.min(300, Math.max(PAGE_SIZE, commits.length)) : PAGE_SIZE;
    if (reset && !soft) {
      commits = [];
      nextSkip = 0;
      hasMore = false;
      renderList();
    }

    try {
      const body = await getJson('/api/graph', {
        sessionId: sessionId(),
        scope,
        ref: scope === 'ref' ? ref : null,
        search: search || null,
        skip,
        limit,
      });
      if (token !== listToken) return;
      commits = reset ? body.commits ?? [] : commits.concat(body.commits ?? []);
      hasMore = Boolean(body.hasMore);
      nextSkip = body.nextSkip ?? commits.length;
      loaded = true;
      footerError = null;
      loading = false;
      renderList();
      if (reset) {
        if (soft) {
          // 软刷新：只更新已打开的详情，不重新打开或收起用户状态
          if (detailHash) await openCommit(detailHash, { soft: true });
        } else {
          const selected = getSelected('graph');
          if (selected) await openCommit(selected);
          else renderDetailEmpty();
        }
      }
    } catch (error) {
      if (token !== listToken || error?.name === 'AbortError') return;
      loading = false;
      if (soft) {
        footerError = error;
        footerRetry = () => loadGraph({ reset: true, soft: true });
        if (!commits.length) toast('刷新失败');
      } else if (reset) {
        listError = error;
      } else {
        footerError = error;
        footerRetry = () => loadGraph();
      }
      renderList();
    }
  }

  // ---------- 详情 ----------
  function detailHead() {
    return h('div', { class: 'detail-head' }, [
      h('div', { class: 'detail-head-top' }, [backButton(closeDetail), h('span', { class: 'detail-title', text: '提交详情' })]),
    ]);
  }

  function renderDetailEmpty() {
    detailToken += 1;
    mount(
      detailPane,
      emptyBlock({ iconName: 'commit', title: '选择一项查看详情', description: '点击提交查看详情与文件差异。' }),
    );
  }

  function highlightRows() {
    for (const row of listPane.querySelectorAll('.commit-row')) {
      if (row.dataset.hash === detailHash) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
  }

  function closeDetail() {
    clearSelected('graph');
    detailHash = null;
    detailToken += 1;
    split.classList.remove('show-detail');
    renderDetailEmpty();
    highlightRows();
  }

  function copyButton(text) {
    return h(
      'button',
      {
        type: 'button',
        class: 'icon-btn copy-btn',
        'aria-label': '复制 hash',
        title: '复制 hash',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(text);
            toast('已复制');
          } catch {
            // 复制失败：静默
          }
        },
      },
      icon('copy', { size: 13 }),
    );
  }

  function metaGrid(commit) {
    const rows = [];
    const add = (label, value) => rows.push(h('dt', { text: label }), h('dd', {}, value));
    add('作者', `${commit.author?.name ?? ''}${commit.author?.email ? ` <${commit.author.email}>` : ''}`);
    add('时间', timeWithRelative(commit.author?.date));
    if (commit.committer && (commit.committer.name !== commit.author?.name || commit.committer.email !== commit.author?.email)) {
      add('提交者', `${commit.committer.name ?? ''}${commit.committer.email ? ` <${commit.committer.email}>` : ''}`);
    }
    if (commit.committer?.date && commit.committer.date !== commit.author?.date) {
      add('提交时间', timeWithRelative(commit.committer.date));
    }
    const parents = commit.parents ?? [];
    add(
      '父提交',
      parents.length
        ? h(
            'span',
            { class: 'parent-list' },
            parents.map((parent) =>
              h(
                'button',
                { type: 'button', class: 'hash-chip parent-chip', title: parent.hash, onclick: () => openCommit(parent.hash) },
                [icon('commit', { size: 11 }), h('span', { text: parent.shortHash || shortHash(parent.hash) })],
              ),
            ),
          )
        : h('span', { class: 'muted', text: '无（根提交）' }),
    );
    return h('dl', { class: 'meta-grid' }, rows);
  }

  function buildFileItem(hash, file, { expanded = false } = {}) {
    const renamed = file.oldPath && file.oldPath !== file.path;
    const host = h('div', { class: 'file-diff', hidden: !expanded });
    const head = h(
      'button',
      {
        type: 'button',
        class: 'file-item-head',
        'aria-expanded': String(expanded),
        title: renamed ? `${file.oldPath} → ${file.path}` : file.path,
        onclick: () => toggleFile(head, host, hash, file),
      },
      [
        statusBadge(file.status ?? 'M'),
        h('span', { class: 'file-path', text: file.path }),
        file.binary
          ? h('span', { class: 'file-nums', text: '二进制' })
          : h('span', { class: 'file-nums' }, [
              file.additions ? h('span', { class: 'num-add', text: `+${file.additions}` }) : null,
              file.deletions ? h('span', { class: 'num-del', text: `−${file.deletions}` }) : null,
            ]),
        icon('chevron', { size: 12, className: 'chevron' }),
      ],
    );
    if (expanded) loadFileDiff(host, hash, file, head);
    return h('div', { class: 'file-item' }, [head, host]);
  }

  function loadFileDiff(host, hash, file, head) {
    const key = `${hash}|${file.path}`;
    if (diffCache.has(key)) {
      mount(host, renderDiff(diffCache.get(key)));
      return;
    }
    mount(host, loadingBlock('正在读取差异…'));
    const token = String((Number(host.dataset.token) || 0) + 1);
    host.dataset.token = token;
    void (async () => {
      try {
        const diff = await getJson('/api/commit/diff', {
          sessionId: sessionId(),
          hash,
          path: file.path,
          oldPath: file.oldPath && file.oldPath !== file.path ? file.oldPath : null,
        });
        if (host.dataset.token !== token || host.hidden) return;
        if (diffCache.size > DIFF_CACHE_LIMIT) diffCache.clear();
        diffCache.set(key, diff);
        mount(host, renderDiff(diff));
      } catch (error) {
        if (host.dataset.token !== token || host.hidden) return;
        mount(
          host,
          errorBlock(
            error,
            () => {
              head.setAttribute('aria-expanded', 'false');
              toggleFile(head, host, hash, file);
            },
            { compact: true },
          ),
        );
      }
    })();
  }

  function toggleFile(head, host, hash, file) {
    const key = `${hash}|${file.path}`;
    const expanded = head.getAttribute('aria-expanded') === 'true';
    if (expanded) {
      expandedFiles.delete(key);
      head.setAttribute('aria-expanded', 'false');
      host.hidden = true;
      host.dataset.token = String((Number(host.dataset.token) || 0) + 1);
      return;
    }
    expandedFiles.add(key);
    head.setAttribute('aria-expanded', 'true');
    host.hidden = false;
    loadFileDiff(host, hash, file, head);
  }

  function renderFileList(hash, files) {
    const frag = document.createDocumentFragment();
    for (const file of files) {
      frag.append(buildFileItem(hash, file, { expanded: expandedFiles.has(`${hash}|${file.path}`) }));
    }
    return h('div', { class: 'file-list' }, frag);
  }

  function renderCommitDetail(body, { keepExpanded = false } = {}) {
    const commit = body.commit ?? {};
    const stats = body.stats ?? {};
    const files = Array.isArray(body.files) ? body.files : [];
    const fileKeys = new Set(files.map((file) => `${commit.hash}|${file.path}`));
    const prefix = `${commit.hash}|`;
    for (const key of [...expandedFiles]) {
      if (key.startsWith(prefix) && (!keepExpanded || !fileKeys.has(key))) expandedFiles.delete(key);
    }
    const scrollTop = detailPane.scrollTop;
    const content = h('div', { class: 'commit-detail' });
    append(content, [
      h('h2', { class: 'commit-subject-title', text: commit.subject || '(无提交信息)' }),
      h('div', { class: 'hash-row' }, [
        h('span', { class: 'hash-chip' }, [icon('commit', { size: 11 }), h('span', { text: commit.shortHash || shortHash(commit.hash) })]),
        copyButton(commit.hash),
        commit.isMerge ? h('span', { class: 'pill merge-pill' }, [icon('merge', { size: 11 }), '合并提交']) : null,
        ...(commit.decorations ?? []).map(decoPill),
      ]),
      metaGrid(commit),
      commit.body ? h('pre', { class: 'commit-body-text', text: commit.body }) : null,
      h('div', { class: 'commit-stats' }, [
        h('span', { text: `${stats.files ?? files.length} 个文件` }),
        h('span', { class: 'num-add', text: `+${stats.additions ?? 0}` }),
        h('span', { class: 'num-del', text: `−${stats.deletions ?? 0}` }),
        body.truncated ? h('span', { class: 'diff-badge is-warn', text: '文件列表已截断' }) : null,
      ]),
      files.length
        ? renderFileList(commit.hash, files)
        : h('div', { class: 'state-desc', text: '此提交没有文件改动。' }),
    ]);
    mount(detailPane, [detailHead(), content]);
    detailPane.scrollTop = keepExpanded ? scrollTop : 0;
  }

  async function openCommit(hash, { soft = false } = {}) {
    if (!hash) return;
    setSelected('graph', hash);
    const same = detailHash === hash;
    detailHash = hash;
    split.classList.add('show-detail');
    highlightRows();
    if (!soft || !same) {
      mount(detailPane, [detailHead(), h('div', { class: 'commit-detail' }, loadingBlock('正在读取提交…'))]);
    }
    const token = ++detailToken;
    try {
      const body = await getJson('/api/commit', { sessionId: sessionId(), hash });
      if (token !== detailToken) return;
      renderCommitDetail(body, { keepExpanded: soft && same });
    } catch (error) {
      if (token !== detailToken || error?.name === 'AbortError') return;
      if (error?.code === 'commit_not_found') {
        closeDetail();
        toast('该提交已不存在');
        return;
      }
      if (soft && same) {
        toast('提交详情刷新失败');
        return;
      }
      mount(detailPane, [detailHead(), h('div', { class: 'commit-detail' }, errorBlock(error, () => openCommit(hash)))]);
    }
  }

  // ---------- 生命周期 ----------
  async function ensureLoaded() {
    if (!loaded && !loading) await loadGraph({ reset: true });
  }

  return {
    id: 'graph',
    mount(panel) {
      panel.append(toolbar, split);
      updateToolbar();
      renderDetailEmpty();
    },
    ensureLoaded,
    refresh: () => loadGraph({ reset: true, soft: true }),
    setScopeRef(name) {
      setScope('ref', name);
    },
  };
}
