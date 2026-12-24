// 分支视图：本地分支 / 远程分支 / 标签；点击跳到图谱对应 scope。
import { getJson } from '../api.js';
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { relativeTime } from '../format.js';
import { isCollapsed, toggleCollapsed } from '../state.js';
import { emptyBlock, errorBlock, loadingBlock } from '../ui.js';

const GROUPS = [
  { key: 'branches', title: '本地分支', empty: '暂无本地分支' },
  { key: 'remotes', title: '远程分支', empty: '暂无远程分支' },
  { key: 'tags', title: '标签', empty: '暂无标签' },
];

export function createBranchesView({ getSessionId, openGraphRef }) {
  const pane = h('div', { class: 'list-pane branches-pane', 'aria-label': '分支列表' });

  let data = null;
  let loaded = false;
  let loading = false;
  let error = null;
  let token = 0;

  async function load() {
    const current = ++token;
    loading = true;
    error = null;
    render();
    try {
      const body = await getJson('/api/refs', { sessionId: getSessionId() });
      if (current !== token) return;
      data = body;
      loaded = true;
    } catch (err) {
      if (current !== token || err?.name === 'AbortError') return;
      error = err;
    } finally {
      if (current === token) {
        loading = false;
        render();
      }
    }
  }

  function trackSpans(branch) {
    if (!branch.upstream) return [];
    if (branch.gone) return [h('span', { class: 'behind', text: '上游已删除' })];
    const out = [];
    if (branch.ahead > 0) out.push(h('span', { class: 'ahead', text: `领先 ${branch.ahead}` }));
    if (branch.behind > 0) out.push(h('span', { class: 'behind', text: `落后 ${branch.behind}` }));
    if (!branch.ahead && !branch.behind) out.push(h('span', { text: '已同步' }));
    return out;
  }

  function renderBranchRow(branch) {
    return h(
      'button',
      { type: 'button', class: 'row ref-row', title: branch.name, onclick: () => openGraphRef(branch.refName) },
      [
        h('span', { class: 'ref-icon' }, icon('branch', { size: 14 })),
        h('span', { class: 'ref-main' }, [
          h('span', { class: 'ref-line-1' }, [
            h('span', { class: 'ref-name', text: branch.name }),
            branch.head ? h('span', { class: 'mini-pill', text: '当前' }) : null,
            h('span', { class: 'ref-hash', text: branch.shortHash ?? '' }),
          ]),
          h('span', { class: 'ref-line-2' }, [
            branch.upstream
              ? h('span', { class: 'truncate', text: branch.upstream, title: branch.upstream })
              : h('span', { class: 'muted', text: '无上游' }),
            trackSpans(branch),
            h('span', { text: '·' }),
            h('span', { text: relativeTime(branch.date) }),
            branch.subject ? h('span', { class: 'truncate', text: branch.subject, title: branch.subject }) : null,
          ]),
        ]),
      ],
    );
  }

  function renderRemoteRow(remote) {
    return h(
      'button',
      { type: 'button', class: 'row ref-row', title: remote.name, onclick: () => openGraphRef(remote.refName) },
      [
        h('span', { class: 'ref-icon' }, icon('remote', { size: 14 })),
        h('span', { class: 'ref-main' }, [
          h('span', { class: 'ref-line-1' }, [
            h('span', { class: 'ref-name', text: remote.name }),
            h('span', { class: 'ref-hash', text: remote.shortHash ?? '' }),
          ]),
          h('span', { class: 'ref-line-2' }, [
            h('span', { text: relativeTime(remote.date) }),
            remote.subject ? h('span', { class: 'truncate', text: remote.subject, title: remote.subject }) : null,
          ]),
        ]),
      ],
    );
  }

  function renderTagRow(tag) {
    const typeLabel = tag.type === 'tag' ? '注释标签' : tag.type && tag.type !== 'commit' ? tag.type : '';
    return h(
      'button',
      { type: 'button', class: 'row ref-row', title: tag.name, onclick: () => openGraphRef(tag.refName) },
      [
        h('span', { class: 'ref-icon' }, icon('tag', { size: 14 })),
        h('span', { class: 'ref-main' }, [
          h('span', { class: 'ref-line-1' }, [
            h('span', { class: 'ref-name', text: tag.name }),
            typeLabel ? h('span', { class: 'mini-pill', text: typeLabel }) : null,
            h('span', { class: 'ref-hash', text: tag.shortHash ?? '' }),
          ]),
          h('span', { class: 'ref-line-2' }, [
            h('span', { text: relativeTime(tag.date) }),
            tag.subject ? h('span', { class: 'truncate', text: tag.subject, title: tag.subject }) : null,
          ]),
        ]),
      ],
    );
  }

  function renderGroup(group) {
    const items = data?.[group.key] ?? [];
    const collapsed = isCollapsed(`branches:${group.key}`);
    const body = h('div', { class: 'section-body', hidden: collapsed });
    const frag = document.createDocumentFragment();
    if (!items.length) {
      frag.append(h('div', { class: 'group-empty', text: group.empty }));
    } else {
      for (const item of items) {
        frag.append(group.key === 'branches' ? renderBranchRow(item) : group.key === 'remotes' ? renderRemoteRow(item) : renderTagRow(item));
      }
    }
    body.append(frag);
    const head = h(
      'button',
      {
        type: 'button',
        class: 'section-head',
        'aria-expanded': String(!collapsed),
        onclick: (event) => {
          const next = toggleCollapsed(`branches:${group.key}`);
          event.currentTarget.setAttribute('aria-expanded', String(!next));
          body.hidden = next;
        },
      },
      [
        icon('chevron', { size: 12, className: 'chevron' }),
        h('span', { text: group.title }),
        h('span', { class: 'section-count', text: String(items.length) }),
      ],
    );
    return h('section', { class: 'section' }, [head, body]);
  }

  function render() {
    if (!data) {
      if (loading) mount(pane, loadingBlock('正在读取分支…'));
      else if (error) mount(pane, errorBlock(error, () => load()));
      else mount(pane, emptyBlock({ iconName: 'branch', title: '暂无分支信息' }));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const group of GROUPS) frag.append(renderGroup(group));
    if (loading) frag.append(h('div', { class: 'list-footer' }, [h('span', { class: 'spinner' }), h('span', { text: '刷新中…' })]));
    mount(pane, frag);
  }

  return {
    id: 'branches',
    mount(panel) {
      panel.append(pane);
      render();
    },
    async ensureLoaded() {
      if (!loaded && !loading) await load();
    },
    refresh: load,
  };
}
