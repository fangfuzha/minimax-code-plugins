import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { layoutLanes, sliceLayout } from '../miniapp/node/lib/graph.mjs';
import { runGit } from '../miniapp/node/lib/git.mjs';
import { start } from '../miniapp/node/server.mjs';

const PLUGIN_ROOT = resolve(import.meta.dirname, '..');
const execFileAsync = promisify(execFile);
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Committer',
  GIT_COMMITTER_EMAIL: 'committer@example.com'
};

async function git(cwd, args, options = {}) {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    env: GIT_ENV,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...options
  });
  return stdout.trim();
}

async function initRepo(repo) {
  await mkdir(repo, { recursive: true });
  await git(repo, ['init', '-q', '-b', 'main']);
  await git(repo, ['config', 'core.autocrlf', 'false']);
  await git(repo, ['config', 'user.name', 'Test']);
  await git(repo, ['config', 'user.email', 'test@example.com']);
}

async function buildScenario(repo) {
  await writeFile(join(repo, 'a.txt'), 'one\n');
  await mkdir(join(repo, 'sub'), { recursive: true });
  await writeFile(join(repo, 'sub', 'nested.txt'), 'nested\n');
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-qm', 'initial commit']);
  const c1 = await git(repo, ['rev-parse', 'HEAD']);
  await git(repo, ['tag', 'v1.0.0']);
  await git(repo, ['tag', '-a', 'v2.0.0', '-m', 'annotated tag']);

  await git(repo, ['checkout', '-qb', 'feature']);
  await writeFile(join(repo, 'b.txt'), 'feature\n');
  await git(repo, ['add', 'b.txt']);
  await git(repo, ['commit', '-qm', 'feature commit']);
  const c2 = await git(repo, ['rev-parse', 'HEAD']);

  await git(repo, ['checkout', '-q', 'main']);
  await writeFile(join(repo, 'c.txt'), 'main\n');
  await git(repo, ['add', 'c.txt']);
  await git(repo, ['commit', '-qm', 'main commit']);
  const c3 = await git(repo, ['rev-parse', 'HEAD']);

  await git(repo, ['merge', '--no-ff', 'feature', '-m', 'merge feature']);
  const c4 = await git(repo, ['rev-parse', 'HEAD']);

  await git(repo, ['mv', 'a.txt', 'renamed.txt']);
  await git(repo, ['commit', '-qm', 'rename a.txt']);
  const c5 = await git(repo, ['rev-parse', 'HEAD']);

  await git(repo, ['remote', 'add', 'origin', 'https://example.com/example.git']);
  await git(repo, ['update-ref', 'refs/remotes/origin/main', c4]);
  await git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);

  await writeFile(join(repo, 'renamed.txt'), 'one\nstashed\n');
  await writeFile(join(repo, 'stash-me.txt'), 'stashed untracked\n');
  await git(repo, ['stash', 'push', '-u', '-m', 'wip stash']);
  const stashHash = await git(repo, ['rev-parse', 'stash@{0}']);

  await writeFile(join(repo, 'renamed.txt'), 'one\nworking change\n');
  await writeFile(join(repo, 'staged.txt'), 'staged\n');
  await git(repo, ['add', 'staged.txt']);
  await writeFile(join(repo, 'untracked.txt'), 'untracked\n');

  return { hashes: { c1, c2, c3, c4, c5 }, stashHash };
}

function makeContext(repo, dataDir) {
  const controller = new AbortController();
  const opened = [];
  return {
    opened,
    context: {
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      listen: { host: '127.0.0.1', port: 0 },
      signal: controller.signal,
      logger: { info() {}, warn() {}, error() {} },
      session: {
        get: async (sessionId) => {
          if (sessionId === 'ok') return { sessionId, workspaceDir: repo, isDefaultWorkspace: false };
          const error = new Error('missing session');
          error.code = 'NOT_FOUND';
          throw error;
        }
      },
      openExternal: async (url) => {
        opened.push(url);
        return { ok: true };
      },
      capabilities: { has: () => false }
    },
    controller
  };
}

