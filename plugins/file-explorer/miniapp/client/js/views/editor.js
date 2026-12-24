// 编辑区视图（只读）：文本/代码、Markdown 预览、图片、二进制、过大、已删除与错误状态。
import { fetchFile } from '../api.js';
import { h, mount } from '../dom.js';
import { errorInfo, formatBytes, splitPath } from '../format.js';
import { detectLanguage, highlightLine } from '../highlight.js';
import { plural, t } from '../i18n.js';
import { fileIcon, icon } from '../icons.js';
import { isMarkdownPath, renderMarkdown } from '../markdown.js';
import { persisted, saveState } from '../state.js';
import { refreshScrollbars } from '../scrollbar.js';

const MAX_PREVIEW_IMAGES = 24;
const IMAGE_CONCURRENCY = 4;

export function createEditorView({ getSessionId, onStatus, onToast, onRefreshTree, onBack, onOpenFile } = {}) {
  const el = h('div', { class: 'editor' });
  let path = null;
  let file = null;
  let targetLine = null;
  let loading = false;
  let error = null;
  let deleted = false;
  let wrap = Boolean(persisted.wrap);
  let viewMode = persisted.markdownView === 'source' ? 'source' : 'preview';
  let token = 0;
  let controller = null;
  let pendingScroll = null;
  let pendingScrollToLine = false;
  let focusToggleAfterRender = false;
  let imageRun = 0;
  let imageController = null;
  let wrapBtn = null;

  function isMarkdownFile() {
    return Boolean(path) && isMarkdownPath(path) && file?.kind === 'text';
  }

  function isPreviewing() {
    return isMarkdownFile() && viewMode === 'preview';
  }

  function activeScroller() {
    return el.querySelector('.code-scroll, .markdown-scroll');
  }

  function captureScroll() {
    const scroller = activeScroller();
    return scroller ? { top: scroller.scrollTop, left: scroller.scrollLeft } : null;
  }

  function restoreScroll(saved) {
    if (!saved) return;
    const scroller = activeScroller();
    if (!scroller) return;
    scroller.scrollTop = saved.top;
    scroller.scrollLeft = saved.left;
  }

  function scrollToTarget() {
    const scroller = el.querySelector('.code-scroll');
    if (!scroller || !targetLine) return;
    const line = scroller.querySelector('.code-line[data-line="' + targetLine + '"]');
    if (!line) return;
    scroller.scrollTop = Math.max(0, line.offsetTop - scroller.clientHeight / 2 + line.offsetHeight / 2);
  }

  function cancelImageWork() {
    imageRun += 1;
    if (imageController) {
      imageController.abort();
      imageController = null;
    }
  }

  function imageFallbackText(imagePath, alt) {
    const label = t('editor.mdImageUnavailable');
    return (alt ? alt + ' · ' : '') + label + (imagePath ? ' · ' + imagePath : '');
  }

  function imageFallbackNode(imagePath, alt) {
    return h('span', {
      class: 'md-image is-unavailable',
      attrs: { title: imagePath || alt, 'data-md-image-unavailable': imagePath || '' },
      text: imageFallbackText(imagePath, alt),
    });
  }

  function applyImageFallback(placeholder, imagePath, alt) {
    if (!placeholder) return;
    placeholder.removeAttribute('data-md-image');
    placeholder.classList.add('is-unavailable');
    placeholder.setAttribute('data-md-image-unavailable', imagePath || '');
    if (imagePath) placeholder.setAttribute('title', imagePath);
    placeholder.textContent = imageFallbackText(imagePath, alt);
  }

  function startImageHydration() {
    const article = el.querySelector('.markdown-body');
    if (!article) return;
    const placeholders = [...article.querySelectorAll('[data-md-image]')];
    if (!placeholders.length) return;

    const blocked = placeholders.slice(MAX_PREVIEW_IMAGES);
    for (const node of blocked) {
      applyImageFallback(node, node.getAttribute('data-md-image') || '', node.getAttribute('data-md-alt') || '');
    }

    const active = placeholders.slice(0, MAX_PREVIEW_IMAGES);
    const groups = new Map();
    for (const node of active) {
      const imagePath = node.getAttribute('data-md-image') || '';
      const alt = node.getAttribute('data-md-alt') || '';
      if (!imagePath) {
        applyImageFallback(node, '', alt);
        continue;
      }
      if (!groups.has(imagePath)) groups.set(imagePath, []);
      groups.get(imagePath).push(node);
    }
    if (!groups.size) return;

    imageRun += 1;
    const run = imageRun;
    const runController = new AbortController();
    imageController = runController;
    const sessionId = getSessionId();
    if (!sessionId) {
      for (const [imagePath, nodes] of groups) {
        for (const node of nodes) applyImageFallback(node, imagePath, node.getAttribute('data-md-alt') || '');
      }
      if (run === imageRun) imageController = null;
      return;
    }

    const queue = [...groups.entries()];
    let cursor = 0;

    const worker = async () => {
      while (cursor < queue.length) {
        if (run !== imageRun || runController.signal.aborted) return;
        const [imagePath, nodes] = queue[cursor];
        cursor += 1;
        let body = null;
        try {
          body = await fetchFile(sessionId, imagePath, runController.signal);
        } catch {
          body = null;
        }
        if (run !== imageRun || runController.signal.aborted) return;
        const image = body && body.file && body.file.kind === 'image' ? body.file : null;
        const dataUrl = image && typeof image.dataUrl === 'string' ? image.dataUrl : '';
        for (const node of nodes) {
          if (!node.isConnected) continue;
          const alt = node.getAttribute('data-md-alt') || '';
          if (dataUrl.startsWith('data:image/')) {
            const img = h('img', {
              src: dataUrl,
              alt,
              attrs: {
                title: node.getAttribute('title') || alt || imagePath,
                referrerpolicy: 'no-referrer',
                loading: 'lazy',
                decoding: 'async',
              },
            });
            img.addEventListener('error', () => {
              if (!img.isConnected) return;
              img.replaceWith(imageFallbackNode(imagePath, alt));
              refreshScrollbars();
            });
            node.replaceWith(img);
          } else {
            applyImageFallback(node, imagePath, alt);
          }
        }
      }
    };

    const workers = [];
    for (let index = 0; index < Math.min(IMAGE_CONCURRENCY, queue.length); index += 1) {
      workers.push(worker());
    }
    void Promise.all(workers).catch(() => {}).finally(() => {
      if (run === imageRun) imageController = null;
    });
    refreshScrollbars();
  }

  function statusMeta() {
    if (!path) return null;
    return {
      path,
      encoding: file?.kind === 'text' ? String(file.encoding ?? '').toUpperCase() : '',
      lineCount: file?.kind === 'text' ? file.lineCount : null,
      size: file?.size,
      kind: file?.kind ?? null,
    };
  }

  function copyPath() {
    if (!path) return;
    Promise.resolve()
      .then(() => {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        return navigator.clipboard.writeText(path);
      })
      .then(() => onToast?.(t('editor.copied')))
      .catch(() => onToast?.(t('editor.copyFailed')));
  }

  function toggleWrap() {
    wrap = !wrap;
    persisted.wrap = wrap;
    saveState();
    el.querySelector('.code-scroll')?.classList.toggle('is-wrap', wrap);
    wrapBtn?.setAttribute('aria-pressed', String(wrap));
  }

  function toggleMarkdownView() {
    if (!isMarkdownFile()) return;
    viewMode = viewMode === 'preview' ? 'source' : 'preview';
    persisted.markdownView = viewMode;
    saveState({ immediate: true });
    pendingScroll = null;
    pendingScrollToLine = viewMode === 'source' && targetLine != null;
    focusToggleAfterRender = true;
    render();
  }

  function markdownLabels() {
    return {
      taskDone: t('editor.taskDone'),
      taskTodo: t('editor.taskTodo'),
      externalImage: t('editor.mdExternalImage'),
    };
  }

  function renderHeader() {
    const { dir, name } = splitPath(path);
    const previewing = isPreviewing();
    const markdownFile = isMarkdownFile();
    let mdToggle = null;
    if (markdownFile) {
      const showSource = previewing;
      const label = showSource ? t('editor.mdShowSource') : t('editor.mdShowPreview');
      const shortLabel = showSource ? t('editor.mdSourceShort') : t('editor.mdPreviewShort');
      mdToggle = h('button', {
        type: 'button',
        class: 'md-toggle-btn',
        attrs: {
          'data-md-view-toggle': '',
          'aria-label': label,
          title: label,
        },
        onclick: toggleMarkdownView,
      }, [
        icon(showSource ? 'code' : 'eye', { size: 13 }),
        h('span', { class: 'md-toggle-label', text: shortLabel }),
      ]);
    }
    wrapBtn = file?.kind === 'text' && !previewing
      ? h('button', {
        type: 'button',
        class: 'icon-btn',
        attrs: { 'aria-pressed': String(wrap), 'aria-label': t('common.wrap'), title: t('common.wrap') },
        onclick: toggleWrap,
      }, [icon('wrap', { size: 14 })])
      : null;
    return h('div', { class: 'editor-header' }, [
      h('button', {
        type: 'button',
        class: 'icon-btn editor-back',
        attrs: { 'aria-label': t('common.back'), title: t('common.back') },
        onclick: () => onBack?.(),
      }, [icon('back', { size: 15 })]),
      h('span', { class: 'editor-file-icon', 'aria-hidden': 'true' }, fileIcon(name, 'file')),
      h('div', { class: 'breadcrumb', attrs: { title: path } }, [
        dir ? h('span', { class: 'breadcrumb-dir', text: dir + '/' }) : null,
        h('span', { class: 'breadcrumb-name', text: name }),
      ]),
      h('div', { class: 'editor-actions' }, [
        mdToggle,
        wrapBtn,
        h('button', {
          type: 'button',
          class: 'icon-btn',
          attrs: { 'aria-label': t('common.copyPath'), title: t('common.copyPath') },
          onclick: copyPath,
        }, [icon('copy', { size: 13 })]),
      ]),
    ]);
  }

  function stateBlock({ iconName = 'info', title, desc, actions = [], alert = false }) {
    return h('div', { class: 'state-block', attrs: alert ? { role: 'alert' } : null }, [
      h('span', { class: 'state-icon' }, icon(iconName, { size: 22 })),
      h('p', { class: 'state-title', text: title }),
      desc ? h('p', { class: 'state-desc', text: desc }) : null,
      actions.length ? h('div', { class: 'state-actions' }, actions) : null,
    ]);
  }

  function truncationText(f, shown) {
    const total = f.lineCount ?? shown;
    return plural('editor.truncated', total, { shown, total });
  }

  function truncationBanner(f, shown) {
    return h('div', { class: 'code-banner', attrs: { role: 'status' } }, [
      icon('warning', { size: 12 }),
      h('span', { text: truncationText(f, shown) }),
    ]);
  }

  function textView(f) {
    const content = String(f.content ?? '');
    if (!content) {
      return stateBlock({ iconName: 'fileDoc', title: t('editor.emptyFile') });
    }
    const lines = content.split('\n');
    const returned = Number.isFinite(f.returnedLines) ? f.returnedLines : lines.length;
    if (lines.length > 1 && lines[lines.length - 1] === '' && lines.length - 1 === returned) lines.pop();
    const language = detectLanguage(f.name || f.path || path);
    const scroller = h('div', {
      class: 'code-scroll' + (wrap ? ' is-wrap' : ''),
      dataset: { scrollbar: '' },
      attrs: {
        tabindex: '0',
        role: 'region',
        'aria-label': t('editor.contentLabel', { path: f.path || path }),
      },
    });
    if (f.truncated) scroller.append(truncationBanner(f, returned));
    const block = h('div', { class: 'code-block' });
    block.style.setProperty('--line-digits', String(String(lines.length).length));
    // 单次字符串拼装后整体写入；highlightLine 已转义全部动态文本，行号与类名固定。
    const html = new Array(lines.length);
    for (let index = 0; index < lines.length; index += 1) {
      const lineNo = index + 1;
      const lineClass = lineNo === targetLine ? 'code-line is-hit' : 'code-line';
      html[index] = `<div class="${lineClass}" data-line="${lineNo}"><span class="line-no" aria-hidden="true">${lineNo}</span><span class="line-code">${highlightLine(lines[index], language)}</span></div>`;
    }
    block.innerHTML = html.join('');
    scroller.appendChild(block);
    return scroller;
  }

  function markdownPreviewView(f) {
    const content = String(f.content ?? '');
    const sourcePath = f.path || path;
    const scroller = h('div', {
      class: 'markdown-scroll',
      dataset: { scrollbar: '' },
      attrs: {
        tabindex: '0',
        role: 'region',
        'aria-label': t('editor.previewLabel', { path: sourcePath }),
      },
    });
    // renderMarkdown 输出完全转义的安全 HTML；这里只写入渲染器结果。
    scroller.innerHTML = renderMarkdown(content, { sourcePath, labels: markdownLabels() });
    if (f.truncated) {
      const lines = content.split('\n');
      const returned = Number.isFinite(f.returnedLines) ? f.returnedLines : lines.length;
      const banner = truncationBanner(f, returned);
      banner.classList.add('md-banner');
      scroller.prepend(banner);
    }
    return scroller;
  }

  function imageView(f) {
    const meta = h('div', { class: 'image-meta', text: formatBytes(f.size) });
    const img = h('img', {
      src: f.dataUrl,
      alt: f.name || '',
      attrs: { referrerpolicy: 'no-referrer' },
    });
    img.addEventListener('load', () => {
      meta.textContent = t('editor.imageMeta', {
        width: img.naturalWidth,
        height: img.naturalHeight,
        size: formatBytes(f.size),
      });
    });
    img.addEventListener('error', () => {
      meta.textContent = t('errors.unknown.title');
    });
    return h('div', { class: 'image-view' }, [h('div', { class: 'image-frame' }, [img]), meta]);
  }

  function renderBody() {
    if (deleted) {
      return stateBlock({
        iconName: 'warning',
        alert: true,
        title: t('editor.notFoundTitle'),
        desc: t('editor.notFoundDesc'),
        actions: [
          h('button', { type: 'button', class: 'btn', onclick: () => onRefreshTree?.() }, [icon('refresh', { size: 12 }), t('editor.refreshTree')]),
          onBack ? h('button', { type: 'button', class: 'btn', onclick: () => onBack?.() }, [icon('back', { size: 12 }), t('common.back')]) : null,
        ],
      });
    }
    if (error) {
      const info = errorInfo(error);
      return stateBlock({
        iconName: 'warning',
        alert: true,
        title: t('editor.loadErrorTitle'),
        desc: info.message,
        actions: [
          h('button', { type: 'button', class: 'btn', onclick: () => void open(path, { line: targetLine }) }, [icon('refresh', { size: 12 }), t('common.retry')]),
        ],
      });
    }
    if (loading) {
      const skeleton = h('div', { class: 'code-skeleton', attrs: { 'aria-busy': 'true' } });
      for (let index = 0; index < 10; index += 1) skeleton.appendChild(h('div', { class: 'skeleton' }));
      return skeleton;
    }
    if (!file) {
      return h('div', { class: 'editor-empty' }, [
        h('span', { class: 'editor-empty-icon' }, icon('code', { size: 26 })),
        h('p', { class: 'editor-empty-title', text: t('editor.emptyTitle') }),
        h('p', { class: 'editor-empty-hint', text: t('editor.emptyHint') }),
      ]);
    }
    if (file.kind === 'text') {
      const content = String(file.content ?? '');
      if (!content) return stateBlock({ iconName: 'fileDoc', title: t('editor.emptyFile') });
      if (isMarkdownFile() && viewMode === 'preview') return markdownPreviewView(file);
      return textView(file);
    }
    if (file.kind === 'image') return imageView(file);
    if (file.kind === 'too_large') {
      return stateBlock({
        iconName: 'warning',
        title: t('editor.tooLargeTitle'),
        desc: t('editor.tooLargeDesc', { size: formatBytes(file.size), limit: formatBytes(file.limitBytes) }),
      });
    }
    return stateBlock({
      iconName: 'binary',
      title: t('editor.binaryTitle'),
      desc: t('editor.binaryDesc', { size: formatBytes(file.size) }),
    });
  }

  function render() {
    const shouldFocusToggle = focusToggleAfterRender;
    focusToggleAfterRender = false;
    cancelImageWork();
    if (!path) {
      mount(el, h('div', { class: 'editor-empty' }, [
        h('span', { class: 'editor-empty-icon' }, icon('code', { size: 26 })),
        h('p', { class: 'editor-empty-title', text: t('editor.emptyTitle') }),
        h('p', { class: 'editor-empty-hint', text: t('editor.emptyHint') }),
      ]));
      onStatus?.(null);
      refreshScrollbars();
      return;
    }
    mount(el, [renderHeader(), renderBody()]);
    if (pendingScroll) {
      restoreScroll(pendingScroll);
      pendingScroll = null;
    }
    if (pendingScrollToLine) {
      pendingScrollToLine = false;
      scrollToTarget();
    }
    if (isPreviewing()) startImageHydration();
    if (shouldFocusToggle) el.querySelector('.md-toggle-btn')?.focus({ preventScroll: true });
    onStatus?.(statusMeta());
    refreshScrollbars();
  }

  async function open(nextPath, { line = null, silent = false } = {}) {
    if (!nextPath) return { ok: false };
    const different = nextPath !== path;
    path = nextPath;
    // 显式打开（文件树/搜索）总是重置命中行；静默刷新保留当前命中行。
    if (!silent || line != null) targetLine = line ?? null;
    if (!silent) {
      if (line != null && isMarkdownPath(path)) viewMode = 'source';
      else viewMode = persisted.markdownView === 'source' ? 'source' : 'preview';
    }

    controller?.abort();
    const myToken = ++token;
    controller = new AbortController();

    if (silent) {
      pendingScroll = captureScroll();
    } else {
      pendingScroll = null;
      pendingScrollToLine = false;
      if (different) file = null;
      loading = true;
      error = null;
      deleted = false;
      render();
    }

    try {
      const body = await fetchFile(getSessionId(), path, controller.signal);
      if (myToken !== token) return { ok: false, stale: true };
      file = body.file ?? null;
      loading = false;
      error = null;
      deleted = false;
      pendingScrollToLine = !silent && line != null;
      render();
      return { ok: true };
    } catch (caught) {
      if (caught?.name === 'AbortError' || myToken !== token) return { ok: false, aborted: true };
      loading = false;
      if (silent && caught?.code !== 'not_found') {
        pendingScroll = null;
        return { ok: false, code: caught?.code };
      }
      error = caught;
      if (caught?.code === 'not_found') {
        deleted = true;
        file = null;
      } else if (!silent) {
        file = null;
      }
      pendingScrollToLine = false;
      render();
      return { ok: false, code: caught?.code };
    }
  }

  function refresh() {
    if (!path) return Promise.resolve();
    return open(path, { line: targetLine, silent: true });
  }

  function refreshText() {
    pendingScroll = captureScroll();
    render();
  }

  function clear() {
    controller?.abort();
    token += 1;
    cancelImageWork();
    path = null;
    file = null;
    targetLine = null;
    error = null;
    deleted = false;
    loading = false;
    pendingScroll = null;
    pendingScrollToLine = false;
    render();
  }

  function jumpToAnchor(anchor) {
    if (!anchor) return;
    const body = el.querySelector('.markdown-body');
    if (!body) return;
    let heading = null;
    for (const node of body.querySelectorAll('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]')) {
      if (node.id === anchor) {
        heading = node;
        break;
      }
    }
    if (!heading) return;
    heading.scrollIntoView({ block: 'start', inline: 'nearest' });
    heading.focus({ preventScroll: true });
  }

  el.addEventListener('click', (event) => {
    const rawTarget = event.target;
    const target = rawTarget && typeof rawTarget.closest === 'function'
      ? rawTarget.closest('[data-md-file], [data-md-anchor]')
      : null;
    if (!target || !el.contains(target)) return;
    if (target.hasAttribute('data-md-file')) {
      event.preventDefault();
      const nextPath = target.getAttribute('data-md-file');
      if (nextPath) onOpenFile?.(nextPath);
      return;
    }
    const anchor = target.getAttribute('data-md-anchor');
    if (anchor) {
      event.preventDefault();
      jumpToAnchor(anchor);
    }
  });

  render();

  return { element: el, open, refresh, refreshText, clear, getPath: () => path };
}
