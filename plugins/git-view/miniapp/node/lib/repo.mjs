import { readFile } from 'node:fs/promises';
import { basename, join, resolve as resolvePath } from 'node:path';
import { ApiError } from './errors.mjs';
import { GitError } from './git.mjs';
import { FIELD, RECORD, shortHash, splitRecords } from './format.mjs';
import { parseStatus, readHeadState } from './status.mjs';
import { parseMultiFilePatch } from './diff.mjs';
import { remoteWebUrl } from './remote-url.mjs';
import { identityKey, singleFlight } from './coalesce.mjs';

export async function readStatus(runGit, repo) {
  const key = `status:${identityKey(runGit)}:${repo}`;
  return singleFlight(key, () => readStatusCore(runGit, repo));
}

async function readStatusCore(runGit, repo) {
  const result = await runGit(
    repo,
    ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
    { maxBytes: 16 * 1024 * 1024 }
  );
  return parseStatus(result.stdout);
}

const REPO_CACHE_TTL_MS = 30000;
const REPO_CACHE_MAX = 64;
const repoCache = new Map();

function readRepoCache(workspaceDir) {
  const entry = repoCache.get(workspaceDir);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    repoCache.delete(workspaceDir);
    return null;
  }
  // 命中后刷新为最近使用
  repoCache.delete(workspaceDir);
  repoCache.set(workspaceDir, entry);
  return entry.root;
}

function writeRepoCache(workspaceDir, root) {
  if (repoCache.has(workspaceDir)) repoCache.delete(workspaceDir);
  repoCache.set(workspaceDir, { root, expiresAt: Date.now() + REPO_CACHE_TTL_MS });
  while (repoCache.size > REPO_CACHE_MAX) {
    const oldest = repoCache.keys().next().value;
    if (oldest === undefined) break;
    repoCache.delete(oldest);
  }
}

async function resolveRepoUncached(runGit, workspaceDir) {
  try {
    const result = await runGit(workspaceDir, ['rev-parse', '--show-toplevel']);
    const root = result.stdout.trim();
    if (root === '') throw new ApiError(422, 'not_a_repo', null, { workspace: workspaceDir });
    return root;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof GitError) {
      if (error.code === 'git_unavailable') throw new ApiError(500, 'git_unavailable');
      if (error.code === 'git_timeout') throw new ApiError(504, 'git_timeout');
      throw new ApiError(422, 'not_a_repo', null, { workspace: workspaceDir });
    }
    throw error;
  }
}

/** 用会话给出的 workspaceDir 解析真实仓库根；不信任客户端路径。成功结果按 workspaceDir 短 TTL 缓存。 */
export async function resolveRepo(runGit, workspaceDir) {
  const cached = readRepoCache(workspaceDir);
  if (cached !== null) return cached;
  try {
    return await singleFlight(`resolve:${identityKey(runGit)}:${workspaceDir}`, async () => {
      const root = await resolveRepoUncached(runGit, workspaceDir);
      writeRepoCache(workspaceDir, root);
      return root;
    });
  } catch (error) {
    repoCache.delete(workspaceDir);
    throw error;
  }
}

const GIT_INFO_ARGS = ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--is-bare-repository', '--git-common-dir'];

function parseGitInfo(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/);
  const gitDir = (lines[0] ?? '').trim();
  const bare = (lines[1] ?? '').trim();
  const commonDir = (lines[2] ?? '').trim();
  if (!gitDir || (bare !== 'true' && bare !== 'false') || !commonDir) return null;
  return { gitDir, isBare: bare === 'true', commonDir };
}

