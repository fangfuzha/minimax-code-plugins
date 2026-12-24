// unified diff 的 hunk 渲染：统一/双栏视图、行内高亮与工具栏切换。
import { h, mount } from './dom.js';
import { icon } from './icons.js';
import { computeInlineDiff } from './inline-diff.js';
import { getDiffLayout, setDiffLayout } from './state.js';

const diffRoots = new Set();

export function renderDiffStat(diff) {
  const wrap = h('span', { class: 'diff-stat' });
  if (Number.isFinite(diff?.additions) && diff.additions > 0) {
    wrap.append(h('span', { class: 'num-add', text: `+${diff.additions}` }));
  }
  if (Number.isFinite(diff?.deletions) && diff.deletions > 0) {
    wrap.append(h('span', { class: 'num-del', text: `−${diff.deletions}` }));
  }
  if (!wrap.childNodes.length) wrap.append(h('span', { text: '无行数变化' }));
  return wrap;
}

function hunkHeaderText(hunk) {
  return hunk?.header || `@@ -${hunk?.oldStart},${hunk?.oldLines} +${hunk?.newStart},${hunk?.newLines} @@`;
}

function kindFor(type) {
  if (type === 'add') return 'is-add';
  if (type === 'del') return 'is-del';
  if (type === 'noeol') return 'is-noeol';
  return 'is-ctx';
}

function signFor(type) {
  if (type === 'add') return '+';
  if (type === 'del') return '-';
  if (type === 'noeol') return '\\';
  return ' ';
}

function codeChildren(text, inlineInfo) {
  const segments = inlineInfo?.segments;
  if (!segments?.length) return text ?? '';
  const nodes = [];
  for (const segment of segments) {
    if (!segment.text) continue;
    if (segment.changed) {
      nodes.push(h('mark', { class: `diff-hl ${inlineInfo.side}`, text: segment.text }));
    } else {
      nodes.push(segment.text);
    }
  }
  return nodes.length ? nodes : text ?? '';
}

// 同一 hunk 的 lines 数组引用 → 行内差异结果；新 diff 数据是新数组，自动失效。
const hunkInlineCache = new WeakMap();

// 每个 hunk 内连续的 del/add 行成块，按出现顺序配对计算行内差异。
// 返回 Map<lineIndex, { segments, side }>；未配对（含 noeol/ctx）不进入 Map。
function computeHunkInline(lines) {
  if (!Array.isArray(lines)) return new Map();
  const cached = hunkInlineCache.get(lines);
  if (cached) return cached;
  const result = new Map();
  let i = 0;
  while (i < lines.length) {
    const type = lines[i]?.type;
    if (type !== 'add' && type !== 'del') {
      i += 1;
      continue;
    }
    const delIdx = [];
    const addIdx = [];
    while (i < lines.length && (lines[i]?.type === 'del' || lines[i]?.type === 'add')) {
      if (lines[i].type === 'del') delIdx.push(i);
      else addIdx.push(i);
      i += 1;
    }
    const pairs = Math.min(delIdx.length, addIdx.length);
    for (let k = 0; k < pairs; k += 1) {
      const di = delIdx[k];
      const ai = addIdx[k];
      const inline = computeInlineDiff(lines[di].text ?? '', lines[ai].text ?? '');
      result.set(di, { segments: inline.old, side: 'is-del' });
      result.set(ai, { segments: inline.new, side: 'is-add' });
    }
  }
  hunkInlineCache.set(lines, result);
  return result;
}

function renderUnifiedLine(line, inlineInfo) {
  const type = line?.type ?? 'ctx';
  const text = line?.text ?? '';
  return h('div', { class: `diff-line ${kindFor(type)}` }, [
    h('span', { class: 'ln', text: line?.oldNo == null ? '' : String(line.oldNo) }),
    h('span', { class: 'ln', text: line?.newNo == null ? '' : String(line.newNo) }),
    h('span', { class: 'sign', text: signFor(type) }),
    h('span', { class: 'code' }, codeChildren(text, inlineInfo)),
  ]);
}

function renderUnifiedHunk(hunk) {
  const lines = Array.isArray(hunk?.lines) ? hunk.lines : [];
  const inlineMap = computeHunkInline(lines);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i += 1) {
    frag.append(renderUnifiedLine(lines[i], inlineMap.get(i) ?? null));
  }
  const linesEl = h('div', { class: 'diff-lines' }, frag);
  return h('div', { class: 'hunk' }, [
    h('div', { class: 'hunk-header', text: hunkHeaderText(hunk) }),
    linesEl,
  ]);
}

function renderSplitCell({ kindClass, sideClass, lineNo, sign, text, inlineInfo = null }) {
  return h('div', { class: `split-cell ${kindClass} ${sideClass}` }, [
    h('span', { class: 'ln', text: lineNo == null ? '' : String(lineNo) }),
    h('span', { class: 'sign', text: sign }),
    h('span', { class: 'code' }, codeChildren(text, inlineInfo)),
  ]);
}

function splitNoteText(line) {
  const raw = line?.text ?? 'No newline at end of file';
  return raw.startsWith('\\') ? raw : `\\ ${raw}`;
}

