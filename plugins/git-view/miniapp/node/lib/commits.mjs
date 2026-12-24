import { ApiError } from './errors.mjs';
import { GitError } from './git.mjs';
import { FIELD, RECORD, parseDecorations, shortHash, splitRecords } from './format.mjs';
import { MAX_GRAPH_WINDOW, layoutLanes } from './graph.mjs';
import { isValidHashFormat, isValidRefFormat, validateRepoPath } from './paths.mjs';
import { parseFirstFilePatch } from './diff.mjs';
import { identityKey, singleFlight } from './coalesce.mjs';

const LOG_FORMAT = `%H${FIELD}%P${FIELD}%an${FIELD}%ae${FIELD}%aI${FIELD}%cI${FIELD}%D${FIELD}%s${RECORD}`;
const META_FORMAT = `%H${FIELD}%P${FIELD}%an${FIELD}%ae${FIELD}%aI${FIELD}%cn${FIELD}%ce${FIELD}%cI${FIELD}%D${FIELD}%s${FIELD}%b${RECORD}`;

export async function resolveCommit(runGit, repo, hash) {
  if (!isValidHashFormat(hash)) throw new ApiError(400, 'bad_request', 'invalid hash');
  const lower = hash.toLowerCase();
  try {
    const result = await runGit(repo, ['rev-parse', '--verify', `${lower}^{commit}`]);
    const full = result.stdout.trim();
    if (full === '') throw new ApiError(404, 'commit_not_found');
    return full;
  } catch (error) {
    if (error instanceof GitError && error.code === 'git_failed') throw new ApiError(404, 'commit_not_found');
    throw error;
  }
}

export async function resolveRef(runGit, repo, ref) {
  if (!isValidRefFormat(ref)) throw new ApiError(400, 'bad_ref', 'invalid ref');
  try {
    const result = await runGit(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
    const full = result.stdout.trim();
    if (full === '') throw new ApiError(400, 'bad_ref');
    return full;
  } catch (error) {
    if (error instanceof GitError && error.code === 'git_failed') throw new ApiError(400, 'bad_ref');
    throw error;
  }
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

function parseLogRecord(fields) {
  const hash = fields[0] ?? '';
  const parents = (fields[1] ?? '').split(' ').filter((parent) => parent !== '');
  return {
    hash,
    shortHash: shortHash(hash),
    parents,
    author: { name: fields[2] ?? '', email: fields[3] ?? '' },
    authorDate: fields[4] || null,
    committerDate: fields[5] || null,
    subject: fields.slice(7).join(FIELD),
    decorations: parseDecorations(fields[6])
  };
}

export async function getGraph(runGit, repo, params) {
  const key = `graph:${identityKey(runGit)}:${repo}:${JSON.stringify([
    params?.scope ?? 'all',
    params?.ref ?? null,
    typeof params?.search === 'string' ? params.search : '',
    params?.skip ?? 0,
    params?.limit ?? 120
  ])}`;
  return singleFlight(key, () => getGraphCore(runGit, repo, params));
}

async function getGraphCore(runGit, repo, params) {
  const scope = params.scope ?? 'all';
  if (scope !== 'all' && scope !== 'head' && scope !== 'ref') {
    throw new ApiError(400, 'bad_request', 'invalid scope');
  }
  let ref = null;
  if (scope === 'ref') {
    ref = params.ref;
    if (typeof ref !== 'string' || ref === '') throw new ApiError(400, 'bad_ref', 'ref required');
    await resolveRef(runGit, repo, ref);
  }
  const search = typeof params.search === 'string' ? params.search.trim() : '';
  if (search.length > 200) throw new ApiError(400, 'bad_request', 'search too long');
  const skip = params.skip ?? 0;
  const rawLimit = params.limit ?? 120;
  if (!Number.isInteger(skip) || skip < 0 || skip > 5000) throw new ApiError(400, 'bad_request', 'invalid skip');
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 300) throw new ApiError(400, 'bad_request', 'invalid limit');

  const base = { scope, ref, search: search === '' ? null : search, skip };
  if (skip >= MAX_GRAPH_WINDOW) return { ...base, limit: 0, commits: [], hasMore: false, nextSkip: null };
  const limit = Math.min(rawLimit, MAX_GRAPH_WINDOW - skip);

  if (!(await hasHead(runGit, repo))) return { ...base, limit, commits: [], hasMore: false, nextSkip: null };

  const revs = scope === 'all'
    ? ['--branches', '--tags', '--remotes', 'HEAD']
    : scope === 'head' ? ['HEAD'] : [ref];
  const count = skip + limit;
  const args = [
    'log', ...revs, '--date-order', '--decorate=full', '--no-color', '--no-show-signature',
    `--format=${LOG_FORMAT}`, `--max-count=${count}`
  ];
  if (search !== '') args.push('-i', '-F', `--grep=${search}`);

  const result = await runGit(repo, args, { maxBytes: 16 * 1024 * 1024 });
  const records = splitRecords(result.stdout).map(parseLogRecord);
  const layout = layoutLanes(records);
  const commits = records.slice(skip).map((record, index) => ({ ...record, graph: layout[skip + index] }));
  const hasMore = records.length === count;
  return {
    ...base,
    limit,
    commits,
    hasMore,
    nextSkip: hasMore ? skip + limit : null
  };
}

function parseNameStatusZ(text) {
  const tokens = String(text ?? '').split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) continue;
    if (code[0] === 'R' || code[0] === 'C') {
      const oldPath = tokens[i++] ?? '';
      const path = tokens[i++] ?? '';
      if (path) entries.push({ path, oldPath, status: code[0], score: code.length > 1 ? code : null });
    } else {
      const path = tokens[i++] ?? '';
      if (path) entries.push({ path, oldPath: path, status: code[0], score: null });
    }
  }
  return entries;
}