/** 一次 rev-parse 取 gitDir / isBare / commonDir；并发共享。输出结构异常时回退独立探测。 */
export async function readGitInfo(runGit, repo) {
  const key = `gitinfo:${identityKey(runGit)}:${repo}`;
  return singleFlight(key, async () => {
    const result = await runGit(repo, GIT_INFO_ARGS);
    const info = parseGitInfo(result.stdout);
    if (info) return info;
    const [gitDirResult, bareResult, commonResult] = await Promise.all([
      runGit(repo, ['rev-parse', '--absolute-git-dir']),
      runGit(repo, ['rev-parse', '--is-bare-repository']),
      runGit(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    ]);
    return {
      gitDir: gitDirResult.stdout.trim(),
      isBare: bareResult.stdout.trim() === 'true',
      commonDir: commonResult.stdout.trim()
    };
  });
}

export async function readGitDir(runGit, repo) {
  const info = await readGitInfo(runGit, repo);
  return info.gitDir;
}

async function hasHead(runGit, repo) {
  try {
    await runGit(repo, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.code === 'git_failed') return false;
    throw error;
  }
}

function unquoteConfigValue(value) {
  const text = value.trim();
  if (!(text.startsWith('"') && text.endsWith('"') && text.length >= 2)) return text;
  const body = text.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = body[++i];
    if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === undefined) break;
    else out += next;
  }
  return out;
}

/** 解析 .git/config 里的 [remote "..."] 段（只读文件，不调用 git）。 */
export function parseRemoteConfig(text) {
  const remotes = new Map();
  let current = null;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const match = line.match(/^\[remote\s+"((?:[^"\\]|\\.)*)"\]$/);
      if (match) {
        current = { name: unquoteConfigValue(match[1]), url: null, pushUrl: null };
        remotes.set(current.name, current);
      } else {
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = unquoteConfigValue(line.slice(eq + 1).trim());
    if (key === 'url' && current.url === null) current.url = value;
    else if (key === 'pushurl' && current.pushUrl === null) current.pushUrl = value;
  }
  return [...remotes.values()].map((remote) => ({
    name: remote.name,
    fetchUrl: remote.url,
    pushUrl: remote.pushUrl ?? remote.url
  }));
}

/** 由已知 gitDir/commonDir 推导 config 路径；无法推导或读取异常时返回 null 以回退 rev-parse。 */
async function deriveConfigPath(gitDir, commonDir) {
  if (typeof commonDir === 'string' && commonDir.trim() !== '') {
    return join(commonDir.trim(), 'config');
  }
  if (typeof gitDir !== 'string' || gitDir.trim() === '') return null;
  const dir = gitDir.trim();
  let content;
  try {
    content = await readFile(join(dir, 'commondir'), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return join(dir, 'config');
    return null;
  }
  const relative = content.trim();
  if (relative === '') return null;
  try {
    return join(resolvePath(dir, relative), 'config');
  } catch {
    return null;
  }
}

async function readRemotesFromConfig(configPath) {
  if (!configPath) return null;
  try {
    const text = await readFile(configPath, 'utf8');
    return parseRemoteConfig(text);
  } catch {
    return null;
  }
}

export async function getRemotes(runGit, repo, gitDir = null, commonDir = null) {
  const derived = await deriveConfigPath(gitDir, commonDir);
  if (derived) {
    const remotes = await readRemotesFromConfig(derived);
    if (remotes !== null) return remotes;
  }
  const pathResult = await runGit(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'config']);
  const configPath = pathResult.stdout.trim();
  if (!configPath) return [];
  const remotes = await readRemotesFromConfig(configPath);
  return remotes ?? [];
}

export async function getOverview(runGit, repo, workspace) {
  const key = `overview:${identityKey(runGit)}:${repo}:${workspace ?? ''}`;
  return singleFlight(key, () => getOverviewCore(runGit, repo, workspace));
}

