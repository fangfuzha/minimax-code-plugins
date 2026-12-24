// 搜索结果视图：防抖、AbortController + 序号丢弃过期响应、名称/内容两种结果。
import { fetchSearch } from '../api.js';
import { h, mount } from '../dom.js';
import { errorInfo, formatBytes } from '../format.js';
import { plural, t } from '../i18n.js';
import { fileIcon, icon } from '../icons.js';
import { refreshScrollbars } from '../scrollbar.js';

const DEBOUNCE = 150;
const MAX_QUERY = 200;

export function createSearchView({ getSessionId, onOpenFile } = {}) {
  const el = h('div', { class: 'view view-search' });
  const head = h('div', { class: 'section-head' });
  const scroll = h('div', {
    class: 'scroll-region',
    dataset: { scrollbar: '' },
    attrs: { 'aria-labelledby': 'search-heading' },
  });
  el.append(head, scroll);

  const state = { query: '', mode: 'name', caseSensitive: false };
  let timer = null;
  let controller = null;
  let sequence = 0;
  let results = null;
  let loading = false;
  let error = null;
  let renderedSignature = null;
  let lastOpenedKey = null;

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
  }

  function summary(body) {
    const files = body.results?.length ?? 0;
    if (body.mode === 'name') {
      return t('search.nameSummary', {
        scannedFiles: plural('count.scannedFile', body.scannedFiles ?? 0),
        files: plural('count.file', files),
      });
    }
    return t('search.contentSummary', {
      matches: plural('count.match', body.totalMatches ?? 0),
      files: plural('count.file', files),
    });
  }

  function renderHead() {
    const title = h('h2', { class: 'section-title', id: 'search-heading', text: t('search.resultsTitle') });
    let status = null;
    if (loading) {
      status = h('span', { class: 'section-status', attrs: { role: 'status' } }, [
        h('span', { class: 'spinner spinner-xs' }),
        t('search.searching'),
      ]);
    } else if (results) {
      status = h('span', { class: 'section-status', text: summary(results) });
    }
    mount(head, [title, status]);
  }

  function highlightText(value, query) {
    const source = String(value ?? '');
    const needleRaw = String(query ?? '');
    if (!needleRaw) return [source];
    const caseSensitive = state.mode === 'content' && state.caseSensitive;
    const haystack = caseSensitive ? source : source.toLowerCase();
    const needle = caseSensitive ? needleRaw : needleRaw.toLowerCase();
    const parts = [];
    let from = 0;
    for (;;) {
      const index = haystack.indexOf(needle, from);
      if (index < 0) break;
      if (index > from) parts.push(source.slice(from, index));
      parts.push(h('mark', {}, [source.slice(index, index + needle.length)]));
      from = index + needle.length;
    }
    if (from < source.length) parts.push(source.slice(from));
    return parts;
  }

  function nameRow(item) {
    return h('button', {
      type: 'button',
      class: 'result-row',
      dataset: { key: `name:${item.path}` },
      attrs: { title: item.path },
      onclick: () => {
        lastOpenedKey = `name:${item.path}`;
        onOpenFile?.(item.path);
      },
    }, [
      h('span', { class: 'result-icon', 'aria-hidden': 'true' }, fileIcon(item.name, 'file')),
      h('span', { class: 'result-main' }, [
        h('span', { class: 'result-name' }, highlightText(item.name, state.query)),
        h('span', { class: 'result-dir' }, item.dir ? highlightText(item.dir, state.query) : t('explorer.root')),
      ]),
      h('span', { class: 'result-size', text: formatBytes(item.size) }),
    ]);
  }

  function matchRow(group, match) {
    const text = String(match.text ?? '');
    const start = Math.max(0, Math.min(Number(match.matchStart) || 0, text.length));
    const length = Math.max(0, Number(match.matchLength) || 0);
    const end = Math.min(text.length, start + length);
    const snippet = h('span', {
      class: `match-snippet${match.truncatedLine ? ' is-truncated' : ''}`,
      attrs: { title: text },
    }, [
      text.slice(0, start),
      h('mark', {}, [text.slice(start, end)]),
      text.slice(end),
    ]);
    return h('button', {
      type: 'button',
      class: 'match-row',
      dataset: { key: `match:${group.path}:${match.line}` },
      attrs: { title: text },
      onclick: () => {
        lastOpenedKey = `match:${group.path}:${match.line}`;
        onOpenFile?.(group.path, match.line);
      },
    }, [
      h('span', { class: 'match-line-no', text: String(match.line) }),
      snippet,
    ]);
  }

  function contentGroup(group) {
    const matches = Array.isArray(group.matches) ? group.matches : [];
    return h('section', { class: 'match-group' }, [
      h('h3', { class: 'match-file' }, [
        h('span', { class: 'match-file-icon', 'aria-hidden': 'true' }, fileIcon(group.name, 'file')),
        h('span', { class: 'match-file-path', attrs: { title: group.path } }, [
          group.dir ? h('span', { class: 'match-file-dir', text: `${group.dir}/` }) : null,
          h('span', { class: 'match-file-name', text: group.name }),
        ]),
        h('span', { class: 'pill pill-muted', text: plural('count.match', matches.length) }),
      ]),
      h('ul', {}, matches.map((match) => h('li', {}, [matchRow(group, match)]))),
    ]);
  }

  function truncationText(reason) {
    const key = `search.truncated.${reason}`;
    const text = t(key);
    return text === key ? t('search.truncated.generic') : text;
  }

  function emptyState(mode) {
    return h('div', { class: 'state-block' }, [
      h('span', { class: 'state-icon' }, icon('search', { size: 22 })),
      h('p', { class: 'state-title', text: t(mode === 'content' ? 'search.empty.content' : 'search.empty.name') }),
      h('p', { class: 'state-desc', text: t('search.empty.hint') }),
    ]);
  }

  function errorState() {
    const info = errorInfo(error);
    return h('div', { class: 'state-block', attrs: { role: 'alert' } }, [
      h('span', { class: 'state-icon' }, icon('warning', { size: 22 })),
      h('p', { class: 'state-title', text: info.title }),
      h('p', { class: 'state-desc', text: info.message }),
      h('div', { class: 'state-actions' }, [
        h('button', { type: 'button', class: 'btn', onclick: () => void run(state.query.trim(), {}) }, [icon('refresh', { size: 12 }), t('common.retry')]),
      ]),
    ]);
  }

  function skeleton() {
    return h('div', { class: 'search-skeleton', attrs: { 'aria-hidden': 'true' } }, [
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton' }),
    ]);
  }

  function resultsContent() {
    const items = Array.isArray(results.results) ? results.results : [];
    if (!items.length) return emptyState(results.mode);
    const nodes = [];
    if (results.truncated) {
      nodes.push(h('div', { class: 'search-notice', attrs: { role: 'status' } }, [
        icon('warning', { size: 12 }),
        h('span', { text: truncationText(results.truncationReason) }),
      ]));
    }
    if (results.mode === 'name') {
      nodes.push(h('ul', { class: 'search-list' }, items.map((item) => h('li', {}, [nameRow(item)]))));
    } else {
      nodes.push(h('div', { class: 'search-list' }, items.map((group) => contentGroup(group))));
    }
    return nodes;
  }

  function render() {
    renderHead();
    const signature = `${state.mode}|${state.caseSensitive}|${state.query.trim()}`;
    const preserve = signature === renderedSignature;
    const scrollTop = scroll.scrollTop;
    const focusKey = document.activeElement?.closest?.('[data-key]')?.dataset.key ?? null;

    scroll.setAttribute('aria-busy', String(loading));
    let content;
    if (error) content = errorState();
    else if (loading) content = skeleton();
    else if (results) content = resultsContent();
    else content = [];
    mount(scroll, content);
    renderedSignature = signature;

    if (preserve) scroll.scrollTop = scrollTop;
    else scroll.scrollTop = 0;
    if (focusKey) {
      const target = [...scroll.querySelectorAll('[data-key]')].find((node) => node.dataset.key === focusKey);
      target?.focus({ preventScroll: true });
    }
    refreshScrollbars();
  }

  async function run(query, { silent = false } = {}) {
    const trimmed = String(query ?? '').trim().slice(0, MAX_QUERY);
    if (!trimmed) {
      cancel();
      sequence += 1;
      results = null;
      error = null;
      loading = false;
      render();
      return;
    }
    const mySequence = ++sequence;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    if (!silent) {
      loading = true;
      error = null;
      render();
    }
    try {
      const body = await fetchSearch(getSessionId(), {
        q: trimmed,
        mode: state.mode,
        caseSensitive: state.mode === 'content' ? state.caseSensitive : false,
      }, signal);
      if (mySequence !== sequence) return;
      results = body;
      error = null;
      loading = false;
      render();
    } catch (caught) {
      if (caught?.name === 'AbortError' || mySequence !== sequence) return;
      loading = false;
      if (silent) return;
      error = caught;
      results = null;
      render();
    }
  }

  function update(next, { immediate = false } = {}) {
    const previous = `${state.query}|${state.mode}|${state.caseSensitive}`;
    if (next && typeof next === 'object') {
      if (typeof next.query === 'string') state.query = next.query.slice(0, MAX_QUERY);
      if (next.mode === 'name' || next.mode === 'content') state.mode = next.mode;
      if (typeof next.caseSensitive === 'boolean') state.caseSensitive = next.caseSensitive;
    }
    if (`${state.query}|${state.mode}|${state.caseSensitive}` !== previous) {
      controller?.abort();
      controller = null;
      sequence += 1;
    }
    const trimmed = state.query.trim();
    if (!trimmed) {
      cancel();
      sequence += 1;
      results = null;
      error = null;
      loading = false;
      render();
      return;
    }
    if (timer) clearTimeout(timer);
    if (immediate) {
      timer = null;
      void run(trimmed, {});
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void run(trimmed, {});
    }, DEBOUNCE);
  }

  function refresh() {
    const trimmed = state.query.trim();
    if (!trimmed) return Promise.resolve();
    return run(trimmed, { silent: true });
  }

  function setVisible(visible) {
    el.hidden = !visible;
    if (visible) refreshScrollbars();
  }

  function focus() {
    if (el.hidden || el.getClientRects().length === 0) return false;
    const nodes = [...scroll.querySelectorAll('[data-key]')];
    if (!nodes.length) return false;
    const target = nodes.find((node) => node.dataset.key === lastOpenedKey) ?? nodes[0];
    target.focus();
    return true;
  }

  function refreshText() {
    render();
  }

  return { element: el, update, refresh, cancel, setVisible, focus, refreshText, run };
}
