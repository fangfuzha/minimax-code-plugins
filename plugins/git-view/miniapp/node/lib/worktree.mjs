import { open, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiError } from './errors.mjs';
import { isWithinPath, validateRepoPath } from './paths.mjs';
import { parseFirstFilePatch } from './diff.mjs';
import { identityKey, singleFlight } from './coalesce.mjs';

const MAX_UNTRACKED_BYTES = 512 * 1024;
const MAX_UNTRACKED_LINES = 4000;

function stripCr(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

async function readUntrackedFile(repo, path) {
  const rootReal = await realpath(repo);
  let fileReal;
  try {
    fileReal = await realpath(join(repo, path));
  } catch {
    throw new ApiError(500, 'read_failed', 'file not found');
  }
  if (!isWithinPath(fileReal, rootReal)) throw new ApiError(400, 'path_invalid', 'path escapes repository');
  let info;
  try {
    info = await stat(fileReal);
  } catch {
    throw new ApiError(500, 'read_failed', 'file not readable');
  }
  if (!info.isFile()) throw new ApiError(500, 'read_failed', 'not a regular file');

  let handle;
  try {
    handle = await open(fileReal, 'r');
    const buffer = Buffer.alloc(MAX_UNTRACKED_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (chunk.bytesRead === 0) break;
      bytesRead += chunk.bytesRead;
    }
    let truncated = info.size > MAX_UNTRACKED_BYTES || bytesRead > MAX_UNTRACKED_BYTES;
    const slice = buffer.subarray(0, Math.min(bytesRead, MAX_UNTRACKED_BYTES));
    const binary = slice.subarray(0, 8192).includes(0);
    if (binary) {
      return { path, oldPath: null, side: 'untracked', binary: true, truncated, additions: 0, deletions: 0, hunks: [] };
    }
    let lines = slice.toString('utf8').split('\n').map(stripCr);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length > MAX_UNTRACKED_LINES) {
      lines = lines.slice(0, MAX_UNTRACKED_LINES);
      truncated = true;
    }
    const hunks = lines.length === 0 ? [] : [{
      header: `@@ -0,0 +1,${lines.length} @@`,
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: lines.length,
      lines: lines.map((text, index) => ({ type: 'add', oldNo: null, newNo: index + 1, text }))
    }];
    return {
      path,
      oldPath: null,
      side: 'untracked',
      binary: false,
      truncated,
      additions: lines.length,
      deletions: 0,
      hunks
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, 'read_failed', 'file read failed');
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function getChangesDiff(runGit, repo, params) {
  const key = `changesdiff:${identityKey(runGit)}:${repo}:${JSON.stringify([
    params?.path ?? null,
    params?.side ?? 'unstaged'
  ])}`;
  return singleFlight(key, () => getChangesDiffCore(runGit, repo, params));
}

async function getChangesDiffCore(runGit, repo, params) {
  const pathError = validateRepoPath(params.path);
  if (pathError) throw new ApiError(400, 'path_invalid', 'invalid path');
  const side = params.side ?? 'unstaged';
  if (side !== 'staged' && side !== 'unstaged' && side !== 'untracked') {
    throw new ApiError(400, 'bad_request', 'invalid side');
  }
  if (side === 'untracked') return readUntrackedFile(repo, params.path);

  const args = ['diff'];
  if (side === 'staged') args.push('--cached', '--find-renames');
  args.push('--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature', '--patch', '--', params.path);
  const result = await runGit(repo, args, { maxBytes: 2 * 1024 * 1024 });
  const parsed = parseFirstFilePatch(result.stdout, { maxLines: 6000 });
  return {
    path: params.path,
    oldPath: parsed.oldPath,
    side,
    binary: parsed.binary,
    truncated: result.truncated || parsed.truncated,
    additions: parsed.additions,
    deletions: parsed.deletions,
    hunks: parsed.hunks
  };
}