async function getOverviewCore(runGit, repo, workspace) {
  const [info, headExists, status] = await Promise.all([
    readGitInfo(runGit, repo),
    hasHead(runGit, repo),
    readStatus(runGit, repo)
  ]);
  const refsFormat = `--format=%(refname)${FIELD}%(symref)${RECORD}`;
  const [refsResult, stashResult, remotes] = await Promise.all([
    runGit(repo, ['for-each-ref', refsFormat]),
    runGit(repo, ['stash', 'list', '--format=%gd']),
    getRemotes(runGit, repo, info.gitDir, info.commonDir)
  ]);

  let branches = 0;
  let remoteRefs = 0;
  let tags = 0;
  for (const fields of splitRecords(refsResult.stdout)) {
    const refName = fields[0] ?? '';
    const symref = fields[1] ?? '';
    if (refName.startsWith('refs/heads/')) branches += 1;
    else if (refName.startsWith('refs/remotes/') && symref === '') remoteRefs += 1;
    else if (refName.startsWith('refs/tags/')) tags += 1;
  }
  const stashes = stashResult.stdout.split('\n').filter((line) => line.trim() !== '').length;
  const gitDir = info.gitDir;

  return {
    workspace,
    repo: {
      root: repo,
      name: basename(repo),
      gitDir,
      isBare: info.isBare,
      isEmpty: !headExists
    },
    head: status.head,
    state: readHeadState(gitDir),
    counts: {
      ...status.counts,
      branches,
      remotes: remoteRefs,
      tags,
      stashes
    },
    remotes,
    remoteWebUrl: remoteWebUrl(remotes),
    generatedAt: Date.now()
  };
}

export async function getChanges(runGit, repo) {
  const key = `changes:${identityKey(runGit)}:${repo}`;
  return singleFlight(key, () => getChangesCore(runGit, repo));
}

async function getChangesCore(runGit, repo) {
  const [status, gitDir] = await Promise.all([
    readStatus(runGit, repo),
    readGitDir(runGit, repo)
  ]);
  return {
    head: status.head,
    state: readHeadState(gitDir),
    staged: status.staged,
    unstaged: status.unstaged,
    untracked: status.untracked,
    conflicted: status.conflicted,
    counts: status.counts,
    truncated: status.truncated
  };
}

function compareName(a, b) {
  const byBase = a.localeCompare(b, 'en', { sensitivity: 'base' });
  return byBase !== 0 ? byBase : a < b ? -1 : a > b ? 1 : 0;
}

function parseTrack(track, upstream) {
  if (track === 'gone') return { ahead: null, behind: null, gone: true };
  if (!upstream) return { ahead: null, behind: null, gone: false };
  const aheadMatch = track.match(/ahead (\d+)/);
  const behindMatch = track.match(/behind (\d+)/);
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
    gone: false
  };
}

export async function getRefs(runGit, repo) {
  const key = `refs:${identityKey(runGit)}:${repo}`;
  return singleFlight(key, () => getRefsCore(runGit, repo));
}