/** 建临时目录与仓库、启动服务，并在测试结束时先 dispose 再清理目录。 */
async function startHarness(t, setup) {
  const root = await mkdtemp(join(tmpdir(), 'git-view-'));
  const repo = join(root, 'repo');
  const dataDir = join(root, 'data');
  await initRepo(repo);
  const { context, controller, opened } = makeContext(repo, dataDir);
  const extra = setup ? await setup({ root, repo, dataDir, context }) : {};
  const handle = await start(context);
  t.after(async () => {
    await handle.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { root, repo, dataDir, context, controller, opened, handle, base: 'http://127.0.0.1:' + handle.port, ...extra };
}

async function api(base, path, params = {}) {
  const url = new URL(path, base);
  const query = { sessionId: 'ok', ...params };
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url);
  const body = await response.json();
  return { status: response.status, body, headers: response.headers };
}

async function samePath(a, b) {
  return (await realpath(a)).toLowerCase() === (await realpath(b)).toLowerCase();
}

function createSseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  const waiters = [];
  let buffer = '';
  let done = false;
  let streamError = null;

  const settle = () => {
    for (const waiter of [...waiters]) {
      if (done) {
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.reject(streamError ?? new Error('stream ended'));
        continue;
      }
      const index = events.findIndex(waiter.predicate);
      if (index >= 0) {
        const [event] = events.splice(index, 1);
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(event);
      }
    }
  };
  const pushBlock = (block) => {
    let event = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) return;
    const raw = data.join('\n');
    let parsed = raw;
    try { parsed = JSON.parse(raw); } catch { /* 保留原始文本 */ }
    events.push({ event, data: parsed });
  };
  (async () => {
    try {
      while (true) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (block.trim() === '') continue;
          pushBlock(block);
        }
        settle();
      }
    } catch (error) {
      streamError = error;
    } finally {
      done = true;
      settle();
    }
  })();
  return {
    next(predicate, timeoutMs = 5000) {
      const index = events.findIndex(predicate);
      if (index >= 0) return Promise.resolve(events.splice(index, 1)[0]);
      if (done) return Promise.reject(streamError ?? new Error('stream ended'));
      return new Promise((resolvePromise, rejectPromise) => {
        const waiter = { predicate, resolve: resolvePromise, reject: rejectPromise };
        waiter.timer = setTimeout(() => {
          const at = waiters.indexOf(waiter);
          if (at >= 0) waiters.splice(at, 1);
          rejectPromise(new Error('SSE timeout'));
        }, timeoutMs);
        waiters.push(waiter);
      });
    }
  };
}

// ---------------------------------------------------------------- graph 单测

test('graph 布局：线性历史', () => {
  const commits = [
    { hash: 'a', parents: ['b'] },
    { hash: 'b', parents: ['c'] },
    { hash: 'c', parents: [] }
  ];
  const layout = layoutLanes(commits);
  assert.deepEqual(layout.map((entry) => entry.lane), [0, 0, 0]);
  assert.equal(layout[0].segments.length, 1);
  assert.deepEqual(layout[0].segments[0], { x1: 0, y1: 1, x2: 0, y2: 2, color: 0 });
  assert.deepEqual(layout[2].segments, [{ x1: 0, y1: 0, x2: 0, y2: 1, color: 0 }]);
});

test('graph 布局：分叉、合并与汇合', () => {
  const commits = [
    { hash: 'D', parents: ['B', 'C'] },
    { hash: 'B', parents: ['A'] },
    { hash: 'C', parents: ['A'] },
    { hash: 'A', parents: [] }
  ];
  const layout = layoutLanes(commits);
  assert.equal(layout[0].lane, 0);
  assert.ok(layout[0].segments.some((segment) => segment.y2 === 2 && segment.x2 === 1));
  assert.equal(layout[1].lane, 0);
  assert.ok(layout[1].segments.some((segment) => segment.x1 === 1 && segment.x2 === 1 && segment.y1 === 0));
  assert.equal(layout[2].lane, 1);
  const root = layout[3];
  assert.deepEqual(root.segments.map((segment) => segment.x1).sort(), [0, 1]);
  for (const entry of layout) {
    assert.ok(entry.segments.every((segment) => segment.color >= 0 && segment.color < 8));
  }
});

test('graph 布局：多根与交错历史', () => {
  const commits = [
    { hash: 'x1', parents: ['x0'] },
    { hash: 'y1', parents: ['y0'] },
    { hash: 'x0', parents: [] },
    { hash: 'y0', parents: [] }
  ];
  const layout = layoutLanes(commits);
  assert.deepEqual(layout.map((entry) => entry.lane), [0, 1, 0, 0]);
  assert.ok(layout[2].segments.some((segment) => segment.x1 === 1 && segment.x2 === 0 && segment.y2 === 2));
});

