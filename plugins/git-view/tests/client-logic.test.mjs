import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const CLIENT_JS = resolve(import.meta.dirname, '../miniapp/client/js');

async function importClientModule(name, suffix = '') {
  const source = await readFile(resolve(CLIENT_JS, name), 'utf8');
  const base64 = Buffer.from(source, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${base64}${suffix}`);
}

const { computeInlineDiff } = await importClientModule('inline-diff.js');
const { buildChangeTree, flattenChangeTree, ancestorDirPaths } = await importClientModule('tree.js');

function joinSegments(segments) {
  return segments.map((segment) => segment.text).join('');
}

function changedText(segments) {
  return segments
    .filter((segment) => segment.changed)
    .map((segment) => segment.text)
    .join('');
}

function unchangedText(segments) {
  return segments
    .filter((segment) => !segment.changed)
    .map((segment) => segment.text)
    .join('');
}

function assertInlineInvariants(oldText, newText, result) {
  assert.equal(joinSegments(result.old), oldText);
  assert.equal(joinSegments(result.new), newText);
  for (const segment of [...result.old, ...result.new]) {
    assert.equal(typeof segment.text, 'string');
    assert.ok(segment.text.length > 0, '分段不应为空字符串');
    assert.equal(typeof segment.changed, 'boolean');
  }
}

test('inline diff：两侧相同文本全部 unchanged', () => {
  const result = computeInlineDiff('same text', 'same text');
  assertInlineInvariants('same text', 'same text', result);
  assert.equal(changedText(result.old), '');
  assert.equal(changedText(result.new), '');
  assert.equal(unchangedText(result.old), 'same text');
  assert.equal(unchangedText(result.new), 'same text');
});

test('inline diff：两侧都为空返回空数组', () => {
  const result = computeInlineDiff('', '');
  assert.deepEqual(result, { old: [], new: [] });
});

test('inline diff：尾部新增（line2 → line2 staged）', () => {
  const result = computeInlineDiff('line2', 'line2 staged');
  assertInlineInvariants('line2', 'line2 staged', result);
  assert.equal(changedText(result.old), '');
  assert.equal(changedText(result.new), ' staged');
  assert.equal(unchangedText(result.old), 'line2');
  assert.equal(unchangedText(result.new), 'line2');
});

test('inline diff：词级替换只标记变更 token', () => {
  const oldText = 'const a = 1';
  const newText = 'const b = 2';
  const result = computeInlineDiff(oldText, newText);
  assertInlineInvariants(oldText, newText, result);
  assert.equal(changedText(result.old), 'a1');
  assert.equal(changedText(result.new), 'b2');
  const oldUnchanged = unchangedText(result.old);
  const newUnchanged = unchangedText(result.new);
  assert.ok(oldUnchanged.includes('const'));
  assert.ok(oldUnchanged.includes('='));
  assert.ok(newUnchanged.includes('const'));
  assert.ok(newUnchanged.includes('='));
  assert.deepEqual(
    result.old.filter((segment) => segment.changed).map((segment) => segment.text),
    ['a', '1'],
  );
  assert.deepEqual(
    result.new.filter((segment) => segment.changed).map((segment) => segment.text),
    ['b', '2'],
  );
});

test('inline diff：标点与数字附近（foo(1, 2) → foo(1, 3)）', () => {
  const oldText = 'foo(1, 2)';
  const newText = 'foo(1, 3)';
  const result = computeInlineDiff(oldText, newText);
  assertInlineInvariants(oldText, newText, result);
  assert.equal(changedText(result.old), '2');
  assert.equal(changedText(result.new), '3');
  assert.equal(unchangedText(result.old), 'foo(1, )');
  assert.equal(unchangedText(result.new), 'foo(1, )');
});

test('inline diff：中文按字匹配（中文测试 → 中文测试通过）', () => {
  const result = computeInlineDiff('中文测试', '中文测试通过');
  assertInlineInvariants('中文测试', '中文测试通过', result);
  assert.equal(changedText(result.old), '');
  assert.equal(changedText(result.new), '通过');
  assert.equal(unchangedText(result.old), '中文测试');
  assert.equal(unchangedText(result.new), '中文测试');
});

test('inline diff：纯新增 / 纯删除 / 一侧为空', () => {
  const added = computeInlineDiff('', 'added');
  assert.deepEqual(added, { old: [], new: [{ text: 'added', changed: true }] });

  const removed = computeInlineDiff('removed', '');
  assert.deepEqual(removed, { old: [{ text: 'removed', changed: true }], new: [] });

  const appended = computeInlineDiff('base', 'base plus');
  assertInlineInvariants('base', 'base plus', appended);
  assert.equal(changedText(appended.old), '');
  assert.equal(changedText(appended.new), ' plus');
  assert.equal(unchangedText(appended.old), 'base');
  assert.equal(unchangedText(appended.new), 'base');
});

test('inline diff：超长行（>600 token）走字符级回退且性能可接受', () => {
  const oldText = 'word '.repeat(700);
  const newText = 'word '.repeat(350) + 'changed ' + 'word '.repeat(350);
  const start = performance.now();
  const result = computeInlineDiff(oldText, newText);
  const elapsed = performance.now() - start;
  assertInlineInvariants(oldText, newText, result);
  assert.equal(changedText(result.old), '');
  assert.equal(changedText(result.new), 'changed ');
  assert.ok(elapsed < 500, `回退耗时应远低于 500ms，实际 ${elapsed.toFixed(1)}ms`);

  const old2 = 'word '.repeat(700);
  const new2 = 'word '.repeat(350) + 'other ' + 'word '.repeat(349);
  const start2 = performance.now();
  const result2 = computeInlineDiff(old2, new2);
  const elapsed2 = performance.now() - start2;
  assertInlineInvariants(old2, new2, result2);
  assert.equal(changedText(result2.old), 'word');
  assert.equal(changedText(result2.new), 'other');
  assert.ok(elapsed2 < 500, `回退耗时应远低于 500ms，实际 ${elapsed2.toFixed(1)}ms`);
});

// ---------- tree ----------

const TREE_ITEMS = [
  { path: 'src/b/z.js' },
  { path: 'src/a.js' },
  'README.md',
  { path: 'src/a/y.js' },
  { path: 'src/a/x.js' },
  { change: { path: 'docs/guide.md' } },
];

test('tree：多层目录构建、排序与后代计数', () => {
  const root = buildChangeTree(TREE_ITEMS);
  assert.equal(root.count, 6);
  assert.deepEqual(root.dirs.map((dir) => dir.name), ['docs', 'src']);
  assert.deepEqual(root.files.map((file) => file.name), ['README.md']);

  const docs = root.dirs[0];
  assert.equal(docs.path, 'docs');
  assert.equal(docs.depth, 0);
  assert.equal(docs.count, 1);
  assert.equal(docs.files[0].name, 'guide.md');
  assert.equal(docs.files[0].depth, 1);
  assert.equal(docs.files[0].path, 'docs/guide.md');

  const src = root.dirs[1];
  assert.equal(src.depth, 0);
  assert.equal(src.count, 4);
  assert.deepEqual(src.dirs.map((dir) => dir.name), ['a', 'b']);
  assert.deepEqual(src.files.map((file) => file.name), ['a.js']);
  assert.equal(src.files[0].depth, 1);

  const a = src.dirs[0];
  assert.equal(a.path, 'src/a');
  assert.equal(a.depth, 1);
  assert.equal(a.count, 2);
  assert.deepEqual(a.files.map((file) => file.name), ['x.js', 'y.js']);
  assert.ok(a.files.every((file) => file.depth === 2));
  assert.equal(a.files[0].path, 'src/a/x.js');

  const b = src.dirs[1];
  assert.equal(b.path, 'src/b');
  assert.equal(b.depth, 1);
  assert.equal(b.count, 1);
  assert.equal(b.files[0].path, 'src/b/z.js');
  assert.equal(b.files[0].depth, 2);

  assert.equal(root.files[0].depth, 0);
  assert.equal(root.files[0].kind, 'file');
});

test('tree：目录在前、文件在后，名称按 numeric+base 排序', () => {
  const root = buildChangeTree([
    'p/z/10.md',
    'p/File10.txt',
    'p/file2.txt',
    'p/z/2.md',
    'p/Alpha.txt',
    'p/a-dir/inner.txt',
  ]);
  const p = root.dirs[0];
  assert.equal(p.name, 'p');
  assert.deepEqual(p.dirs.map((dir) => dir.name), ['a-dir', 'z']);
  assert.deepEqual(p.files.map((file) => file.name), ['Alpha.txt', 'file2.txt', 'File10.txt']);
  const z = p.dirs[1];
  assert.deepEqual(z.files.map((file) => file.name), ['2.md', '10.md']);

  const rows = flattenChangeTree(root);
  const names = rows.map((row) => `${row.kind}:${row.name}`);
  assert.deepEqual(names, [
    'dir:p',
    'dir:a-dir',
    'file:inner.txt',
    'dir:z',
    'file:2.md',
    'file:10.md',
    'file:Alpha.txt',
    'file:file2.txt',
    'file:File10.txt',
  ]);
});

test('tree：flatten 折叠隐藏子树，revealPaths 强制展开', () => {
  const root = buildChangeTree(TREE_ITEMS);
  const collapsed = flattenChangeTree(root, { isCollapsed: (dirPath) => dirPath === 'src/a' });
  assert.deepEqual(
    collapsed.map((row) => `${row.kind}:${row.path}`),
    [
      'dir:docs',
      'file:docs/guide.md',
      'dir:src',
      'dir:src/a',
      'dir:src/b',
      'file:src/b/z.js',
      'file:src/a.js',
      'file:README.md',
    ],
  );
  const collapsedRow = collapsed.find((row) => row.path === 'src/a');
  assert.equal(collapsedRow.kind, 'dir');
  assert.equal(collapsedRow.collapsed, true);
  assert.equal(collapsedRow.count, 2);
  assert.equal(collapsedRow.depth, 1);
  assert.ok(!collapsed.some((row) => row.path === 'src/a/x.js'));
  assert.ok(!collapsed.some((row) => row.path === 'src/a/y.js'));

  const revealed = flattenChangeTree(root, {
    isCollapsed: (dirPath) => dirPath === 'src/a',
    revealPaths: new Set(['src/a']),
  });
  const revealedDir = revealed.find((row) => row.path === 'src/a');
  assert.equal(revealedDir.collapsed, false);
  assert.ok(revealed.some((row) => row.path === 'src/a/x.js'));
  assert.ok(revealed.some((row) => row.path === 'src/a/y.js'));
});

test('tree：选中文件的祖先目录集合强制展开多层折叠', () => {
  const root = buildChangeTree(TREE_ITEMS);
  const ancestors = ancestorDirPaths('src/a/x.js');
  assert.deepEqual(ancestors, ['src', 'src/a']);
  const rows = flattenChangeTree(root, {
    isCollapsed: (dirPath) => dirPath === 'src' || dirPath === 'src/a',
    revealPaths: ancestors,
  });
  assert.ok(rows.some((row) => row.kind === 'file' && row.path === 'src/a/x.js'));
  assert.ok(rows.some((row) => row.kind === 'file' && row.path === 'src/a.js'));
  assert.ok(rows.some((row) => row.kind === 'file' && row.path === 'src/b/z.js'));
  assert.equal(rows.find((row) => row.path === 'src').collapsed, false);
  assert.equal(rows.find((row) => row.path === 'src/a').collapsed, false);
  // 位于未展开父目录内的 reveal 不生效
  const hidden = flattenChangeTree(root, {
    isCollapsed: (dirPath) => dirPath === 'src',
    revealPaths: ['src/a'],
  });
  assert.ok(!hidden.some((row) => row.path === 'src/a'));
  assert.equal(hidden.find((row) => row.path === 'src').collapsed, true);
});

test('tree：祖先路径与空列表', () => {
  assert.deepEqual(ancestorDirPaths('README.md'), []);
  assert.deepEqual(ancestorDirPaths('a/b/c/d.txt'), ['a', 'a/b', 'a/b/c']);
  assert.deepEqual(ancestorDirPaths(''), []);
  const empty = buildChangeTree([]);
  assert.deepEqual(empty.dirs, []);
  assert.deepEqual(empty.files, []);
  assert.equal(empty.count, 0);
  assert.deepEqual(flattenChangeTree(empty), []);
  assert.deepEqual(flattenChangeTree(null), []);
  // 空路径条目被忽略
  assert.equal(buildChangeTree(['', { path: '' }, null]).count, 0);
});

// ---------- state：新增持久化键 ----------

function withStorage(seed) {
  const store = new Map();
  if (seed !== undefined) store.set('git-view:v1', JSON.stringify(seed));
  const localStorage = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
  globalThis.window = { localStorage };
  return store;
}

test('state：diffLayout / changesView 读写、默认值与非法值回退', async () => {
  withStorage({ diffLayout: 'split', changesView: 'tree' });
  const state1 = await importClientModule('state.js', '#loaded');
  state1.loadState();
  assert.equal(state1.getDiffLayout(), 'split');
  assert.equal(state1.getChangesView(), 'tree');
  assert.equal(state1.persisted.diffLayout, 'split');
  assert.equal(state1.persisted.changesView, 'tree');

  withStorage({ diffLayout: 'weird', changesView: 'grid' });
  const state2 = await importClientModule('state.js', '#invalid');
  state2.loadState();
  assert.equal(state2.getDiffLayout(), 'unified');
  assert.equal(state2.getChangesView(), 'list');
  assert.equal(state2.getDiffLayout(), 'unified');
  assert.equal(state2.persisted.diffLayout, 'unified');
  assert.equal(state2.persisted.changesView, 'list');

  const state3 = await importClientModule('state.js', '#setters');
  withStorage();
  assert.equal(state3.getDiffLayout(), 'unified');
  assert.equal(state3.getChangesView(), 'list');
  assert.equal(state3.setDiffLayout('split'), 'split');
  assert.equal(state3.persisted.diffLayout, 'split');
  assert.equal(state3.setDiffLayout('bogus'), 'unified');
  assert.equal(state3.setChangesView('tree'), 'tree');
  assert.equal(state3.persisted.changesView, 'tree');
  assert.equal(state3.setChangesView('bogus'), 'list');
  state3.saveState({ immediate: true });
  const saved = JSON.parse(globalThis.window.localStorage.getItem('git-view:v1'));
  assert.equal(saved.diffLayout, 'unified');
  assert.equal(saved.changesView, 'list');
});

test('state：setCollapsed 写入/清除折叠键并仅在变化时持久化', async () => {
  withStorage();
  const key = 'changesTree:staged:src';
  const state = await importClientModule('state.js', '#setcollapsed');
  assert.equal(state.isCollapsed(key), false);
  assert.equal(state.setCollapsed(key, true), true);
  assert.equal(state.isCollapsed(key), true);
  // 重复设为 true：值不变
  assert.equal(state.setCollapsed(key, true), true);
  // 非 true 值一律视为展开
  assert.equal(state.setCollapsed(key, 'yes'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(state.persisted.collapsed, key), false);
  assert.equal(state.setCollapsed(key, false), false);
  // 展开后再折叠
  assert.equal(state.setCollapsed(key, true), true);
  state.saveState({ immediate: true });
  const saved = JSON.parse(globalThis.window.localStorage.getItem('git-view:v1'));
  assert.equal(saved.collapsed[key], true);
  // 旧键仍走同一存储结构
  state.toggleCollapsed('changes:staged');
  assert.equal(state.isCollapsed('changes:staged'), true);
  assert.equal(state.setCollapsed('changes:staged', false), false);
  assert.equal(state.isCollapsed('changes:staged'), false);
  state.saveState({ immediate: true });
});
