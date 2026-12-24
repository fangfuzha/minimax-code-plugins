import { spawn } from 'node:child_process';

/** 必须从子进程环境中删除的 GIT_* 变量（避免指向别的仓库/对象库）。 */
const ENV_UNSET = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES'
];

const FIXED_ARGS = [
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '-c', 'core.quotepath=false',
  '-c', 'core.fsmonitor=false',
  '-c', 'log.showSignature=false',
  '-c', 'color.ui=false',
  '-c', 'diff.noprefix=false'
];

const ALLOWED_SUBCOMMANDS = new Set([
  'rev-parse',
  'status',
  'log',
  'show',
  'diff',
  'diff-tree',
  'for-each-ref',
  'rev-list',
  'cat-file',
  'check-ref-format',
  'stash'
]);

/** 即使是白名单子命令也不允许的选项（可能写文件或执行外部程序）。 */
const FORBIDDEN_OPTIONS = new Set([
  '--output',
  '-o',
  '--ext-diff',
  '--textconv',
  '--open-files-in-pager',
  '--exec',
  '--upload-pack',
  '--receive-pack',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--exec-path',
  '--no-index'
]);

export class GitError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.extra = extra;
  }
}

function createSemaphore(limit) {
  let active = 0;
  const queue = [];
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) {
      active += 1;
      next.resolve(release);
    }
  };
  const start = () => {
    while (active < limit && queue.length > 0) {
      active += 1;
      queue.shift().resolve(release);
    }
  };
  return {
    acquire() {
      return new Promise((resolvePromise) => {
        queue.push({ resolve: resolvePromise });
        start();
      });
    }
  };
}

const gitSlots = createSemaphore(6);

export function gitEnvironment(base = process.env) {
  const env = { ...base };
  for (const key of ENV_UNSET) delete env[key];
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_ASKPASS = '';
  env.SSH_ASKPASS = '';
  return env;
}

/** 白名单校验；不合法时抛出 GitError，绝不执行。 */
export function assertGitArgsAllowed(args) {
  if (!Array.isArray(args) || args.length === 0) throw new GitError('git_failed', 'empty git command');
  const [subcommand] = args;
  if (!ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new GitError('git_failed', `git subcommand not allowed: ${subcommand}`);
  }
  if (subcommand === 'stash') {
    const action = args[1];
    if (action !== 'list' && action !== 'show') {
      throw new GitError('git_failed', 'only "stash list" and "stash show" are allowed');
    }
  }
  for (const arg of args) {
    if (typeof arg !== 'string') throw new GitError('git_failed', 'git arguments must be strings');
    if (arg === '--') break; // 之后的都是 pathspec，不是选项
    const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (FORBIDDEN_OPTIONS.has(name)) throw new GitError('git_failed', `git option not allowed: ${name}`);
  }
}

function runGitProcess(repo, args, options) {
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : 8 * 1024 * 1024;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15000;
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn('git', ['-C', repo, ...FIXED_ARGS, ...args], {
        env: gitEnvironment(),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      rejectPromise(new GitError('git_unavailable', error?.message ?? String(error)));
      return;
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      if (truncated) return;
      const room = maxBytes - outBytes;
      if (chunk.length > room) {
        if (room > 0) {
          out.push(chunk.subarray(0, room));
          outBytes += room;
        }
        truncated = true;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        return;
      }
      out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on('data', (chunk) => {
      const room = 65536 - errBytes;
      if (room <= 0) return;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      err.push(part);
      errBytes += part.length;
    });
    child.on('error', (error) => {
      const code = error?.code === 'ENOENT' ? 'git_unavailable' : 'git_failed';
      finish(rejectPromise, new GitError(code, error?.message ?? String(error)));
    });
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (timedOut) {
        finish(rejectPromise, new GitError('git_timeout', `git timed out after ${timeoutMs}ms`));
        return;
      }
      if (truncated) {
        finish(resolvePromise, { stdout, stderr, code: code ?? null, truncated: true });
        return;
      }
      if (code === 0) {
        finish(resolvePromise, { stdout, stderr, code: 0, truncated: false });
        return;
      }
      finish(rejectPromise, new GitError('git_failed', stderr.trim() || `git exited with code ${code}`, { exitCode: code, signal }));
    });
  });
}

/**
 * 唯一允许执行 git 的入口：固定全局参数、清洗环境、白名单、无 shell、
 * 超时与字节上限、并发信号量。
 */
export async function runGit(repo, args, options = {}) {
  if (typeof repo !== 'string' || repo === '') throw new GitError('git_failed', 'repo path required');
  assertGitArgsAllowed(args);
  const release = await gitSlots.acquire();
  try {
    return await runGitProcess(repo, args, options);
  } finally {
    release();
  }
}
