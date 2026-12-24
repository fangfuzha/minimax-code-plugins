import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGit } from '../miniapp/node/lib/git.mjs';
import {
  getChanges,
  getOverview,
  getRefs,
  getRemotes,
  getStashDetail,
  getStashes,
  readGitDir,
  readGitInfo,
  resolveRepo
} from '../miniapp/node/lib/repo.mjs';
import { getCommit, getCommitDiff, getGraph } from '../miniapp/node/lib/commits.mjs';
import { getChangesDiff } from '../miniapp/node/lib/worktree.mjs';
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

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    env: GIT_ENV,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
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

async function buildMiniRepo(repo) {
  await initRepo(repo);
  await writeFile(join(repo, 'a.txt'), 'one\n');
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-qm', 'initial commit']);
  await git(repo, ['remote', 'add', 'origin', 'https://example.com/example.git']);
  await writeFile(join(repo, 'a.txt'), 'one\nstashed\n');
  await git(repo, ['stash', 'push', '-q', '-m', 'wip stash']);
  await writeFile(join(repo, 'a.txt'), 'one\nworking\n');
  await writeFile(join(repo, 'staged.txt'), 'staged\n');
  await git(repo, ['add', 'staged.txt']);
  await writeFile(join(repo, 'untracked.txt'), 'untracked\n');
}

function makeCounter() {
  const calls = [];
  const fn = async (repo, args, options) => {
    calls.push([...args]);
    return runGit(repo, args, options);
  };
  return { fn, calls };
}

function countOf(calls, predicate) {
  return calls.filter(predicate).length;
}