test('graph 布局：分页拼接与一次性布局一致', () => {
  const linear = Array.from({ length: 12 }, (_, index) => ({
    hash: 'h' + index,
    parents: index < 11 ? ['h' + (index + 1)] : []
  }));
  const branched = [
    { hash: 'm', parents: ['a', 'b'] },
    { hash: 'a', parents: ['c'] },
    { hash: 'b', parents: ['c'] },
    { hash: 'c', parents: ['d', 'e'] },
    { hash: 'd', parents: [] },
    { hash: 'e', parents: [] }
  ];
  for (const commits of [linear, branched]) {
    const full = layoutLanes(commits);
    for (const skip of [0, 1, 3, 5]) {
      for (const limit of [1, 2, 4]) {
        assert.deepEqual(sliceLayout(commits, skip, limit), full.slice(skip, skip + limit));
      }
    }
  }
});

// ---------------------------------------------------------------- API 正常路径

test('overview：仓库、HEAD、计数与 remotes', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const { status, body } = await api(env.base, '/api/overview');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.workspace, env.repo);
  assert.ok(await samePath(body.repo.root, env.repo));
  assert.equal(body.repo.name, 'repo');
  assert.ok(await samePath(body.repo.gitDir, join(env.repo, '.git')));
  assert.equal(body.repo.isBare, false);
  assert.equal(body.repo.isEmpty, false);
  assert.equal(body.head.branch, 'main');
  assert.equal(body.head.detached, false);
  assert.equal(body.head.unborn, false);
  assert.equal(body.head.hash, env.hashes.c5);
  assert.equal(body.head.shortHash, env.hashes.c5.slice(0, 7));
  assert.equal(body.head.upstream, null);
  assert.equal(body.head.ahead, null);
  assert.equal(body.head.behind, null);
  assert.equal(body.state.operation, 'none');
  assert.equal(body.counts.branches, 2);
  assert.equal(body.counts.tags, 2);
  assert.equal(body.counts.stashes, 1);
  assert.equal(body.counts.remotes, 1);
  assert.deepEqual(body.counts, {
    staged: 1, unstaged: 1, untracked: 1, conflicted: 0, changesTotal: 3,
    branches: 2, remotes: 1, tags: 2, stashes: 1
  });
  assert.equal(body.remotes.length, 1);
  assert.deepEqual(body.remotes[0], {
    name: 'origin',
    fetchUrl: 'https://example.com/example.git',
    pushUrl: 'https://example.com/example.git'
  });
  assert.equal(body.remoteWebUrl, 'https://example.com/example');
  assert.equal(typeof body.generatedAt, 'number');
});

test('changes：暂存、未暂存、未跟踪混合', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const { status, body } = await api(env.base, '/api/changes');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.head.branch, 'main');
  assert.equal(body.state.operation, 'none');
  assert.deepEqual(body.staged.map((change) => [change.path, change.status]), [['staged.txt', 'A']]);
  assert.deepEqual(body.unstaged.map((change) => [change.path, change.status]), [['renamed.txt', 'M']]);
  assert.deepEqual(body.untracked.map((change) => [change.path, change.status]), [['untracked.txt', '?']]);
  assert.deepEqual(body.conflicted, []);
  assert.deepEqual(body.counts, { staged: 1, unstaged: 1, untracked: 1, conflicted: 0, changesTotal: 3 });
  assert.equal(body.truncated, false);
});

test('refs：本地分支、远程分支与标签', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const { status, body } = await api(env.base, '/api/refs');
  assert.equal(status, 200);
  assert.equal(body.current, 'main');
  assert.equal(body.detached, false);
  const main = body.branches.find((branch) => branch.name === 'main');
  assert.ok(main);
  assert.equal(main.head, true);
  assert.equal(main.upstream, null);
  assert.equal(main.refName, 'refs/heads/main');
  assert.ok(body.branches.some((branch) => branch.name === 'feature' && branch.head === false));
  assert.equal(body.branches[0].name, 'main');
  assert.deepEqual(body.remotes.map((remote) => remote.name), ['origin/main']);
  const light = body.tags.find((tag) => tag.name === 'v1.0.0');
  const annotated = body.tags.find((tag) => tag.name === 'v2.0.0');
  assert.equal(light.type, 'commit');
  assert.equal(light.shortHash, env.hashes.c1.slice(0, 7));
  assert.equal(annotated.type, 'tag');
  assert.equal(annotated.shortHash, env.hashes.c1.slice(0, 7));
});