function renderSplitHunk(hunk) {
  const lines = Array.isArray(hunk?.lines) ? hunk.lines : [];
  const inlineMap = computeHunkInline(lines);
  const cells = document.createDocumentFragment();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const type = line?.type ?? 'ctx';
    if (type === 'noeol') {
      cells.append(h('div', { class: 'split-note', text: splitNoteText(line) }));
      i += 1;
      continue;
    }
    if (type === 'ctx') {
      const text = line.text ?? '';
      cells.append(
        renderSplitCell({ kindClass: 'is-ctx', sideClass: 'is-left', lineNo: line.oldNo, sign: ' ', text }),
        renderSplitCell({ kindClass: 'is-ctx', sideClass: 'is-right', lineNo: line.newNo, sign: ' ', text }),
      );
      i += 1;
      continue;
    }
    const delIdx = [];
    const addIdx = [];
    while (i < lines.length && (lines[i]?.type === 'del' || lines[i]?.type === 'add')) {
      if (lines[i].type === 'del') delIdx.push(i);
      else addIdx.push(i);
      i += 1;
    }
    const rowCount = Math.max(delIdx.length, addIdx.length);
    for (let k = 0; k < rowCount; k += 1) {
      const di = delIdx[k];
      const ai = addIdx[k];
      if (di != null) {
        const delLine = lines[di];
        cells.append(
          renderSplitCell({
            kindClass: 'is-del',
            sideClass: 'is-left',
            lineNo: delLine.oldNo,
            sign: '-',
            text: delLine.text ?? '',
            inlineInfo: inlineMap.get(di) ?? null,
          }),
        );
      } else {
        cells.append(h('div', { class: 'split-cell is-left split-empty' }));
      }
      if (ai != null) {
        const addLine = lines[ai];
        cells.append(
          renderSplitCell({
            kindClass: 'is-add',
            sideClass: 'is-right',
            lineNo: addLine.newNo,
            sign: '+',
            text: addLine.text ?? '',
            inlineInfo: inlineMap.get(ai) ?? null,
          }),
        );
      } else {
        cells.append(h('div', { class: 'split-cell is-right split-empty' }));
      }
    }
  }
  const grid = h('div', { class: 'split-grid' }, cells);
  return h('div', { class: 'hunk is-split' }, [
    h('div', { class: 'hunk-header', text: hunkHeaderText(hunk) }),
    grid,
  ]);
}

function renderHunks(hunks) {
  const layout = getDiffLayout();
  const frag = document.createDocumentFragment();
  for (const hunk of hunks) {
    frag.append(layout === 'split' ? renderSplitHunk(hunk) : renderUnifiedHunk(hunk));
  }
  return h('div', { class: 'diff-scroll' }, frag);
}

function layoutButton(layout, label, iconName) {
  const pressed = getDiffLayout() === layout;
  return h(
    'button',
    {
      type: 'button',
      class: 'seg-btn',
      'data-diff-layout': layout,
      'aria-pressed': String(pressed),
      title: layout === 'split' ? '左右双栏对比' : '统一视图（行内高亮）',
      onclick: () => {
        if (getDiffLayout() === layout) return;
        setDiffLayout(layout);
        refreshDiffRoots();
      },
    },
    [icon(iconName, { size: 12 }), h('span', { text: label })],
  );
}

function renderLayoutToggle() {
  return h(
    'div',
    { class: 'segmented is-compact diff-layout-toggle', role: 'group', 'aria-label': 'Diff 显示方式' },
    [layoutButton('unified', '统一', 'rows'), layoutButton('split', '双栏', 'columns')],
  );
}

function renderDiffContent(root, diff, emptyText) {
  const nodes = [
    h('div', { class: 'diff-toolbar' }, [
      renderDiffStat(diff),
      diff?.binary ? h('span', { class: 'diff-badge is-warn', text: '二进制' }) : null,
      diff?.truncated ? h('span', { class: 'diff-badge is-warn', text: '已截断' }) : null,
      renderLayoutToggle(),
    ]),
  ];
  if (diff?.binary) {
    nodes.push(h('div', { class: 'diff-empty', text: '二进制文件，无法显示文本差异' }));
  } else {
    const hunks = Array.isArray(diff?.hunks) ? diff.hunks : [];
    if (!hunks.length) nodes.push(h('div', { class: 'diff-empty', text: emptyText }));
    else nodes.push(renderHunks(hunks));
  }
  mount(root, nodes);
}

function refreshDiffRoots() {
  const active = document.activeElement;
  for (const entry of [...diffRoots]) {
    if (!entry.root.isConnected) {
      diffRoots.delete(entry);
      continue;
    }
    const focusLayout =
      active && entry.root.contains(active) && active.dataset ? active.dataset.diffLayout ?? null : null;
    const scroll = entry.root.querySelector('.diff-scroll');
    const scrollLeft = scroll ? scroll.scrollLeft : 0;
    const scrollTop = scroll ? scroll.scrollTop : 0;
    renderDiffContent(entry.root, entry.diff, entry.emptyText);
    const nextScroll = entry.root.querySelector('.diff-scroll');
    if (nextScroll) {
      nextScroll.scrollLeft = scrollLeft;
      nextScroll.scrollTop = scrollTop;
    }
    if (focusLayout) {
      const button = entry.root.querySelector(`.seg-btn[data-diff-layout="${focusLayout}"]`);
      button?.focus({ preventScroll: true });
    }
  }
}

function pruneDetachedRoots() {
  for (const entry of diffRoots) {
    if (!entry.root.isConnected) diffRoots.delete(entry);
  }
}

export function renderDiff(diff, { emptyText = '没有可显示的差异' } = {}) {
  const root = h('div', { class: 'diff' });
  const entry = { root, diff, emptyText };
  diffRoots.add(entry);
  queueMicrotask(pruneDetachedRoots);
  renderDiffContent(root, diff, emptyText);
  return root;
}
