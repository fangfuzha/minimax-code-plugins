import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { messages, plural, setLocale } from '../miniapp/client/js/i18n.js';
import { detectLanguage, escHtml, highlightLine } from '../miniapp/client/js/highlight.js';
import { extOf, formatBytes, splitPath } from '../miniapp/client/js/format.js';
import { isMarkdownPath, renderMarkdown, resolveMarkdownUrl } from '../miniapp/client/js/markdown.js';
import {
  EDITOR_MIN_WIDTH,
  EXPLORER_MAX_WIDTH,
  EXPLORER_MIN_WIDTH,
  PANE_RESIZER_WIDTH,
  clampExplorerWidth,
  defaultExplorerWidth,
  explorerWidthBounds,
  stepExplorerWidth,
} from '../miniapp/client/js/splitter.js';
import {
  PANE_WIDTH_MAX_STORED,
  PANE_WIDTH_MIN_STORED,
  isSafeRelativePath,
  loadState,
  normalizePaneWidth,
  persisted,
} from '../miniapp/client/js/state.js';
import {
  LOAD_CONCURRENCY,
  MAX_CHANGED_PATHS,
  changedParentDirs,
  normalizeChangedPath,
  normalizeChangedPaths,
  parseChangedPayload,
  runConcurrent,
} from '../miniapp/client/js/refresh.js';