async function makeTempRoot(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function makeHttpContext(workspaceDir, dataDir, sessionCalls, lookup) {
  const controller = new AbortController();
  return {
    controller,
    context: {
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      listen: { host: '127.0.0.1', port: 0 },
      signal: controller.signal,
      logger: { info() {}, warn() {}, error() {} },
      session: {
        get: async (sessionId) => {
          sessionCalls.push(sessionId);
          return lookup(sessionId);
        }
      },
      openExternal: async () => ({ ok: true }),
      capabilities: { has: () => false }
    }
  };
}

// ---------------------------------------------------------------- 并发单飞与 spawn 计数

test('并发 overview + changes：status 与 git 信息单飞，overview 仅 5 次 spawn', { timeout: 90000 }, async (t) => {
  const root = await makeTempRoot(t, 'git-view-perf-');
  const repo = join(root, 'repo');
  await buildMiniRepo(repo);
  const counter = makeCounter();

  const [overview, changes] = await Promise.all([
    getOverview(counter.fn, repo, repo),
    getChanges(counter.fn, repo)
  ]);

  assert.equal(countOf(counter.calls, (args) => args[0] === 'status'), 1);
  assert.equal(countOf(counter.calls, (args) => args.includes('--absolute-git-dir')), 1);
  assert.equal(countOf(counter.calls, (args) => args.includes('--git-path')), 0);
  assert.equal(counter.calls.length, 5, counter.calls.map((args) => args.join(' ')).join('\n'));

  assert.equal(overview.workspace, repo);
  assert.equal(overview.repo.isEmpty, false);
  assert.equal(overview.repo.isBare, false);
  assert.equal(overview.head.branch, 'main');
  assert.equal(overview.counts.stashes, 1);
  assert.deepEqual(overview.remotes, [{
    name: 'origin',
    fetchUrl: 'https://example.com/example.git',
    pushUrl: 'https://example.com/example.git'
  }]);
  assert.equal(overview.counts.staged, 1);
  assert.equal(overview.counts.unstaged, 1);
  assert.equal(overview.counts.untracked, 1);
  assert.equal(changes.head.branch, 'main');
  assert.deepEqual(changes.head, overview.head);
  assert.equal(changes.counts.staged, overview.counts.staged);
  assert.equal(changes.counts.unstaged, overview.counts.unstaged);
  assert.equal(changes.counts.untracked, overview.counts.untracked);
  assert.equal(changes.counts.conflicted, overview.counts.conflicted);
  assert.equal(changes.counts.changesTotal, overview.counts.changesTotal);
  assert.deepEqual(changes.staged.map((item) => item.path), ['staged.txt']);
  assert.deepEqual(changes.unstaged.map((item) => item.path), ['a.txt']);
  assert.deepEqual(changes.untracked.map((item) => item.path), ['untracked.txt']);
  assert.equal(changes.state.operation, 'none');

  // 顺序单请求：overview 自身固定 5 次 spawn（合并探测 + verify HEAD + status + for-each-ref + stash）
  counter.calls.length = 0;
  const single = await getOverview(counter.fn, repo, repo);
  assert.equal(counter.calls.length, 5, counter.calls.map((args) => args.join(' ')).join('\n'));
  assert.equal(countOf(counter.calls, (args) => args[0] === 'status'), 1);
  assert.equal(countOf(counter.calls, (args) => args.includes('--git-path')), 0);
  assert.equal(single.head.branch, overview.head.branch);
  assert.equal(single.repo.gitDir, overview.repo.gitDir);
  assert.equal(single.repo.isEmpty, overview.repo.isEmpty);
  assert.deepEqual(single.remotes, overview.remotes);
  assert.deepEqual(Object.keys(single).sort(), Object.keys(overview).sort());
  assert.deepEqual(Object.keys(single.repo).sort(), Object.keys(overview.repo).sort());

  // 无结果 TTL：完成后顺序调用必须看到最新状态
  await writeFile(join(repo, 'fresh.txt'), 'fresh\n');
  const freshChanges = await getChanges(counter.fn, repo);
  assert.ok(freshChanges.untracked.some((item) => item.path === 'fresh.txt'));
  const freshOverview = await getOverview(counter.fn, repo, repo);
  assert.equal(freshOverview.counts.untracked, 2);
});

test('并发单飞覆盖 refs/stashes/stash/graph/commit/diff 查询', { timeout: 120000 }, async (t) => {
  const root = await makeTempRoot(t, 'git-view-perf-');
  const repo = join(root, 'repo');
  await buildMiniRepo(repo);
  const counter = makeCounter();
  const reset = () => { counter.calls.length = 0; };

  reset();
  const [refs1, refs2] = await Promise.all([getRefs(counter.fn, repo), getRefs(counter.fn, repo)]);
  assert.equal(countOf(counter.calls, (args) => args[0] === 'status'), 1);
  assert.equal(countOf(counter.calls, (args) => args[0] === 'for-each-ref'), 3);
  assert.equal(counter.calls.length, 4);
  assert.deepEqual(refs1, refs2);
  assert.equal(refs1.current, 'main');

  reset();
  const [stashes1, stashes2, detail1, detail2] = await Promise.all([
    getStashes(counter.fn, repo),
    getStashes(counter.fn, repo),
    getStashDetail(counter.fn, repo, 0),
    getStashDetail(counter.fn, repo, 0)
  ]);
  assert.equal(countOf(counter.calls, (args) => args[0] === 'stash' && args[1] === 'list'), 1);
  const showCalls = countOf(counter.calls, (args) => args[0] === 'stash' && args[1] === 'show');
  assert.ok(showCalls >= 1 && showCalls <= 2, 'stash show calls: ' + showCalls);
  assert.deepEqual(stashes1, stashes2);
  assert.equal(stashes1.length, 1);
  assert.deepEqual(detail1, detail2);
  assert.equal(detail1.index, 0);

  reset();
  const [graph1, graph2] = await Promise.all([
    getGraph(counter.fn, repo, { scope: 'all', search: '', skip: 0, limit: 50 }),
    getGraph(counter.fn, repo, { scope: 'all', search: '', skip: 0, limit: 50 })
  ]);
  assert.equal(countOf(counter.calls, (args) => args[0] === 'log'), 1);
  assert.equal(counter.calls.length, 2);
  assert.deepEqual(graph1, graph2);
  assert.equal(graph1.commits.length, 1);

  const hash = await git(repo, ['rev-parse', 'HEAD']);
  reset();
  const [commit1, commit2] = await Promise.all([
    getCommit(counter.fn, repo, hash),
    getCommit(counter.fn, repo, hash)
  ]);
  assert.equal(counter.calls.length, 4);
  assert.deepEqual(commit1, commit2);
  assert.equal(commit1.commit.hash, hash);
  assert.equal(commit1.files.length, 1);

  reset();
  const [commitDiff1, commitDiff2] = await Promise.all([
    getCommitDiff(counter.fn, repo, { hash, path: 'a.txt', oldPath: null }),
    getCommitDiff(counter.fn, repo, { hash, path: 'a.txt', oldPath: null })
  ]);
  assert.equal(counter.calls.length, 2);
  assert.deepEqual(commitDiff1, commitDiff2);
  assert.equal(commitDiff1.path, 'a.txt');
  assert.ok(commitDiff1.hunks.length >= 1);

  reset();
  const [workDiff1, workDiff2] = await Promise.all([
    getChangesDiff(counter.fn, repo, { path: 'staged.txt', side: 'staged' }),
    getChangesDiff(counter.fn, repo, { path: 'staged.txt', side: 'staged' })
  ]);
  assert.equal(counter.calls.length, 1);
  assert.equal(counter.calls[0][0], 'diff');
  assert.deepEqual(workDiff1, workDiff2);
  assert.equal(workDiff1.side, 'staged');
});

// ---------------------------------------------------------------- 解析缓存与 remotes 路径

test('resolveRepo：成功结果按 workspaceDir 缓存，失败不缓存', { timeout: 60000 }, async (t) => {
  const root = await makeTempRoot(t, 'git-view-cache-');
  const repo = join(root, 'repo');
  await initRepo(repo);
  const counter = makeCounter();

  const r1 = await resolveRepo(counter.fn, repo);
  const r2 = await resolveRepo(counter.fn, repo);
  assert.equal(counter.calls.length, 1);
  assert.equal((await realpath(r1)).toLowerCase(), (await realpath(r2)).toLowerCase());
  assert.equal((await realpath(r1)).toLowerCase(), (await realpath(repo)).toLowerCase());

  const repo2 = join(root, 'repo2');
  await initRepo(repo2);
  counter.calls.length = 0;
  const [c1, c2] = await Promise.all([
    resolveRepo(counter.fn, repo2),
    resolveRepo(counter.fn, repo2)
  ]);
  assert.equal(counter.calls.length, 1);
  assert.equal(c1, c2);

  const plain = join(root, 'plain');
  await mkdir(plain, { recursive: true });
  counter.calls.length = 0;
  await assert.rejects(
    () => resolveRepo(counter.fn, plain),
    (error) => error?.code === 'not_a_repo' && error?.status === 422
  );
  assert.equal(counter.calls.length, 1);
  await initRepo(plain);
  const resolved = await resolveRepo(counter.fn, plain);
  assert.equal(counter.calls.length, 2);
  assert.equal((await realpath(resolved)).toLowerCase(), (await realpath(plain)).toLowerCase());
});

test('getRemotes：已知 gitDir 读取 config 零 spawn，缺少信息或读失败回退 rev-parse', { timeout: 60000 }, async (t) => {
  const root = await makeTempRoot(t, 'git-view-remotes-');
  const repo = join(root, 'repo');
  await buildMiniRepo(repo);
  const gitDir = await readGitDir(runGit, repo);
  const counter = makeCounter();
  const expected = [{
    name: 'origin',
    fetchUrl: 'https://example.com/example.git',
    pushUrl: 'https://example.com/example.git'
  }];

  const remotes = await getRemotes(counter.fn, repo, gitDir);
  assert.equal(counter.calls.length, 0);
  assert.deepEqual(remotes, expected);

  const fallback = await getRemotes(counter.fn, repo);
  assert.equal(counter.calls.length, 1);
  assert.equal(counter.calls[0][0], 'rev-parse');
  assert.ok(counter.calls[0].includes('--git-path'));
  assert.deepEqual(fallback, expected);

  const fakeGitDir = join(root, 'fake-git-dir');
  await mkdir(join(fakeGitDir, 'commondir'), { recursive: true });
  counter.calls.length = 0;
  const viaFallback = await getRemotes(counter.fn, repo, fakeGitDir);
  assert.equal(counter.calls.length, 1);
  assert.deepEqual(viaFallback, expected);
});

test('readGitInfo：合并输出异常时回退独立探测', async () => {
  const calls = [];
  const fakeRunGit = async (repo, args) => {
    calls.push(args);
    if (args.length > 3) return { stdout: 'bad-output\n', stderr: '', code: 0, truncated: false };
    if (args.includes('--absolute-git-dir')) return { stdout: 'D:/x/.git\n', stderr: '', code: 0, truncated: false };
    if (args.includes('--is-bare-repository')) return { stdout: 'true\n', stderr: '', code: 0, truncated: false };
    if (args.includes('--git-common-dir')) return { stdout: 'D:/x/.git\n', stderr: '', code: 0, truncated: false };
    throw new Error('unexpected args: ' + args.join(' '));
  };
  const info = await readGitInfo(fakeRunGit, 'D:/x');
  assert.deepEqual(info, { gitDir: 'D:/x/.git', isBare: true, commonDir: 'D:/x/.git' });
  assert.equal(calls.length, 4);
});

// ---------------------------------------------------------------- 链接工作树

test('链接工作树：overview/remotes/changes/graph 正确且合并探测生效', { timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'git-view-wt-'));
  const repo = join(root, 'repo');
  const wt = join(root, 'wt');
  let handle = null;
  t.after(async () => {
    if (handle) {
      try { await handle.dispose(); } catch { /* ignore */ }
    }
    try { await git(repo, ['worktree', 'remove', '--force', wt]); } catch { /* 可能已清理 */ }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await initRepo(repo);
  await writeFile(join(repo, 'file.txt'), 'main\n');
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-qm', 'main commit']);
  await git(repo, ['remote', 'add', 'origin', 'https://example.com/worktree.git']);
  await git(repo, ['worktree', 'add', '-q', '-b', 'wt', wt]);

  const wtGitDir = await readGitDir(runGit, wt);
  assert.match(wtGitDir.replace(/\\/g, '/'), /\/\.git\/worktrees\/wt$/);
  const counter = makeCounter();
  const remotes = await getRemotes(counter.fn, wt, wtGitDir);
  assert.equal(counter.calls.length, 0);
  assert.deepEqual(remotes, [{
    name: 'origin',
    fetchUrl: 'https://example.com/worktree.git',
    pushUrl: 'https://example.com/worktree.git'
  }]);

  counter.calls.length = 0;
  const [overview, changes] = await Promise.all([
    getOverview(counter.fn, wt, wt),
    getChanges(counter.fn, wt)
  ]);
  assert.equal(counter.calls.length, 5, counter.calls.map((args) => args.join(' ')).join('\n'));
  assert.equal(countOf(counter.calls, (args) => args[0] === 'status'), 1);
  assert.equal(countOf(counter.calls, (args) => args.includes('--git-path')), 0);
  assert.equal(overview.repo.name, 'wt');
  assert.equal((await realpath(overview.repo.root)).toLowerCase(), (await realpath(wt)).toLowerCase());
  assert.equal(overview.repo.gitDir, wtGitDir);
  assert.equal(overview.head.branch, 'wt');
  assert.deepEqual(overview.remotes, remotes);
  assert.equal(overview.counts.branches, 2);
  assert.equal(changes.head.branch, 'wt');

  await writeFile(join(wt, 'wt-only.txt'), 'wt\n');
  await writeFile(join(repo, 'main-only.txt'), 'main\n');
  const wtChanges = await getChanges(runGit, wt);
  assert.deepEqual(wtChanges.untracked.map((item) => item.path), ['wt-only.txt']);
  const mainChanges = await getChanges(runGit, repo);
  assert.deepEqual(mainChanges.untracked.map((item) => item.path), ['main-only.txt']);

  const sessionCalls = [];
  const { context } = makeHttpContext(wt, join(root, 'data'), sessionCalls, async (sessionId) => {
    if (sessionId === 'wt') return { sessionId, workspaceDir: wt, isDefaultWorkspace: false };
    const error = new Error('denied');
    error.code = 'NOT_PERMITTED';
    throw error;
  });
  handle = await start(context);
  const base = 'http://127.0.0.1:' + handle.port;
  const fetchApi = async (path) => {
    const url = new URL(path, base);
    url.searchParams.set('sessionId', 'wt');
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };
  const [overviewRes, changesRes, graphRes, refsRes] = await Promise.all([
    fetchApi('/api/overview'),
    fetchApi('/api/changes'),
    fetchApi('/api/graph'),
    fetchApi('/api/refs')
  ]);
  assert.equal(overviewRes.status, 200);
  assert.equal(changesRes.status, 200);
  assert.equal(graphRes.status, 200);
  assert.equal(refsRes.status, 200);
  assert.equal(overviewRes.body.repo.isBare, false);
  assert.equal(overviewRes.body.repo.name, 'wt');
  assert.equal(overviewRes.body.head.branch, 'wt');
  assert.deepEqual(overviewRes.body.remotes, remotes);
  assert.equal(changesRes.body.counts.untracked, 1);
  assert.equal(graphRes.body.commits.length, 1);
  assert.equal(graphRes.body.commits[0].subject, 'main commit');
  assert.equal(refsRes.body.current, 'wt');
  assert.equal(sessionCalls.length, 4);
  await handle.dispose();
  handle = null;
});

// ---------------------------------------------------------------- HTTP 并发与权限校验

test('HTTP 并发 overview+changes：均 200 且每请求校验 session，不缓存权限', { timeout: 90000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'git-view-http-'));
  const repo = join(root, 'repo');
  await buildMiniRepo(repo);
  const sessionCalls = [];
  const { context } = makeHttpContext(repo, join(root, 'data'), sessionCalls, async (sessionId) => {
    if (sessionId === 'ok') return { sessionId, workspaceDir: repo, isDefaultWorkspace: false };
    if (sessionId === 'denied') {
      const error = new Error('denied');
      error.code = 'NOT_PERMITTED';
      throw error;
    }
    const error = new Error('missing');
    error.code = 'NOT_FOUND';
    throw error;
  });
  const handle = await start(context);
  t.after(async () => {
    await handle.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = 'http://127.0.0.1:' + handle.port;
  const api = async (path, sessionId = 'ok') => {
    const url = new URL(path, base);
    url.searchParams.set('sessionId', sessionId);
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };

  const [overviewRes, changesRes, deniedRes] = await Promise.all([
    api('/api/overview'),
    api('/api/changes'),
    api('/api/overview', 'denied')
  ]);
  assert.equal(overviewRes.status, 200);
  assert.equal(changesRes.status, 200);
  assert.equal(overviewRes.body.repo.isBare, false);
  assert.equal(overviewRes.body.head.branch, 'main');
  assert.equal(overviewRes.body.counts.staged, changesRes.body.counts.staged);
  assert.equal(overviewRes.body.counts.unstaged, changesRes.body.counts.unstaged);
  assert.equal(overviewRes.body.counts.untracked, changesRes.body.counts.untracked);
  assert.equal(deniedRes.status, 403);
  assert.equal(deniedRes.body.error, 'session_unavailable');
  assert.equal(deniedRes.body.reason, 'NOT_PERMITTED');
  assert.equal(sessionCalls.length, 3);

  const deniedAgain = await api('/api/overview', 'denied');
  assert.equal(deniedAgain.status, 403);
  assert.equal(deniedAgain.body.reason, 'NOT_PERMITTED');
  const okAgain = await api('/api/overview');
  assert.equal(okAgain.status, 200);
  assert.equal(sessionCalls.length, 5);
});