test('graph：decorations、scope、search 与分页连续性', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const all = await api(env.base, '/api/graph', { limit: 300 });
  assert.equal(all.status, 200);
  assert.equal(all.body.scope, 'all');
  assert.equal(all.body.search, null);
  assert.equal(all.body.commits[0].hash, env.hashes.c5);
  assert.ok(all.body.commits[0].decorations.some((decoration) => decoration.type === 'head' && decoration.name === 'main'));
  const merge = all.body.commits.find((commit) => commit.hash === env.hashes.c4);
  assert.equal(merge.parents.length, 2);
  assert.ok(merge.graph.segments.some((segment) => segment.y2 === 2 && segment.x2 > 0));
  const first = all.body.commits.find((commit) => commit.hash === env.hashes.c1);
  assert.ok(first.decorations.some((decoration) => decoration.type === 'tag' && decoration.name === 'v1.0.0'));
  assert.ok(first.decorations.some((decoration) => decoration.type === 'tag' && decoration.name === 'v2.0.0'));
  for (const commit of all.body.commits) {
    assert.equal(commit.shortHash, commit.hash.slice(0, 7));
    assert.ok(commit.graph.lane >= 0);
  }

  const head = await api(env.base, '/api/graph', { scope: 'head' });
  assert.equal(head.body.commits[0].hash, env.hashes.c5);

  const ref = await api(env.base, '/api/graph', { scope: 'ref', ref: 'refs/heads/feature' });
  assert.equal(ref.body.commits[0].hash, env.hashes.c2);

  const search = await api(env.base, '/api/graph', { search: 'merge' });
  assert.equal(search.body.search, 'merge');
  assert.deepEqual(search.body.commits.map((commit) => commit.hash), [env.hashes.c4]);

  const full = all.body.commits;
  const collected = [];
  for (let skip = 0; skip < full.length; skip += 2) {
    const page = await api(env.base, '/api/graph', { skip, limit: 2 });
    collected.push(...page.body.commits);
    if (!page.body.hasMore) break;
  }
  assert.deepEqual(collected.map((commit) => commit.hash), full.map((commit) => commit.hash));
  assert.deepEqual(collected.map((commit) => commit.graph), full.map((commit) => commit.graph));

  const capped = await api(env.base, '/api/graph', { skip: 4000, limit: 10 });
  assert.equal(capped.body.limit, 0);
  assert.deepEqual(capped.body.commits, []);
  assert.equal(capped.body.hasMore, false);
});

test('commit 与 commit diff：元数据、文件列表、重命名', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const merge = await api(env.base, '/api/commit', { hash: env.hashes.c4.slice(0, 7) });
  assert.equal(merge.status, 200);
  assert.equal(merge.body.commit.hash, env.hashes.c4);
  assert.equal(merge.body.commit.isMerge, true);
  assert.equal(merge.body.commit.parents.length, 2);
  assert.ok(merge.body.commit.parents.every((parent) => /^[0-9a-f]{40}$/.test(parent.hash)));
  assert.equal(merge.body.commit.author.email, 'author@example.com');
  assert.ok(merge.body.stats.files >= 1);
  const added = merge.body.files.find((file) => file.path === 'b.txt');
  assert.ok(added);
  assert.equal(added.status, 'A');
  assert.equal(merge.body.truncated, false);

  const renameCommit = await api(env.base, '/api/commit', { hash: env.hashes.c5 });
  const renamed = renameCommit.body.files.find((file) => file.path === 'renamed.txt');
  assert.ok(renamed);
  assert.equal(renamed.status, 'R');
  assert.equal(renamed.oldPath, 'a.txt');
  assert.match(renamed.score, /^R\d+$/);

  const diff = await api(env.base, '/api/commit/diff', { hash: env.hashes.c1, path: 'a.txt' });
  assert.equal(diff.status, 200);
  assert.equal(diff.body.hash, env.hashes.c1);
  assert.equal(diff.body.path, 'a.txt');
  assert.equal(diff.body.binary, false);
  assert.ok(diff.body.hunks.length > 0);
  assert.ok(diff.body.hunks[0].lines.some((line) => line.type === 'add' && line.text === 'one'));
});