async function getRefsCore(runGit, repo) {
  const branchFormat = `--format=%(HEAD)${FIELD}%(refname:short)${FIELD}%(refname)${FIELD}%(objectname:short)${FIELD}%(upstream:short)${FIELD}%(upstream:track,nobracket)${FIELD}%(committerdate:iso-strict)${FIELD}%(authorname)${FIELD}%(subject)${RECORD}`;
  const remoteFormat = `--format=%(refname:short)${FIELD}%(refname)${FIELD}%(objectname:short)${FIELD}%(symref)${FIELD}%(committerdate:iso-strict)${FIELD}%(authorname)${FIELD}%(subject)${RECORD}`;
  const tagFormat = `--format=%(refname:short)${FIELD}%(refname)${FIELD}%(objectname:short)${FIELD}%(objecttype)${FIELD}%(*objectname)${FIELD}%(*objectname:short)${FIELD}%(creatordate:iso-strict)${FIELD}%(subject)${RECORD}`;

  const [status, branchesResult, remotesResult, tagsResult] = await Promise.all([
    readStatus(runGit, repo),
    runGit(repo, ['for-each-ref', 'refs/heads', branchFormat]),
    runGit(repo, ['for-each-ref', 'refs/remotes', remoteFormat]),
    runGit(repo, ['for-each-ref', 'refs/tags', tagFormat])
  ]);

  const branches = splitRecords(branchesResult.stdout).map((fields) => {
    const upstream = fields[4] || null;
    const track = parseTrack(fields[5] ?? '', upstream);
    return {
      name: fields[1] ?? '',
      refName: fields[2] ?? '',
      shortHash: fields[3] || null,
      head: (fields[0] ?? '').trim() === '*',
      upstream,
      ahead: track.ahead,
      behind: track.behind,
      gone: track.gone,
      date: fields[6] || null,
      author: fields[7] ?? '',
      subject: fields.slice(8).join(FIELD)
    };
  }).filter((branch) => branch.refName !== '');
  branches.sort((a, b) => {
    if (a.head !== b.head) return a.head ? -1 : 1;
    return compareName(a.name, b.name);
  });

  const remotes = splitRecords(remotesResult.stdout)
    .filter((fields) => (fields[3] ?? '') === '') // 跳过 origin/HEAD 这类符号引用
    .map((fields) => ({
      name: fields[0] ?? '',
      refName: fields[1] ?? '',
      shortHash: fields[2] || null,
      date: fields[4] || null,
      author: fields[5] ?? '',
      subject: fields.slice(6).join(FIELD)
    }))
    .filter((remote) => remote.refName !== '');
  remotes.sort((a, b) => compareName(a.name, b.name));

  const tags = splitRecords(tagsResult.stdout).map((fields) => {
    const objectType = fields[3] ?? '';
    const type = objectType === 'tag' ? 'tag' : objectType;
    const peeledShort = fields[5] || null;
    return {
      name: fields[0] ?? '',
      refName: fields[1] ?? '',
      shortHash: objectType === 'tag' ? (peeledShort ?? fields[2] ?? null) : (fields[2] || null),
      type,
      date: fields[6] || null,
      subject: fields.slice(7).join(FIELD)
    };
  }).filter((tag) => tag.refName !== '');
  tags.sort((a, b) => {
    const dateCompare = String(b.date ?? '').localeCompare(String(a.date ?? ''));
    return dateCompare !== 0 ? dateCompare : compareName(a.name, b.name);
  });

  return {
    current: status.head.detached ? null : status.head.branch,
    detached: status.head.detached,
    branches,
    remotes,
    tags
  };
}

export async function getStashes(runGit, repo) {
  const key = `stashes:${identityKey(runGit)}:${repo}`;
  return singleFlight(key, () => getStashesCore(runGit, repo));
}

async function getStashesCore(runGit, repo) {
  const result = await runGit(repo, ['stash', 'list', `--format=%gd${FIELD}%H${FIELD}%aI${FIELD}%gs${RECORD}`]);
  return splitRecords(result.stdout).map((fields) => {
    const match = String(fields[0] ?? '').match(/stash@\{(\d+)\}/);
    const hash = fields[1] ?? '';
    return {
      index: match ? Number(match[1]) : 0,
      refName: fields[0] ?? '',
      hash,
      shortHash: shortHash(hash),
      date: fields[2] || null,
      message: fields.slice(3).join(FIELD)
    };
  }).filter((stash) => stash.refName !== '');
}

export async function getStashDetail(runGit, repo, index) {
  const key = `stashdetail:${identityKey(runGit)}:${repo}:${String(index)}`;
  return singleFlight(key, () => getStashDetailCore(runGit, repo, index));
}

async function getStashDetailCore(runGit, repo, index) {
  const stashes = await getStashes(runGit, repo);
  const stash = stashes.find((entry) => entry.index === index);
  if (!stash) throw new ApiError(400, 'bad_request', 'stash not found');
  const common = ['stash', 'show', '-p', '--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature'];
  let result;
  try {
    result = await runGit(repo, [...common, '--include-untracked', `stash@{${index}}`], { maxBytes: 2 * 1024 * 1024 });
  } catch (error) {
    if (error instanceof GitError && error.code === 'git_failed') {
      result = await runGit(repo, [...common, `stash@{${index}}`], { maxBytes: 2 * 1024 * 1024 });
    } else {
      throw error;
    }
  }
  const parsed = parseMultiFilePatch(result.stdout, { maxLines: 6000 });
  return { index, stash, truncated: result.truncated || parsed.truncated, files: parsed.files };
}
