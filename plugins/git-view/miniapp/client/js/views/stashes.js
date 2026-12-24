// 储藏视图：列表 + 多文件 diff 详情。
import { getJson } from '../api.js';
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { renderDiff } from '../diff.js';
import { relativeTime, shortHash } from '../format.js';
import { clearSelected, getSelected, setSelected } from '../state.js';
import { backButton, emptyBlock, errorBlock, loadingBlock } from '../ui.js';

export function createStashesView({ getSessionId, toast }) {
  const split = h('div', { class: 'split' });
  const listPane = h('div', { class: 'list-pane', 'aria-label': '储藏列表' });
  const detailPane = h('div', { class: 'detail-pane', 'aria-label': '储藏详情' });
  split.append(listPane, detailPane);

  const sessionId = () => getSessionId();

  let stashes = [];
  let loaded = false;
  let loading = false;
  let listToken = 0;
  let detailToken = 0;
  let currentIndex = null;

  function parseSelection() {
    const raw = getSelected('stashes');
    if (raw == null) return null;
    const index = Number(raw);
    return Number.isInteger(index) && index >= 0 ? index : null;
  }

  function renderDetailEmpty() {
    detailToken += 1;
    mount(
      detailPane,
      emptyBlock({ iconName: 'stash', title: '选择一项查看详情', description: '点击左侧储藏查看文件差异。' }),
    );
  }

  function closeDetail() {
    clearSelected('stashes');
    currentIndex = null;
    split.classList.remove('show-detail');
    renderDetailEmpty();
    highlightList();
  }

  function highlightList() {
    for (const row of listPane.querySelectorAll('.stash-row')) {
      if (Number(row.dataset.index) === currentIndex) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
  }

  function renderList() {
    const frag = document.createDocumentFragment();
    if (!stashes.length) {
      frag.append(emptyBlock({ iconName: 'stash', title: '没有储藏', description: 'git stash 的内容会显示在这里。' }));
      mount(listPane, frag);
      return;
    }
    for (const stash of stashes) {
      frag.append(
        h(
          'button',
          {
            type: 'button',
            class: 'row stash-row',
            'data-index': String(stash.index),
            'aria-current': currentIndex === stash.index ? 'true' : null,
            title: stash.message,
            onclick: () => openStash(stash.index),
          },
          [
            h('span', { class: 'stash-index mono', text: `stash@{${stash.index}}` }),
            h('span', { class: 'stash-main' }, [
              h('span', { class: 'stash-message', text: stash.message || '(无说明)' }),
              h('span', { class: 'stash-meta' }, [
                h('span', { text: relativeTime(stash.date) }),
                h('span', { text: '·' }),
                h('span', { class: 'mono', text: shortHash(stash.hash) }),
              ]),
            ]),
          ],
        ),
      );
    }
    if (loading) frag.append(h('div', { class: 'list-footer' }, [h('span', { class: 'spinner' }), h('span', { text: '刷新中…' })]));
    mount(listPane, frag);
  }

  function detailHead(stash) {
    return h('div', { class: 'detail-head' }, [
      h('div', { class: 'detail-head-top' }, [
        backButton(closeDetail),
        h('span', { class: 'detail-title', text: `储藏 stash@{${stash.index}}` }),
      ]),
      stash.message ? h('div', { class: 'detail-sub truncate', title: stash.message, text: stash.message }) : null,
    ]);
  }

  function buildFile(file, defaultOpen) {
    const renamed = file.oldPath && file.oldPath !== file.path;
    const host = h('div', { class: 'file-diff', hidden: !defaultOpen });
    if (defaultOpen) host.append(renderDiff(file, { emptyText: '没有文本差异' }));
    const head = h(
      'button',
      {
        type: 'button',
        class: 'file-item-head',
        'aria-expanded': String(defaultOpen),
        title: renamed ? `${file.oldPath} → ${file.path}` : file.path,
        onclick: () => {
          const expanded = head.getAttribute('aria-expanded') === 'true';
          head.setAttribute('aria-expanded', String(!expanded));
          host.hidden = expanded;
        },
      },
      [
        icon('file', { size: 12 }),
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
    return h('div', { class: 'file-item' }, [head, host]);
  }

  function renderStashDetail(body, fallback) {
    const stash = body.stash ?? fallback;
    const files = Array.isArray(body.files) ? body.files : [];
    const content = h('div', { class: 'stash-files' });
    if (body.truncated) content.append(h('span', { class: 'diff-badge is-warn', text: '内容已截断' }));
    if (!files.length) {
      content.append(emptyBlock({ iconName: 'file', title: '没有文件改动', description: '这个储藏没有可显示的文件差异。' }));
    } else {
      const frag = document.createDocumentFragment();
      const expandAll = files.length <= 5;
      files.forEach((file, position) => frag.append(buildFile(file, expandAll || position === 0)));
      content.append(h('div', { class: 'file-list' }, frag));
    }
    mount(detailPane, [detailHead(stash), content]);
  }

  async function openStash(index) {
    const meta = stashes.find((stash) => stash.index === index) ?? { index, message: '' };
    setSelected('stashes', String(index));
    currentIndex = index;
    split.classList.add('show-detail');
    highlightList();
    mount(detailPane, [detailHead(meta), h('div', { class: 'stash-files' }, loadingBlock('正在读取储藏内容…'))]);
    const token = ++detailToken;
    try {
      const body = await getJson('/api/stash', { sessionId: sessionId(), index });
      if (token !== detailToken) return;
      renderStashDetail(body, meta);
    } catch (error) {
      if (token !== detailToken || error?.name === 'AbortError') return;
      if (error?.code === 'index_invalid') {
        closeDetail();
        toast('该储藏已不存在');
        return;
      }
      mount(detailPane, [detailHead(meta), h('div', { class: 'stash-files' }, errorBlock(error, () => openStash(index)))]);
    }
  }

  async function syncSelection({ silent = false } = {}) {
    const index = parseSelection();
    if (index == null) {
      currentIndex = null;
      renderDetailEmpty();
      return;
    }
    if (!stashes.some((stash) => stash.index === index)) {
      closeDetail();
      if (!silent) toast('该储藏已不存在');
      return;
    }
    // 同一储藏仍存在：保留详情、折叠与滚动状态
    if (currentIndex === index) return;
    await openStash(index);
  }

  async function load({ silent = false } = {}) {
    const token = ++listToken;
    loading = true;
    if (!stashes.length) mount(listPane, loadingBlock('正在读取储藏…'));
    try {
      const body = await getJson('/api/stashes', { sessionId: sessionId() });
      if (token !== listToken) return;
      stashes = Array.isArray(body.stashes) ? body.stashes : [];
      loaded = true;
      loading = false;
      renderList();
      await syncSelection({ silent });
    } catch (error) {
      if (token !== listToken || error?.name === 'AbortError') return;
      loading = false;
      mount(listPane, errorBlock(error, () => load()));
    }
  }

  return {
    id: 'stashes',
    mount(panel) {
      panel.append(split);
      renderDetailEmpty();
    },
    async ensureLoaded() {
      if (!loaded) await load();
    },
    refresh: () => load({ silent: false }),
  };
}