test('changes diff：staged / unstaged / untracked', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const staged = await api(env.base, '/api/changes/diff', { path: 'staged.txt', side: 'staged' });
  assert.equal(staged.status, 200);
  assert.equal(staged.body.side, 'staged');
  assert.equal(staged.body.additions, 1);
  assert.equal(staged.body.hunks[0].oldStart, 0);
  assert.equal(staged.body.hunks[0].lines[0].text, 'staged');

  const unstaged = await api(env.base, '/api/changes/diff', { path: 'renamed.txt', side: 'unstaged' });
  assert.equal(unstaged.status, 200);
  assert.equal(unstaged.body.side, 'unstaged');
  assert.ok(unstaged.body.hunks.some((hunk) => hunk.lines.some((line) => line.type === 'add' && line.text === 'working change')));

  const untracked = await api(env.base, '/api/changes/diff', { path: 'untracked.txt', side: 'untracked' });
  assert.equal(untracked.status, 200);
  assert.equal(untracked.body.binary, false);
  assert.equal(untracked.body.truncated, false);
  assert.equal(untracked.body.additions, 1);
  assert.deepEqual(untracked.body.hunks[0].lines[0], { type: 'add', oldNo: null, newNo: 1, text: 'untracked' });
});

test('stashes 与 stash 详情', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const list = await api(env.base, '/api/stashes');
  assert.equal(list.status, 200);
  assert.equal(list.body.stashes.length, 1);
  const stash = list.body.stashes[0];
  assert.equal(stash.index, 0);
  assert.equal(stash.refName, 'stash@{0}');
  assert.equal(stash.hash, env.stashHash);
  assert.equal(stash.shortHash, env.stashHash.slice(0, 7));
  assert.match(stash.message, /wip stash/);

  const detail = await api(env.base, '/api/stash', { index: 0 });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.index, 0);
  assert.equal(detail.body.truncated, false);
  assert.equal(detail.body.stash.hash, env.stashHash);
  const paths = detail.body.files.map((file) => file.path).sort();
  assert.deepEqual(paths, ['renamed.txt', 'stash-me.txt']);
  const untrackedFile = detail.body.files.find((file) => file.path === 'stash-me.txt');
  assert.equal(untrackedFile.oldPath, null);
  assert.ok(detail.body.files.every((file) => Array.isArray(file.hunks)));
});

// ---------------------------------------------------------------- open-remote

test('open-remote：打开规范化远程地址、剥离凭据且不写仓库', async (t) => {
  const env = await startHarness(t, async ({ repo }) => {
    await buildScenario(repo);
    await git(repo, ['remote', 'set-url', 'origin', 'https://user:ghp_secret@github.com/o/r.git']);
  });
  const indexBefore = await readFile(join(env.repo, '.git', 'index'));
  const headBefore = await readFile(join(env.repo, '.git', 'HEAD'), 'utf8');
  const statusBefore = await git(env.repo, ['status', '--porcelain']);

  // 客户端传入的 url 字段必须被忽略，目标只来自仓库配置
  const response = await fetch(env.base + '/api/open-remote?sessionId=ok&url=https://evil.example/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ url: 'https://evil.example/steal' })
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const body = await response.json();
  assert.deepEqual(body, { ok: true, url: 'https://github.com/o/r' });
  assert.deepEqual(env.opened, ['https://github.com/o/r']);
  assert.ok(env.opened.every((url) => !url.includes('ghp_secret')));
  assert.ok(!JSON.stringify(body).includes('ghp_secret'));

  assert.deepEqual(await readFile(join(env.repo, '.git', 'index')), indexBefore);
  assert.equal(await readFile(join(env.repo, '.git', 'HEAD'), 'utf8'), headBefore);
  assert.equal(await git(env.repo, ['status', '--porcelain']), statusBefore);
  await assert.rejects(access(join(env.repo, '.git', 'index.lock')));
});

test('open-remote：无有效远程 422、opener 失败 502、会话与参数校验', async (t) => {
  const env = await startHarness(t);
  const post = (sessionId, body = {}) => fetch(env.base + '/api/open-remote' + (sessionId === null ? '' : '?sessionId=' + sessionId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body)
  });

  const noRemote = await post('ok');
  assert.equal(noRemote.status, 422);
  assert.deepEqual(await noRemote.json(), {
    ok: false,
    error: 'no_remote_url',
    detail: 'no valid https remote url'
  });
  assert.deepEqual(env.opened, []);

  await git(env.repo, ['remote', 'add', 'origin', 'file:///tmp/repo']);
  const localRemote = await post('ok');
  assert.equal(localRemote.status, 422);
  assert.equal((await localRemote.json()).error, 'no_remote_url');
  assert.deepEqual(env.opened, []);

  await git(env.repo, ['remote', 'set-url', 'origin', 'git@github.com:o/r.git']);
  const original = env.context.openExternal;

  env.context.openExternal = async () => ({ ok: false, reason: 'spawn-failed' });
  const failed = await post('ok');
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { ok: false, error: 'open_failed', detail: 'spawn-failed' });

  env.context.openExternal = async () => { throw new Error('boom'); };
  const thrown = await post('ok');
  assert.equal(thrown.status, 502);
  assert.deepEqual(await thrown.json(), { ok: false, error: 'open_failed', detail: 'boom' });

  env.context.openExternal = async () => false;
  const falsy = await post('ok');
  assert.equal(falsy.status, 502);
  assert.deepEqual(await falsy.json(), { ok: false, error: 'open_failed', detail: 'open failed' });

  env.context.openExternal = original;

  const badSession = await post('nope');
  assert.equal(badSession.status, 403);
  assert.deepEqual(await badSession.json(), { ok: false, error: 'session_unavailable', reason: 'session_not_found' });

  const missingSession = await post(null);
  assert.equal(missingSession.status, 400);
  assert.equal((await missingSession.json()).error, 'bad_request');

  const longSession = await post('x'.repeat(201));
  assert.equal(longSession.status, 400);

  assert.deepEqual(env.opened, []);
});

