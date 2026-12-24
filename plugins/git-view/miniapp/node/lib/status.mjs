import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_CHANGES = 5000;

function compareChange(a, b) {
  const byBase = a.path.localeCompare(b.path, 'en', { sensitivity: 'base' });
  if (byBase !== 0) return byBase;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function emptyHead() {
  return {
    branch: null,
    detached: false,
    hash: null,
    shortHash: null,
    upstream: null,
    ahead: null,
    behind: null,
    unborn: false
  };
}

/** 解析 `status --porcelain=v2 --branch -z`（契约 §3.1/§3.2）。 */
export function parseStatus(stdout) {
  const records = String(stdout ?? '').split('\0');
  const head = emptyHead();
  const staged = [];
  const unstaged = [];
  const untracked = [];
  const conflicted = [];
  let parsedCount = 0;
  let truncated = false;

  const push = (list, change) => {
    if (parsedCount >= MAX_CHANGES) {
      truncated = true;
      return false;
    }
    list.push(change);
    parsedCount += 1;
    return true;
  };

  outer: for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record === '') continue;
    if (record.startsWith('# ')) {
      const space = record.indexOf(' ', 2);
      const key = space === -1 ? record.slice(2) : record.slice(2, space);
      const value = space === -1 ? '' : record.slice(space + 1);
      if (key === 'branch.oid') {
        if (value === '(initial)') head.unborn = true;
        else head.hash = value;
      } else if (key === 'branch.head') {
        if (value === '(detached)') head.detached = true;
        else head.branch = value;
      } else if (key === 'branch.upstream') {
        head.upstream = value || null;
      } else if (key === 'branch.ab') {
        const match = value.match(/^\+(\d+) -(\d+)$/);
        if (match) {
          head.ahead = Number(match[1]);
          head.behind = Number(match[2]);
        }
      }
      continue;
    }

    const kind = record[0];
    if (kind === '?' && record[1] === ' ') {
      if (!push(untracked, { path: record.slice(2), oldPath: null, status: '?', x: '?', y: '?', score: null })) break outer;
      continue;
    }
    if (kind === '!') continue;
    if (kind === '1' && record[1] === ' ') {
      const tokens = record.split(' ');
      const xy = tokens[1] ?? '..';
      const path = tokens.slice(8).join(' ');
      if (!path) continue;
      const x = xy[0];
      const y = xy[1];
      if (x !== '.' && !push(staged, { path, oldPath: null, status: x, x, y, score: null })) break outer;
      if (y !== '.' && !push(unstaged, { path, oldPath: null, status: y, x, y, score: null })) break outer;
      continue;
    }
    if (kind === '2' && record[1] === ' ') {
      const tokens = record.split(' ');
      const xy = tokens[1] ?? '..';
      const scoreToken = tokens[8] ?? '';
      const path = tokens.slice(9).join(' ');
      const oldPath = records[i + 1] ?? '';
      i += 1;
      if (!path) continue;
      const score = /^[RC]/.test(scoreToken) ? scoreToken : null;
      const x = xy[0];
      const y = xy[1];
      if (x !== '.' && !push(staged, { path, oldPath, status: x, x, y, score })) break outer;
      if (y !== '.' && !push(unstaged, { path, oldPath, status: y, x, y, score })) break outer;
      continue;
    }
    if (kind === 'u' && record[1] === ' ') {
      const tokens = record.split(' ');
      const xy = tokens[1] ?? 'UU';
      const path = tokens.slice(10).join(' ');
      if (!path) continue;
      if (!push(conflicted, { path, oldPath: null, status: 'U', x: xy[0], y: xy[1], score: null })) break outer;
    }
  }

  for (const list of [staged, unstaged, untracked, conflicted]) list.sort(compareChange);
  if (head.hash) head.shortHash = head.hash.slice(0, 7);

  const uniquePaths = new Set();
  for (const list of [staged, unstaged, untracked, conflicted]) {
    for (const change of list) uniquePaths.add(change.path);
  }
  const counts = {
    staged: staged.length,
    unstaged: unstaged.length,
    untracked: untracked.length,
    conflicted: conflicted.length,
    changesTotal: uniquePaths.size
  };

  return { head, staged, unstaged, untracked, conflicted, counts, truncated };
}

/** 检测仓库正在进行的操作（只读检查 gitDir 下的标记文件）。 */
export function readHeadState(gitDir) {
  const has = (name) => {
    try { return existsSync(join(gitDir, name)); } catch { return false; }
  };
  let operation = 'none';
  if (has('rebase-merge') || has('rebase-apply')) operation = 'rebase';
  else if (has('MERGE_HEAD')) operation = 'merge';
  else if (has('CHERRY_PICK_HEAD')) operation = 'cherry-pick';
  else if (has('REVERT_HEAD')) operation = 'revert';
  else if (has('BISECT_LOG')) operation = 'bisect';
  return { operation, detail: null };
}