const CLIENT = new URL('../miniapp/client/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, CLIENT), 'utf8');
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

function placeholders(value) {
  return [...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

test('i18n: zh/en key sets match, English has no CJK, placeholders agree', () => {
  const zhKeys = Object.keys(messages.zh).sort();
  const enKeys = Object.keys(messages.en).sort();
  assert.deepEqual(enKeys, zhKeys);
  assert.ok(zhKeys.length > 50);
  for (const key of zhKeys) {
    assert.equal(typeof messages.zh[key], 'string', key);
    assert.ok(messages.zh[key].length > 0, key);
    assert.equal(typeof messages.en[key], 'string', key);
    assert.ok(!CJK.test(messages.en[key]), `English value contains CJK: ${key}`);
    assert.deepEqual(placeholders(messages.en[key]), placeholders(messages.zh[key]), `placeholder mismatch: ${key}`);
  }
});

test('i18n: every literal t() key used by the client exists in both dictionaries', () => {
  const modules = [
    'app.js', 'api.js', 'dom.js', 'format.js', 'highlight.js', 'icons.js', 'markdown.js', 'refresh.js', 'scrollbar.js',
    'splitter.js', 'state.js', 'views/explorer.js', 'views/search.js', 'views/editor.js',
  ];
  const used = new Set();
  for (const name of modules) {
    const source = read(`js/${name}`);
    for (const match of source.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)) used.add(match[1]);
  }
  assert.ok(used.size > 20);
  for (const key of used) {
    assert.ok(key in messages.zh, `missing zh key: ${key}`);
    assert.ok(key in messages.en, `missing en key: ${key}`);
  }
});

test('i18n: English count phrases are singular only for 1', () => {
  const bases = ['count.file', 'count.scannedFile', 'count.match', 'count.line', 'status.lines', 'explorer.truncated', 'editor.truncated'];
  for (const base of bases) {
    assert.ok(`${base}.one` in messages.en, `missing ${base}.one`);
    assert.ok(`${base}.other` in messages.en, `missing ${base}.other`);
  }
  setLocale('en');
  assert.equal(plural('count.file', 0), '0 files');
  assert.equal(plural('count.file', 1), '1 file');
  assert.equal(plural('count.file', 2), '2 files');
  assert.equal(plural('count.match', 1), '1 match');
  assert.equal(plural('count.scannedFile', 1), '1 scanned file');
  assert.equal(plural('status.lines', 1), '1 line');
  assert.equal(plural('status.lines', 3), '3 lines');
  assert.equal(plural('explorer.truncated', 1), 'Showing only 1 item');
  assert.equal(plural('editor.truncated', 1, { shown: 1, total: 1 }), 'Showing 1 of 1 line');
  setLocale('zh');
  assert.equal(plural('count.file', 1), '1 个文件');
  assert.equal(plural('count.match', 2), '2 处');
});

test('highlight: escapes arbitrary HTML in every language', () => {
  const html = highlightLine('<script>alert("x")</script>', 'html');
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;'));
  assert.ok(html.includes('&quot;'));

  const js = highlightLine('const x = "<b>&";', 'js');
  assert.ok(!js.includes('<b>'));
  assert.ok(js.includes('&amp;'));
  assert.ok(js.includes('&quot;'));

  const single = highlightLine("const s = '<i>';", 'js');
  assert.ok(!single.includes('<i>'));
  assert.ok(single.includes('&#39;'));

  const md = highlightLine('[x](javascript:alert(1))', 'md');
  const mdText = md.replace(/<span class="tok-[\w-]+">|<\/span>/g, '');
  assert.ok(!mdText.includes('<'), 'markdown text is escaped outside token wrappers');

  assert.equal(escHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
  assert.equal(highlightLine('', 'js'), '');
  assert.equal(highlightLine('', 'plain'), '');
});

test('highlight: emits token spans for each supported family', () => {
  const cases = [
    ['const value = 1;', 'js', 'tok-keyword'],
    ['{"key": true}', 'json', 'tok-property'],
    ['<div class="x">text</div>', 'html', 'tok-tag'],
    ['.item { color: red; }', 'css', 'tok-property'],
    ['# Heading', 'md', 'tok-heading'],
    ['# comment', 'py', 'tok-comment'],
    ['SELECT * FROM users', 'sql', 'tok-keyword'],
  ];
  for (const [code, lang, token] of cases) {
    assert.match(highlightLine(code, lang), new RegExp(token), `${lang}: ${code}`);
  }
  assert.match(highlightLine('plain text', 'plain'), /^plain text$/);
});

test('highlight: detectLanguage maps known extensions and basenames', () => {
  assert.equal(detectLanguage('src/app.ts'), 'ts');
  assert.equal(detectLanguage('views/App.jsx'), 'jsx');
  assert.equal(detectLanguage('package.json'), 'json');
  assert.equal(detectLanguage('Dockerfile'), 'sh');
  assert.equal(detectLanguage('Makefile'), 'sh');
  assert.equal(detectLanguage('.gitignore'), 'plain');
  assert.equal(detectLanguage('README.md'), 'md');
  assert.equal(detectLanguage('scripts/run.sh'), 'sh');
  assert.equal(detectLanguage('no-extension'), 'plain');
  assert.equal(detectLanguage(''), 'plain');
});

test('format: bytes, paths and extensions', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(undefined), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(10 * 1024 * 1024), '10 MB');
  assert.deepEqual(splitPath('a/b/c.txt'), { dir: 'a/b', name: 'c.txt' });
  assert.deepEqual(splitPath('root.txt'), { dir: '', name: 'root.txt' });
  assert.equal(extOf('a/b/Tar.GZ'), 'gz');
  assert.equal(extOf('.env'), '');
});

test('state: persisted paths stay relative and cannot escape the workspace', () => {
  assert.ok(isSafeRelativePath('src/components/app.js'));
  assert.ok(isSafeRelativePath('README.md'));
  assert.ok(!isSafeRelativePath(''));
  assert.ok(!isSafeRelativePath('/etc/passwd'));
  assert.ok(!isSafeRelativePath('C:/Windows'));
  assert.ok(!isSafeRelativePath('../secret'));
  assert.ok(!isSafeRelativePath('a/../../b'));
  assert.ok(!isSafeRelativePath('a\\b'));
  assert.ok(!isSafeRelativePath(` ${'x'.repeat(4097)}`));
});

test('index.html: local assets only, CSP-friendly markup, existing files', () => {
  const html = read('index.html');
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /<meta name="color-scheme" content="light dark" \/>/);
  assert.match(html, /id="custom-scrollbar-layer"/);
  assert.ok(!/https?:\/\//i.test(html), 'no remote URLs');
  assert.ok(!/\sstyle\s*=/i.test(html), 'no inline style attributes');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handlers');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'no inline script body');
  assert.ok(!/<select\b/i.test(html));
  assert.ok(!/<dialog\b/i.test(html));
  assert.ok(!/type="(?:range|color)"/i.test(html));

  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((ref) => ref.startsWith('/assets/'));
  assert.ok(refs.length >= 6, 'css files and app entry are linked');
  for (const ref of refs) {
    assert.ok(existsSync(new URL(ref.slice('/assets/'.length), CLIENT)), `missing asset: ${ref}`);
  }
});

test('CSS: token-driven colors, reduced motion, no remote resources', () => {
  const files = ['tokens', 'base', 'layout', 'components', 'views'];
  const css = Object.fromEntries(files.map((name) => [name, read(`css/${name}.css`)]));
  for (const [name, source] of Object.entries(css)) {
    assert.ok(!/https?:\/\//i.test(source), `${name}: no remote URLs`);
  }
  for (const name of ['base', 'layout', 'components', 'views']) {
    assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css[name]), `${name}: no hardcoded hex colors`);
    assert.ok(!/rgba?\(/i.test(css[name]), `${name}: no hardcoded rgb colors`);
  }
  assert.match(css.base, /prefers-reduced-motion/);
  assert.match(css.components, /--mcode-scroll-thumb/);
  assert.match(css.components, /custom-scrollbar-thumb/);
  assert.match(css.tokens, /--mcode-code-keyword/);
  assert.match(css.tokens, /data-theme='dark'/);
  assert.match(css.views, /\.breadcrumb \{[^}]*flex: 1 1 auto/s);
});

test('JS: module boundaries, safety, persistence key and a11y hooks', () => {
  const modules = [
    'app.js', 'api.js', 'dom.js', 'format.js', 'highlight.js', 'i18n.js', 'icons.js', 'markdown.js',
    'refresh.js', 'scrollbar.js', 'splitter.js', 'state.js', 'views/explorer.js', 'views/search.js', 'views/editor.js',
  ];
  for (const name of modules) {
    const source = read(`js/${name}`);
    assert.ok(!/\beval\s*\(/.test(source), `${name}: no eval`);
    assert.ok(!/new\s+Function\s*\(/.test(source), `${name}: no Function constructor`);
    const withoutSvgNamespace = source.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
    assert.ok(!/https?:\/\//i.test(withoutSvgNamespace), `${name}: no remote URLs`);
  }
  for (const name of ['highlight.js', 'i18n.js', 'format.js']) {
    const source = read(`js/${name}`);
    assert.ok(!/\bwindow\s*\./.test(source), `${name}: no window access`);
    assert.ok(!/\bdocument\s*\./.test(source), `${name}: no document access`);
  }
  assert.match(read('js/state.js'), /file-explorer\.view\.v1/);
  assert.match(read('js/views/explorer.js'), /role: 'tree'/);
  assert.match(read('js/views/explorer.js'), /'aria-level'/);
  assert.match(read('js/views/explorer.js'), /'aria-expanded'/);
  assert.match(read('js/views/search.js'), /aria-busy/);
  const appSource = read('js/app.js');
  assert.match(appSource, /radiogroup/);
  assert.match(appSource, /Promise\.resolve\(stateResult\)/);
  assert.match(appSource, /\{ onError:/);
  assert.match(appSource, /normalizeDisposer/);
  assert.match(appSource, /disposable\.dispose\(\)/);
  assert.match(read('js/views/editor.js'), /AbortController/);
  assert.match(read('js/views/editor.js'), /if \(!silent \|\| line != null\) targetLine = line \?\? null/);
  assert.match(read('js/views/search.js'), /function focus\(\)/);
  assert.match(appSource, /searchView\?\.focus\?\.\(\)/);
  assert.match(read('js/views/search.js'), /AbortController/);
  assert.match(read('js/api.js'), /workspace-changed/);
});

test('markdown: headings, setext, inline formatting, code spans, hard breaks and hr', () => {
  const html = renderMarkdown([
    '# Heading One',
    '',
    'Setext Title',
    '============',
    '',
    'Sub Title',
    '---------',
    '',
    'A *em* **strong** _em2_ __strong2__ ~~del~~ snake_case_name.',
    '',
    'Use \x60a < b & "c"\x60 here.',
    '',
    'line one  ',
    'line two\\',
    'line three',
    '',
    '---',
    '',
    '###### Deep',
  ].join('\n'));
  assert.match(html, /^<article class="markdown-body">/);
  assert.ok(html.endsWith('</article>'));
  assert.match(html, /<h1 id="heading-one" tabindex="-1">Heading One<\/h1>/);
  assert.match(html, /<h1 id="setext-title" tabindex="-1">Setext Title<\/h1>/);
  assert.match(html, /<h2 id="sub-title" tabindex="-1">Sub Title<\/h2>/);
  assert.match(html, /<h6 id="deep" tabindex="-1">Deep<\/h6>/);
  assert.match(html, /<em>em<\/em>/);
  assert.match(html, /<strong>strong<\/strong>/);
  assert.match(html, /<em>em2<\/em>/);
  assert.match(html, /<strong>strong2<\/strong>/);
  assert.match(html, /<del>del<\/del>/);
  assert.ok(html.includes('snake_case_name'));
  assert.ok(!html.includes('<em>snake'));
  assert.match(html, /<code>a &lt; b &amp; &quot;c&quot;<\/code>/);
  assert.match(html, /<p>line one<br \/>\nline two<br \/>\nline three<\/p>/);
  assert.match(html, /<hr \/>/);
});

test('markdown: duplicate slugs, fenced/indented code, block quotes', () => {
  const dup = renderMarkdown('# Same\n\n# Same\n\n## Same');
  assert.match(dup, /id="same"/);
  assert.match(dup, /id="same-2"/);
  assert.match(dup, /id="same-3"/);

  const code = renderMarkdown('\x60\x60\x60js title="app.js"\nconst x = "<tag>"; // <script>\n\x60\x60\x60\n\n~~~py\ndef f():\n    return 1\n~~~');
  assert.match(code, /<div class="md-code-block"><div class="md-code-lang">js<\/div><pre class="md-code" data-scrollbar tabindex="0"><code>/);
  assert.match(code, /tok-keyword/);
  assert.ok(code.includes('&lt;tag&gt;'));
  assert.ok(code.includes('&lt;script&gt;'));
  assert.ok(!code.includes('<script'));
  assert.match(code, /md-code-lang">py</);

  const indented = renderMarkdown('    const a = 1;\n    <b>x</b>');
  assert.match(indented, /<pre class="md-code" data-scrollbar tabindex="0"><code>/);
  assert.ok(indented.includes('&lt;b&gt;x&lt;/b&gt;'));

  const nested = renderMarkdown('> outer\n>\n> > inner');
  assert.match(nested, /<blockquote><p>outer<\/p><blockquote><p>inner<\/p><\/blockquote><\/blockquote>/);
});

test('markdown: lists, ordered start, task markers and aligned tables', () => {
  const nested = renderMarkdown('- one\n  - nested\n- two\n\n3. three\n4. four');
  assert.match(nested, /<ul><li><p>one<\/p><ul><li>nested<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(nested, /<ol start="3"><li>three<\/li><li>four<\/li><\/ol>/);

  const tasks = renderMarkdown('- [ ] todo\n- [x] done', { labels: { taskDone: 'DONE', taskTodo: 'TODO' } });
  assert.ok(!/<input/i.test(tasks));
  assert.match(tasks, /<ul class="md-task-list">/);
  assert.match(tasks, /class="md-task is-todo" role="img" aria-label="TODO"/);
  assert.match(tasks, /class="md-task is-done" role="img" aria-label="DONE"/);
  assert.match(tasks, /<span class="md-task-box" aria-hidden="true"><\/span>/);

  const table = renderMarkdown('| Name | Mid | Right |\n| :--- | :---: | ---: |\n| a | \x60b\x60 | c |');
  assert.match(table, /<div class="md-table-wrap" data-scrollbar tabindex="0">/);
  assert.match(table, /<th class="md-align-left">Name<\/th><th class="md-align-center">Mid<\/th><th class="md-align-right">Right<\/th>/);
  assert.match(table, /<td class="md-align-left">a<\/td><td class="md-align-center"><code>b<\/code><\/td><td class="md-align-right">c<\/td>/);
});

test('markdown: links, reference links, autolinks, bare URLs and images', () => {
  const source = [
    '[Example](https://example.com/a?b=1 "Title & <x>")',
    '',
    '[Guide](./guide.md)',
    '',
    '[Root](/root/doc.md)',
    '',
    '[Encoded](my%20file.md?x=1#frag)',
    '',
    '[Escape](../../secret.md)',
    '',
    '[Ref][docs] ![Logo](./logo.png "Logo title") ![Remote](https://cdn.example.com/a.png "Pic")',
    '',
    'Visit <https://auto.example.com/x> and https://bare.example.com/path).',
    '',
    '[docs]: https://example.com/docs "Docs Title"',
    '',
    '[pic]: ./pic.png',
    '',
    '![Ref pic][pic]',
  ].join('\n');
  const html = renderMarkdown(source, { sourcePath: 'docs/README.md', labels: { externalImage: 'EXT' } });
  assert.match(html, /<a class="md-link" href="https:\/\/example\.com\/a\?b=1" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" title="Title &amp; &lt;x&gt;">Example<\/a>/);
  assert.match(html, /<button type="button" class="md-link" data-md-file="docs\/guide\.md">Guide<\/button>/);
  assert.match(html, /<button type="button" class="md-link" data-md-file="root\/doc\.md">Root<\/button>/);
  assert.match(html, /<button type="button" class="md-link" data-md-file="docs\/my file\.md">Encoded<\/button>/);
  assert.ok(!html.includes('secret.md'));
  assert.ok(html.includes('Escape'));
  assert.match(html, /<a class="md-link" href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" title="Docs Title">Ref<\/a>/);
  assert.ok(!html.includes('[docs]:'));
  assert.match(html, /<span class="md-image" data-md-image="docs\/logo\.png" data-md-alt="Logo" title="Logo title">Logo<\/span>/);
  assert.match(html, /<a class="md-image md-image-external" data-md-image-external="https:\/\/cdn\.example\.com\/a\.png" title="Pic · EXT" href="https:\/\/cdn\.example\.com\/a\.png" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Remote<\/a>/);
  assert.ok(!/<img[^>]*\bsrc\s*=\s*["']?https?:/i.test(html));
  assert.match(html, /data-md-image="docs\/pic\.png" data-md-alt="Ref pic"/);
  assert.match(html, /<a class="md-link" href="https:\/\/auto\.example\.com\/x" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">https:\/\/auto\.example\.com\/x<\/a>/);
  assert.match(html, /<a class="md-link" href="https:\/\/bare\.example\.com\/path" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">https:\/\/bare\.example\.com\/path<\/a>\)\./);
});

test('markdown: raw HTML is escaped and unsafe URLs are dropped', () => {
  const raw = renderMarkdown([
    '<script>alert("x")</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="https://evil.example.com"></iframe>',
    '<a href="javascript:alert(1)" onclick="alert(2)">raw</a>',
    '<img alt="a > b" onerror=alert(3)>',
  ].join('\n\n'));
  assert.ok(!/<\/?(?:script|iframe|object|embed|style|form|svg|img)\b/i.test(raw), 'no raw dangerous tags');
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(raw), 'no event handler attributes');
  assert.ok(!/<[a-z][^>]*\sstyle\s*=/i.test(raw), 'no inline style attributes');
  assert.ok(!/on[a-z]+\s*=/i.test(raw), 'no raw event-handler assignments');
  assert.ok(!/javascript:/i.test(raw), 'no raw javascript scheme');
  assert.ok(raw.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(raw.includes('&lt;img src&#61;x onerror&#61;alert(1)&gt;'));
  assert.ok(raw.includes('&lt;svg onload&#61;alert(1)&gt;'));
  assert.ok(raw.includes('&lt;a href&#61;&quot;javascript&#58;alert(1)&quot; onclick&#61;&quot;alert(2)&quot;&gt;raw&lt;/a&gt;'));

  for (const dest of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'mailto:a@b.com',
    '//evil.example.com/x',
    'https://user:pass@evil.example.com/x',
    'https://user@evil.example.com/x',
  ]) {
    const html = renderMarkdown('[label](' + dest + ')\n\n![pic](' + dest + ')');
    assert.ok(!/<a\b/i.test(html), dest + ': no anchor');
    assert.ok(!/<button\b/i.test(html), dest + ': no file button');
    assert.ok(!/<img\b/i.test(html), dest + ': no image');
    assert.ok(!/<\/?(?:script|svg|iframe|object|style|form)\b/i.test(html), dest + ': no raw tags');
    assert.ok(!/<[a-z][^>]*\s(href|src|style|on[a-z]+)\s*=/i.test(html), dest + ': no unsafe attrs');
    assert.ok(html.includes('label'), dest + ': label remains');
  }

  const safe = renderMarkdown('[ext](https://example.com/x)\n\n[file](./a.md)\n\n![img](./a.png)\n\n- [x] done');
  assert.ok(!/<(?:input|select|textarea|dialog|object|embed|iframe)\b/i.test(safe));
  assert.ok(!/contenteditable/i.test(safe));
  assert.ok(!/\sstyle\s*=/i.test(safe));
  assert.match(safe, /<a class="md-link" href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">ext<\/a>/);
  assert.match(safe, /<button type="button" class="md-link" data-md-file="a\.md">file<\/button>/);
});

test('markdown: isMarkdownPath and resolveMarkdownUrl', () => {
  assert.ok(isMarkdownPath('README.md'));
  assert.ok(isMarkdownPath('docs/Guide.Markdown'));
  assert.ok(isMarkdownPath('notes/a.mdown'));
  assert.ok(isMarkdownPath('notes/a.mkd'));
  assert.ok(isMarkdownPath('notes/a.mkdn'));
  assert.ok(!isMarkdownPath('notes/a.txt'));
  assert.ok(!isMarkdownPath('.md'));
  assert.ok(!isMarkdownPath(''));

  assert.deepEqual(resolveMarkdownUrl('docs/README.md', 'https://example.com/x?y=1#z'), { kind: 'external', url: 'https://example.com/x?y=1#z' });
  assert.deepEqual(resolveMarkdownUrl('README.md', 'http://example.com'), { kind: 'external', url: 'http://example.com/' });
  assert.equal(resolveMarkdownUrl('docs/README.md', 'https://user:pass@example.com/x'), null);
  assert.equal(resolveMarkdownUrl('docs/README.md', 'https://user@example.com/x'), null);
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'mailto:a@b.com', 'blob:https://x', 'vbscript:x', 'ftp://example.com/x', '//evil.example.com/x', '/\\evil', 'docs\\file.md', 'docs/\u0000x.md', '', '   ']) {
    assert.equal(resolveMarkdownUrl('docs/README.md', bad), null, bad);
  }
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', './guide.md'), { kind: 'file', path: 'docs/guide.md' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', '../index.md'), { kind: 'file', path: 'index.md' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', 'sub/./a/../b.md'), { kind: 'file', path: 'docs/sub/b.md' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', '/root/x.md'), { kind: 'file', path: 'root/x.md' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', 'my%20file.md'), { kind: 'file', path: 'docs/my file.md' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', 'guide.md?x=1#frag'), { kind: 'file', path: 'docs/guide.md' });
  assert.equal(resolveMarkdownUrl('docs/README.md', '../../etc/passwd'), null);
  assert.equal(resolveMarkdownUrl('docs/README.md', '%2e%2e/%2e%2e/x'), null);
  assert.equal(resolveMarkdownUrl('docs/README.md', 'bad%ZZ.md'), null);
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', '#My Heading'), { kind: 'anchor', anchor: 'my-heading' });
  assert.deepEqual(resolveMarkdownUrl('docs/README.md', '#%E4%B8%AD%E6%96%87'), { kind: 'anchor', anchor: '中文' });
  assert.equal(resolveMarkdownUrl('docs/README.md', '#'), null);
});

test('splitter: bounds, clamping, defaults and keyboard steps', () => {
  assert.equal(EXPLORER_MIN_WIDTH, 200);
  assert.equal(EXPLORER_MAX_WIDTH, 600);
  assert.equal(EDITOR_MIN_WIDTH, 360);
  assert.equal(PANE_RESIZER_WIDTH, 6);

  assert.deepEqual(explorerWidthBounds(760), { min: 200, max: 394 });
  assert.deepEqual(explorerWidthBounds(1180), { min: 200, max: 600 });
  assert.deepEqual(explorerWidthBounds(500), { min: 200, max: 200 });
  assert.deepEqual(explorerWidthBounds(undefined), { min: 200, max: 200 });

  assert.equal(clampExplorerWidth(100, 760), 200);
  assert.equal(clampExplorerWidth(500, 760), 394);
  assert.equal(clampExplorerWidth(1000, 760), 394);
  assert.equal(clampExplorerWidth(500, 1180), 500);
  assert.equal(clampExplorerWidth(999, 1180), 600);
  assert.equal(clampExplorerWidth(300.6, 1180), 301);
  assert.equal(clampExplorerWidth(undefined, 1180), 200);

  assert.equal(defaultExplorerWidth(1180), 300);
  assert.equal(defaultExplorerWidth(760), 243);
  assert.equal(defaultExplorerWidth(500), 230);

  const wide = { mainWidth: 1180 };
  assert.deepEqual(stepExplorerWidth(300, 'ArrowLeft', wide), { width: 284, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'ArrowRight', wide), { width: 316, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'ArrowLeft', { mainWidth: 1180, shiftKey: true }), { width: 252, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'ArrowRight', { mainWidth: 1180, shiftKey: true }), { width: 348, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'Home', wide), { width: 200, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'End', wide), { width: 600, reset: false });
  assert.deepEqual(stepExplorerWidth(420, 'Enter', wide), { width: 300, reset: true });
  assert.deepEqual(stepExplorerWidth(420, ' ', wide), { width: 300, reset: true });
  assert.equal(stepExplorerWidth(300, 'PageUp', wide), null);

  const narrow = { mainWidth: 760 };
  assert.deepEqual(stepExplorerWidth(380, 'ArrowRight', narrow), { width: 394, reset: false });
  assert.deepEqual(stepExplorerWidth(380, 'ArrowRight', { mainWidth: 760, shiftKey: true }), { width: 394, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'End', narrow), { width: 394, reset: false });
  assert.deepEqual(stepExplorerWidth(300, 'Home', narrow), { width: 200, reset: false });
});

test('state: paneWidth and markdownView persistence validation', () => {
  assert.equal(normalizePaneWidth(null), null);
  assert.equal(normalizePaneWidth(undefined), null);
  assert.equal(normalizePaneWidth('300'), null);
  assert.equal(normalizePaneWidth(NaN), null);
  assert.equal(normalizePaneWidth(Infinity), null);
  assert.equal(normalizePaneWidth(320.4), 320);
  assert.equal(normalizePaneWidth(50), PANE_WIDTH_MIN_STORED);
  assert.equal(normalizePaneWidth(99999), PANE_WIDTH_MAX_STORED);
  assert.ok('paneWidth' in persisted);
  assert.ok(!('explorerWidth' in persisted));

  const previous = globalThis.window;
  try {
    globalThis.window = {
      localStorage: {
        getItem: () => JSON.stringify({ markdownView: 'bogus', paneWidth: 99999 }),
        setItem() {},
      },
    };
    loadState();
    assert.equal(persisted.markdownView, 'preview');
    assert.equal(persisted.paneWidth, PANE_WIDTH_MAX_STORED);

    globalThis.window = {
      localStorage: {
        getItem: () => JSON.stringify({ markdownView: 'source', paneWidth: '320' }),
        setItem() {},
      },
    };
    loadState();
    assert.equal(persisted.markdownView, 'source');
    assert.equal(persisted.paneWidth, null);

    globalThis.window = {
      localStorage: {
        getItem: () => JSON.stringify({ markdownView: 'preview', paneWidth: 460 }),
        setItem() {},
      },
    };
    loadState();
    assert.equal(persisted.markdownView, 'preview');
    assert.equal(persisted.paneWidth, 460);

    globalThis.window = {
      localStorage: {
        getItem: () => '{bad json',
        setItem() {},
      },
    };
    loadState();
    assert.equal(persisted.markdownView, 'preview');
    assert.equal(persisted.paneWidth, null);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('i18n: markdown and resizer keys exist in both locales', () => {
  const keys = [
    'layout.resizerLabel', 'layout.resizerHint', 'layout.explorerWidthValue', 'layout.explorerWidthReset',
    'editor.previewLabel', 'editor.mdShowSource', 'editor.mdShowPreview', 'editor.mdSourceShort',
    'editor.mdPreviewShort', 'editor.mdExternalImage', 'editor.mdImageUnavailable', 'editor.taskDone', 'editor.taskTodo',
  ];
  for (const key of keys) {
    assert.ok(key in messages.zh, 'missing zh ' + key);
    assert.ok(key in messages.en, 'missing en ' + key);
  }
  assert.ok(!CJK.test(messages.en['layout.resizerHint']));
});

test('static: resizer separator markup, CSS tokens and markdown/resizer wiring', () => {
  const html = read('index.html');
  assert.match(html, /id="pane-resizer"[^>]*role="separator"[^>]*aria-orientation="vertical"/);
  assert.match(html, /id="pane-resizer"[^>]*aria-controls="explorer-pane"/);
  assert.match(html, /class="pane-resizer"[^>]*tabindex="0"/);
  assert.ok(!/\sstyle\s*=/i.test(html));
  assert.ok(!/\son[a-z]+\s*=/i.test(html));

  const tokens = read('css/tokens.css');
  const layout = read('css/layout.css');
  const views = read('css/views.css');
  assert.match(tokens, /--mcode-pane-resizer-width:\s*6px;/);
  assert.match(layout, /\.app\.is-wide \.pane-explorer \{[^}]*var\(--explorer-width, clamp\(230px, 32%, 300px\)\)/s);
  assert.match(layout, /\.app\.is-narrow \.pane-resizer \{ display: none; \}/);
  assert.match(layout, /\.pane-resizer \{[^}]*touch-action: none;/s);
  assert.match(layout, /cursor:\s*col-resize/);
  assert.match(layout, /\.pane-editor \{[^}]*min-width:\s*0;/s);
  assert.ok(!/margin:\s*0\s+-/.test(layout), 'resizer must not use negative margins');
  for (const selector of ['.md-toggle-btn', '.markdown-scroll', '.markdown-body', '.md-code', '.md-table-wrap', '.md-task', '.md-image']) {
    assert.ok(views.includes(selector), 'missing CSS selector ' + selector);
  }

  const md = read('js/markdown.js');
  assert.ok(!/\bwindow\s*\./.test(md), 'markdown renderer must stay DOM-free');
  assert.ok(!/\bdocument\s*\./.test(md), 'markdown renderer must stay DOM-free');
  assert.ok(!/\bstyle\s*=/i.test(md), 'renderer must not emit inline styles');

  const editor = read('js/views/editor.js');
  assert.match(editor, /isMarkdownPath/);
  assert.match(editor, /renderMarkdown/);
  assert.match(editor, /data-md-image/);
  assert.match(editor, /data-md-file/);
  assert.match(editor, /data-md-anchor/);
  assert.match(editor, /MAX_PREVIEW_IMAGES/);
  assert.match(editor, /IMAGE_CONCURRENCY/);
  assert.match(editor, /AbortController/);
  assert.ok(!/contenteditable/i.test(editor));

  const app = read('js/app.js');
  assert.match(app, /paneWidth/);
  assert.match(app, /bindPaneResizer/);
  assert.match(app, /explorerWidthBounds/);
  assert.match(app, /--explorer-width/);
  assert.match(app, /syncResizerAria/);

  const splitter = read('js/splitter.js');
  assert.match(splitter, /EXPLORER_MIN_WIDTH = 200/);
  assert.match(splitter, /EXPLORER_MAX_WIDTH = 600/);
  assert.match(splitter, /EDITOR_MIN_WIDTH = 360/);
  assert.match(splitter, /PANE_RESIZER_WIDTH = 6/);
  assert.match(splitter, /setPointerCapture/);
  assert.match(splitter, /dblclick/);
});

test('explorer: state-aware collapse/expand-all toggle, icon and i18n keys', () => {
  assert.equal(messages.zh['common.expandAll'], '展开全部');
  assert.equal(messages.en['common.expandAll'], 'Expand all');
  assert.equal(messages.zh['explorer.expandLimit'], '最多展开 {count} 个文件夹，其余保持折叠');
  assert.equal(messages.en['explorer.expandLimit'], 'Expanded the first {count} folders; the rest stay collapsed');
  assert.ok(!CJK.test(messages.en['explorer.expandLimit']));

  const icons = read('js/icons.js');
  assert.match(icons, /\bexpand:\s*\[/);
  assert.match(icons, /\bcollapse:\s*\[/);

  const explorer = read('js/views/explorer.js');
  assert.match(explorer, /const MAX_EXPANDED = 200;/);
  assert.match(explorer, /onToggleAll/);
  assert.match(explorer, /toggleBtn\.dataset\.mode = mode/);
  assert.match(explorer, /toggleBtn\.disabled = disabled/);
  assert.match(explorer, /expandedCount > 0 \? 'collapse' : 'expand'/);
  assert.match(explorer, /mode === 'expand' && dirCount === 0/);
  assert.match(explorer, /'aria-expanded': String\(isExpanded\)/);
  assert.match(explorer, /common\.expandAll/);
  assert.match(explorer, /async function expandAll\(\)/);
  assert.match(explorer, /function collapseAll\(\) \{\s*expandToken \+= 1;/);
  assert.match(explorer, /loadDir\(path, \{ silent: true \}\)/);
  assert.match(explorer, /onToast\?\.\(t\('explorer\.expandLimit', \{ count: MAX_EXPANDED \}\)\)/);
  assert.match(explorer, /if \(limitHit\) onToast/);

  const app = read('js/app.js');
  const call = app.match(/createExplorerView\(\{[\s\S]*?\}\);/);
  assert.ok(call, 'createExplorerView call exists');
  assert.match(call[0], /onToast:\s*toast/);
});


test('refresh: changed paths validation, payload parsing and parent dir mapping', () => {
  assert.equal(normalizeChangedPath('docs/a.md'), 'docs/a.md');
  assert.equal(normalizeChangedPath('README.md'), 'README.md');
  for (const bad of ['', '/etc/passwd', '../secret', 'a/../b', 'a\\b', './a', 'a//b', 'a/', ' a', 'a\u0000b', 'x'.repeat(513), 'C:/x', null, 42]) {
    assert.equal(normalizeChangedPath(bad), null, String(bad));
  }
  assert.deepEqual(normalizeChangedPaths(['src/a.js', 'src/a.js', 'docs/b.md']), ['src/a.js', 'docs/b.md']);
  assert.equal(normalizeChangedPaths([]), null);
  assert.equal(normalizeChangedPaths('src/a.js'), null);
  assert.equal(normalizeChangedPaths(Array.from({ length: MAX_CHANGED_PATHS + 1 }, (_, index) => `f${index}.txt`)), null);
  assert.equal(normalizeChangedPaths(['ok.txt', '../bad']), null);

  assert.deepEqual(parseChangedPayload({ at: 1, paths: ['README.md', 'docs/a.md'] }), { full: false, paths: ['README.md', 'docs/a.md'] });
  const fullPayloads = [
    null,
    undefined,
    {},
    { at: 1 },
    { paths: [] },
    { paths: 'docs/a.md' },
    { paths: ['../x'] },
    { paths: ['ok', 5] },
    { paths: Array.from({ length: MAX_CHANGED_PATHS + 1 }, (_, index) => `f${index}.txt`) },
  ];
  for (const payload of fullPayloads) {
    assert.deepEqual(parseChangedPayload(payload), { full: true, paths: [] }, JSON.stringify(payload));
  }

  assert.deepEqual(changedParentDirs(['README.md', 'docs/a.md', 'docs/sub/b.md', 'other/c.md']), ['', 'docs', 'docs/sub', 'other']);
  assert.deepEqual(changedParentDirs(['../bad', 'docs/x.md']), ['docs']);
  assert.deepEqual(changedParentDirs([]), []);
});

test('refresh: runConcurrent bounds parallelism and visits every item', async () => {
  const items = Array.from({ length: 23 }, (_, index) => index);
  const seen = [];
  let active = 0;
  let peak = 0;
  await runConcurrent(items, LOAD_CONCURRENCY, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    seen.push(item);
    active -= 1;
  });
  assert.ok(peak <= LOAD_CONCURRENCY && peak > 1, 'peak ' + peak);
  assert.deepEqual([...seen].sort((a, b) => a - b), items);
  await runConcurrent([], LOAD_CONCURRENCY, () => {
    throw new Error('should not run');
  });
});

test('perf: concurrent/incremental tree refresh, render skip, parallel refresh and lazy scrollbar wiring', () => {
  const explorer = read('js/views/explorer.js');
  assert.match(explorer, /LOAD_CONCURRENCY/);
  assert.match(explorer, /runConcurrent\(/);
  assert.match(explorer, /EXPAND_RENDER_INTERVAL = 120/);
  assert.match(explorer, /function rowSignature\(/);
  assert.match(explorer, /renderedSignature === signature/);
  assert.match(explorer, /function refreshChanged\(/);
  assert.match(explorer, /changedParentDirs\(/);
  assert.match(explorer, /normalizeChangedPaths\(changedPaths\)/);
  assert.match(explorer, /async function refreshAll\(\{ changedPaths = null, full = false \} = \{\}\)/);
  assert.ok(!/EXPAND_RENDER_BATCH/.test(explorer), 'old per-batch full rebuild removed');

  const app = read('js/app.js');
  assert.match(app, /parseChangedPayload\(payload\)/);
  assert.match(app, /Promise\.all\(tasks\.map\(\(task\) => task\.catch\(\(\) => \{\}\)\)\)/);
  assert.match(app, /SSE_DEBOUNCE = 180/);
  assert.match(app, /refreshQueued/);
  assert.match(app, /scheduleRefresh\(0, \{ full: true \}\)/);
  assert.match(app, /refreshAll\(\{ manual: true, full: true \}\)/);

  const search = read('js/views/search.js');
  assert.match(search, /const DEBOUNCE = 150;/);
  assert.match(search, /return run\(trimmed, \{ silent: true \}\)/);

  const editor = read('js/views/editor.js');
  assert.match(editor, /block\.innerHTML = html\.join\(''\)/);
  assert.ok(!/code\.innerHTML = highlightLine/.test(editor), 'no per-line innerHTML');

  const views = read('css/views.css');
  assert.ok(!/content-visibility/.test(views), 'no content-visibility (causes scroll jank and wrong scrollWidth on long code files)');
  for (const cssFile of ['tokens', 'base', 'layout', 'components', 'views']) {
    assert.ok(!/content-visibility/.test(read(`css/${cssFile}.css`)), `${cssFile}.css: no content-visibility`);
  }

  const scrollbar = read('js/scrollbar.js');
  assert.ok(!/querySelectorAll\('\[data-scrollbar\]'\)/.test(scrollbar), 'no eager scrollbar scan');
  assert.ok(!/MutationObserver/.test(scrollbar), 'no eager mutation scan');
  assert.match(scrollbar, /'pointermove'/);
  assert.match(scrollbar, /'wheel'/);
  assert.match(scrollbar, /'scroll'/);
  assert.match(scrollbar, /capture: true/);
});