test('open-remote：方法校验（GET 405 Allow POST；其余写方法 405 Allow GET）', async (t) => {
  const env = await startHarness(t);

  const get = await fetch(env.base + '/api/open-remote?sessionId=ok');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.deepEqual(await get.json(), { ok: false, error: 'method_not_allowed' });

  const postChanges = await fetch(env.base + '/api/changes?sessionId=ok', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(postChanges.status, 405);
  assert.equal(postChanges.headers.get('allow'), 'GET');
  assert.deepEqual(await postChanges.json(), { ok: false, error: 'method_not_allowed' });

  const deleteChanges = await fetch(env.base + '/api/changes?sessionId=ok', { method: 'DELETE' });
  assert.equal(deleteChanges.status, 405);
  assert.equal(deleteChanges.headers.get('allow'), 'GET');

  const putOverview = await fetch(env.base + '/api/overview?sessionId=ok', { method: 'PUT', body: '{}' });
  assert.equal(putOverview.status, 405);
  assert.equal(putOverview.headers.get('allow'), 'GET');

  const putOpen = await fetch(env.base + '/api/open-remote?sessionId=ok', { method: 'PUT', body: '{}' });
  assert.equal(putOpen.status, 405);
  assert.equal(putOpen.headers.get('allow'), 'POST');

  assert.deepEqual(env.opened, []);
});

// ---------------------------------------------------------------- 只读与安全

test('只读：非 GET 405、白名单拒绝写命令、index/HEAD 不变', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const post = await fetch(env.base + '/api/overview?sessionId=ok', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.deepEqual(await post.json(), { ok: false, error: 'method_not_allowed' });

  const forbidden = [
    ['commit', '-m', 'x'],
    ['checkout', 'main'],
    ['add', '.'],
    ['reset', '--hard'],
    ['gc'],
    ['config', 'user.name', 'x'],
    ['stash', 'push'],
    ['stash', 'drop']
  ];
  for (const args of forbidden) {
    await assert.rejects(() => runGit(env.repo, args), /not allowed|only "stash list"/);
  }

  const indexBefore = await readFile(join(env.repo, '.git', 'index'));
  const headBefore = await readFile(join(env.repo, '.git', 'HEAD'), 'utf8');
  const statusBefore = await git(env.repo, ['status', '--porcelain']);

  await api(env.base, '/api/overview');
  await api(env.base, '/api/changes');
  await api(env.base, '/api/refs');
  await api(env.base, '/api/graph');
  await api(env.base, '/api/commit', { hash: env.hashes.c5 });
  await api(env.base, '/api/commit/diff', { hash: env.hashes.c5, path: 'renamed.txt', oldPath: 'a.txt' });
  await api(env.base, '/api/changes/diff', { path: 'staged.txt', side: 'staged' });
  await api(env.base, '/api/changes/diff', { path: 'renamed.txt', side: 'unstaged' });
  await api(env.base, '/api/changes/diff', { path: 'untracked.txt', side: 'untracked' });
  await api(env.base, '/api/stashes');
  await api(env.base, '/api/stash', { index: 0 });
  const open = await fetch(env.base + '/api/open-remote?sessionId=ok', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}'
  });
  assert.equal(open.status, 200);
  assert.deepEqual(await open.json(), { ok: true, url: 'https://example.com/example' });
  assert.deepEqual(env.opened, ['https://example.com/example']);

  assert.deepEqual(await readFile(join(env.repo, '.git', 'index')), indexBefore);
  assert.equal(await readFile(join(env.repo, '.git', 'HEAD'), 'utf8'), headBefore);
  assert.equal(await git(env.repo, ['status', '--porcelain']), statusBefore);
  await assert.rejects(access(join(env.repo, '.git', 'index.lock')));
});