function parseNumstatZ(text) {
  const tokens = String(text ?? '').split('\0');
  const stats = new Map();
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    if (!token) continue;
    const match = token.match(/^(-|\d+)\t(-|\d+)\t(.*)$/);
    if (!match) continue;
    let path = match[3];
    if (path === '') {
      i += 1; // old path
      path = tokens[i++] ?? '';
    }
    if (!path) continue;
    stats.set(path, {
      additions: match[1] === '-' ? null : Number(match[1]),
      deletions: match[2] === '-' ? null : Number(match[2]),
      binary: match[1] === '-' || match[2] === '-'
    });
  }
  return stats;
}

export async function getCommit(runGit, repo, hashParam) {
  const key = `commit:${identityKey(runGit)}:${repo}:${String(hashParam ?? '')}`;
  return singleFlight(key, () => getCommitCore(runGit, repo, hashParam));
}

async function getCommitCore(runGit, repo, hashParam) {
  const full = await resolveCommit(runGit, repo, hashParam);
  const [metaResult, nameStatusResult, numstatResult] = await Promise.all([
    runGit(repo, ['show', '-s', '--no-show-signature', '--decorate=full', `--format=${META_FORMAT}`, full]),
    runGit(repo, ['show', '--format=', '--name-status', '-z', '--find-renames', '--diff-merges=first-parent', full], { maxBytes: 8 * 1024 * 1024 }),
    runGit(repo, ['show', '--format=', '--numstat', '-z', '--find-renames', '--diff-merges=first-parent', full], { maxBytes: 8 * 1024 * 1024 })
  ]);

  const meta = splitRecords(metaResult.stdout)[0] ?? [];
  const parents = (meta[1] ?? '').split(' ').filter((parent) => parent !== '').map((parent) => ({ hash: parent, shortHash: shortHash(parent) }));
  const commit = {
    hash: meta[0] ?? full,
    shortHash: shortHash(meta[0] ?? full),
    parents,
    author: { name: meta[2] ?? '', email: meta[3] ?? '', date: meta[4] || null },
    committer: { name: meta[5] ?? '', email: meta[6] ?? '', date: meta[7] || null },
    subject: meta[9] ?? '',
    body: (meta.slice(10).join(FIELD) ?? '').trim(),
    decorations: parseDecorations(meta[8]),
    isMerge: parents.length > 1
  };

  const statusEntries = parseNameStatusZ(nameStatusResult.stdout);
  const numstat = parseNumstatZ(numstatResult.stdout);
  const allFiles = statusEntries.map((entry) => {
    const stat = numstat.get(entry.path) ?? { additions: 0, deletions: 0, binary: false };
    return {
      path: entry.path,
      oldPath: entry.oldPath,
      status: entry.status,
      score: entry.score,
      additions: stat.additions,
      deletions: stat.deletions,
      binary: stat.binary
    };
  });
  const stats = { files: allFiles.length, additions: 0, deletions: 0 };
  for (const file of allFiles) {
    if (typeof file.additions === 'number') stats.additions += file.additions;
    if (typeof file.deletions === 'number') stats.deletions += file.deletions;
  }
  const truncated = allFiles.length > 500;
  return { commit, stats, files: allFiles.slice(0, 500), truncated };
}

export async function getCommitDiff(runGit, repo, params) {
  const key = `commitdiff:${identityKey(runGit)}:${repo}:${JSON.stringify([
    params?.hash ?? null,
    params?.path ?? null,
    params?.oldPath ?? null
  ])}`;
  return singleFlight(key, () => getCommitDiffCore(runGit, repo, params));
}

async function getCommitDiffCore(runGit, repo, params) {
  const pathError = validateRepoPath(params.path);
  if (pathError) throw new ApiError(400, 'path_invalid', 'invalid path');
  if (params.oldPath !== null && params.oldPath !== undefined) {
    const oldError = validateRepoPath(params.oldPath);
    if (oldError) throw new ApiError(400, 'path_invalid', 'invalid oldPath');
  }
  const full = await resolveCommit(runGit, repo, params.hash);
  const build = (target) => [
    'show', '--format=', '--patch', '--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature',
    '--find-renames', '--diff-merges=first-parent', full, '--', target
  ];
  let result = await runGit(repo, build(params.path), { maxBytes: 2 * 1024 * 1024 });
  let parsed = parseFirstFilePatch(result.stdout, { maxLines: 6000 });
  if (parsed.hunks.length === 0 && !parsed.binary && params.oldPath && params.oldPath !== params.path) {
    result = await runGit(repo, build(params.oldPath), { maxBytes: 2 * 1024 * 1024 });
    parsed = parseFirstFilePatch(result.stdout, { maxLines: 6000 });
  }
  return {
    hash: full,
    path: params.path,
    oldPath: parsed.oldPath ?? params.oldPath ?? null,
    side: null,
    binary: parsed.binary,
    truncated: result.truncated || parsed.truncated,
    additions: parsed.additions,
    deletions: parsed.deletions,
    hunks: parsed.hunks
  };
}