test('安全：路径、hash、ref 与 session 校验', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const badPaths = ['../x', '/absolute', 'C:\\x', 'a\\b', 'a' + String.fromCharCode(0) + 'b', 'a/../../b'];
  for (const path of badPaths) {
    const result = await api(env.base, '/api/changes/diff', { path, side: 'staged' });
    assert.equal(result.status, 400, 'path ' + path);
    assert.equal(result.body.error, 'path_invalid');
  }

  const badHashFormat = await api(env.base, '/api/commit', { hash: 'zz' });
  assert.equal(badHashFormat.status, 400);
  assert.equal(badHashFormat.body.error, 'bad_request');
  const missingCommit = await api(env.base, '/api/commit', { hash: 'deadbeef' });
  assert.equal(missingCommit.status, 404);
  assert.equal(missingCommit.body.error, 'commit_not_found');

  const badRef = await api(env.base, '/api/graph', { scope: 'ref', ref: 'main' });
  assert.equal(badRef.status, 400);
  assert.equal(badRef.body.error, 'bad_ref');
  const traversalRef = await api(env.base, '/api/graph', { scope: 'ref', ref: 'refs/heads/main..x' });
  assert.equal(traversalRef.status, 400);
  assert.equal(traversalRef.body.error, 'bad_ref');

  const unknownSession = await api(env.base, '/api/overview', { sessionId: 'nope' });
  assert.equal(unknownSession.status, 403);
  assert.equal(unknownSession.body.error, 'session_unavailable');
  assert.equal(unknownSession.body.reason, 'session_not_found');
  const missingSession = await api(env.base, '/api/overview', { sessionId: null });
  assert.equal(missingSession.status, 400);

  const sse = await fetch(env.base + '/api/events');
  assert.equal(sse.status, 400);
  assert.match(sse.headers.get('content-type') ?? '', /application\/json/);
  assert.equal((await sse.json()).error, 'bad_request');
});

test('session 错误映射：no_workspace、not_a_repo、拒绝原因', async (t) => {
  const env = await startHarness(t, async ({ repo, root, context }) => {
    const plain = join(root, 'plain');
    await mkdir(plain, { recursive: true });
    context.session = {
      get: async (sessionId) => {
        if (sessionId === 'ok') return { sessionId, workspaceDir: repo, isDefaultWorkspace: false };
        if (sessionId === 'plain') return { sessionId, workspaceDir: plain, isDefaultWorkspace: false };
        if (sessionId === 'empty') return { sessionId, workspaceDir: '', isDefaultWorkspace: false };
        if (sessionId === 'denied') { const error = new Error('denied'); error.code = 'NOT_PERMITTED'; throw error; }
        if (sessionId === 'approval') { const error = new Error('approval'); error.code = 'APPROVAL_REQUIRED'; throw error; }
        if (sessionId === 'weird') { const error = new Error('weird'); error.code = 'SOMETHING_ELSE'; throw error; }
        const error = new Error('missing'); error.code = 'NOT_FOUND'; throw error;
      }
    };
    return { plain };
  });
  assert.equal((await api(env.base, '/api/overview', { sessionId: 'ok' })).status, 200);
  const noWorkspace = await api(env.base, '/api/overview', { sessionId: 'empty' });
  assert.equal(noWorkspace.status, 404);
  assert.equal(noWorkspace.body.error, 'no_workspace');
  const notRepo = await api(env.base, '/api/overview', { sessionId: 'plain' });
  assert.equal(notRepo.status, 422);
  assert.equal(notRepo.body.error, 'not_a_repo');
  assert.equal(notRepo.body.workspace, env.plain);
  const denied = await api(env.base, '/api/overview', { sessionId: 'denied' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.reason, 'NOT_PERMITTED');
  const approval = await api(env.base, '/api/overview', { sessionId: 'approval' });
  assert.equal(approval.status, 403);
  assert.equal(approval.body.reason, 'APPROVAL_REQUIRED');
  const weird = await api(env.base, '/api/overview', { sessionId: 'weird' });
  assert.equal(weird.status, 403);
  assert.equal(weird.body.reason, 'unknown');
  const missing = await api(env.base, '/api/overview', { sessionId: 'missing' });
  assert.equal(missing.status, 403);
  assert.equal(missing.body.reason, 'session_not_found');
});

// ---------------------------------------------------------------- SSE 与生命周期

test('SSE：ready 与工作区变化后的 repo-changed', async (t) => {
  const env = await startHarness(t, ({ repo }) => buildScenario(repo));
  const abort = new AbortController();
  const response = await fetch(env.base + '/api/events?sessionId=ok', { signal: abort.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const stream = createSseReader(response);
  const ready = await stream.next((event) => event.event === 'ready', 5000);
  assert.equal(typeof ready.data.repo, 'string');
  assert.equal(typeof ready.data.at, 'number');

  await writeFile(join(env.repo, 'sse-change.txt'), 'change\n');
  const changed = await stream.next((event) => event.event === 'repo-changed', 8000);
  assert.ok(changed.data.scope === 'git' || changed.data.scope === 'worktree');
  assert.equal(typeof changed.data.at, 'number');
  abort.abort();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
});

test('dispose：2 秒内返回、结束 SSE、端口可重新绑定', async (t) => {
  const env = await startHarness(t);
  const abort = new AbortController();
  const response = await fetch(env.base + '/api/events?sessionId=ok', { signal: abort.signal });
  const stream = createSseReader(response);
  await stream.next((event) => event.event === 'ready', 5000);

  const started = Date.now();
  await env.handle.dispose();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, 'dispose took ' + elapsed + 'ms');
  await assert.rejects(stream.next(() => true, 2000), /stream ended|aborted|ECONNRESET/i);

  const net = createNetServer();
  await new Promise((resolveBind, rejectBind) => {
    net.once('error', rejectBind);
    net.listen(env.handle.port, '127.0.0.1', resolveBind);
  });
  await new Promise((resolveClose) => net.close(resolveClose));
});

test('空仓库：overview 的 isEmpty/unborn 与 graph 空结果', async (t) => {
  const env = await startHarness(t);
  const overview = await api(env.base, '/api/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.body.repo.isEmpty, true);
  assert.equal(overview.body.head.unborn, true);
  assert.equal(overview.body.head.hash, null);
  assert.equal(overview.body.head.branch, 'main');
  assert.equal(overview.body.counts.branches, 0);
  assert.equal(overview.body.remoteWebUrl, null);
  const graph = await api(env.base, '/api/graph');
  assert.equal(graph.status, 200);
  assert.deepEqual(graph.body.commits, []);
  assert.equal(graph.body.hasMore, false);
  const changes = await api(env.base, '/api/changes');
  assert.equal(changes.status, 200);
  assert.equal(changes.body.head.unborn, true);
});

test('静态路由：页面、favicon、越界路径与 404', async (t) => {
  const env = await startHarness(t);
  const page = await fetch(env.base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await page.text()).includes('<'));
  const dashboard = await fetch(env.base + '/dashboard');
  assert.equal(dashboard.status, 200);
  const favicon = await fetch(env.base + '/favicon.ico');
  assert.equal(favicon.status, 204);
  const traversal = await fetch(env.base + '/assets/..%2Findex.html');
  assert.equal(traversal.status, 400);
  const missing = await fetch(env.base + '/assets/nope.js');
  assert.equal(missing.status, 404);
  const unknown = await fetch(env.base + '/unknown');
  assert.equal(unknown.status, 404);
});
