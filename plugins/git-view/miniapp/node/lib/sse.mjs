import { createHash } from 'node:crypto';
import { readdirSync, statSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { isWithinPath, normalizeForCompare } from './paths.mjs';

const KEEP_ALIVE_MS = 25000;
const DEBOUNCE_MS = 250;
const MIN_EMIT_INTERVAL_MS = 500;
const POLL_MS = 4000;
const STATUS_ARGS = ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'];

function sha1(value) {
  return createHash('sha1').update(value).digest('hex');
}

class RepoEvents {
  constructor({ repoRoot, gitDir, runGit, logger }) {
    this.repoRoot = repoRoot;
    this.gitDir = gitDir;
    this.runGit = runGit;
    this.logger = logger;
    this.clients = new Set();
    this.watchers = [];
    this.started = false;
    this.disposed = false;
    this.pending = { git: false, worktree: false };
    this.emitTimer = null;
    this.keepAliveTimer = null;
    this.pollTimer = null;
    this.lastEmit = 0;
    this.statusHash = undefined;
    this.gitFingerprint = undefined;
    this.needStatusPoll = false;
    this.needGitPoll = false;
    this.polling = false;
  }

  add(req, res) {
    if (this.disposed) {
      try { res.end(); } catch { /* ignore */ }
      return;
    }
    const client = { req, res };
    const onClose = () => this.remove(client);
    client.onClose = onClose;
    res.on?.('close', onClose);
    res.on?.('error', onClose);
    this.clients.add(client);
    if (!this.started) this.start();
  }

  remove(client) {
    if (!this.clients.has(client)) return;
    this.clients.delete(client);
    try { client.res.off?.('close', client.onClose); } catch { /* ignore */ }
    try { client.res.off?.('error', client.onClose); } catch { /* ignore */ }
    if (this.clients.size === 0) this.stop();
  }

  start() {
    this.started = true;
    let gitWatched = false;
    let worktreeWatched = false;
    try {
      this.watchers.push(watch(this.gitDir, { recursive: true }, () => this.mark('git')));
      gitWatched = true;
    } catch {
      this.logger?.warn?.('git-view.sse_watch_unavailable', { target: 'git' });
    }
    try {
      this.watchers.push(watch(this.repoRoot, { recursive: true }, (event, filename) => {
        this.mark(this.isGitPath(filename) ? 'git' : 'worktree');
      }));
      worktreeWatched = true;
    } catch {
      this.logger?.warn?.('git-view.sse_watch_unavailable', { target: 'worktree' });
    }
    this.needStatusPoll = !worktreeWatched;
    this.needGitPoll = !gitWatched;
    if (this.needStatusPoll || this.needGitPoll) {
      this.pollTimer = setInterval(() => { void this.poll(); }, POLL_MS);
      this.pollTimer.unref?.();
      void this.poll();
    }
    this.keepAliveTimer = setInterval(() => this.keepAlive(), KEEP_ALIVE_MS);
    this.keepAliveTimer.unref?.();
  }

  stop() {
    for (const watcher of this.watchers) {
      try { watcher.close(); } catch { /* ignore */ }
    }
    this.watchers = [];
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.pollTimer = null;
    this.keepAliveTimer = null;
    this.emitTimer = null;
    this.pending = { git: false, worktree: false };
    this.started = false;
    this.statusHash = undefined;
    this.gitFingerprint = undefined;
  }

  dispose() {
    this.disposed = true;
    for (const client of [...this.clients]) {
      try { client.res.end(); } catch { /* ignore */ }
    }
    this.clients.clear();
    this.stop();
  }

  isGitPath(filename) {
    if (filename === null || filename === undefined) return false;
    const relative = String(filename).replace(/\\/g, '/');
    if (relative === '.git' || relative.startsWith('.git/')) return true;
    try {
      return isWithinPath(resolve(this.repoRoot, String(filename)), this.gitDir);
    } catch {
      return false;
    }
  }

  mark(scope) {
    if (this.disposed) return;
    this.pending[scope] = true;
    if (this.emitTimer) return;
    const delay = Math.max(DEBOUNCE_MS, MIN_EMIT_INTERVAL_MS - (Date.now() - this.lastEmit));
    this.emitTimer = setTimeout(() => this.flush(), delay);
    this.emitTimer.unref?.();
  }

  flush() {
    this.emitTimer = null;
    const scope = this.pending.git ? 'git' : this.pending.worktree ? 'worktree' : null;
    this.pending = { git: false, worktree: false };
    if (scope === null) return;
    this.lastEmit = Date.now();
    this.emit(scope);
  }

  emit(scope) {
    const payload = `event: repo-changed\ndata: ${JSON.stringify({ at: Date.now(), scope })}\n\n`;
    for (const client of [...this.clients]) {
      try {
        client.res.write(payload);
      } catch {
        this.remove(client);
      }
    }
  }

  keepAlive() {
    for (const client of [...this.clients]) {
      try {
        client.res.write(': keep-alive\n\n');
      } catch {
        this.remove(client);
      }
    }
  }

  async poll() {
    if (this.polling || this.disposed) return;
    this.polling = true;
    try {
      if (this.needStatusPoll) {
        try {
          const result = await this.runGit(this.repoRoot, STATUS_ARGS, { maxBytes: 16 * 1024 * 1024 });
          const hash = sha1(result.stdout);
          if (this.statusHash !== undefined && hash !== this.statusHash) this.mark('worktree');
          this.statusHash = hash;
        } catch { /* 轮询失败忽略，下个周期重试 */ }
      }
      if (this.needGitPoll) {
        const fingerprint = this.fingerprint();
        if (this.gitFingerprint !== undefined && fingerprint !== this.gitFingerprint) this.mark('git');
        this.gitFingerprint = fingerprint;
      }
    } finally {
      this.polling = false;
    }
  }

  fingerprint() {
    const parts = [];
    const addStat = (target) => {
      try {
        const info = statSync(target);
        parts.push(`${target}:${info.mtimeMs}:${info.size}`);
      } catch { /* ignore */ }
    };
    for (const name of ['HEAD', 'index', 'packed-refs', 'config', 'FETCH_HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG']) {
      addStat(join(this.gitDir, name));
    }
    const walk = (dir, depth) => {
      if (depth > 6) return;
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const target = join(dir, entry.name);
        if (entry.isDirectory()) walk(target, depth + 1);
        else addStat(target);
      }
    };
    walk(join(this.gitDir, 'refs'), 0);
    walk(join(this.gitDir, 'logs'), 0);
    return parts.join('|');
  }
}

/** 按仓库共享 watcher；无客户端时自动关闭。 */
export function createEventHub({ runGit, logger }) {
  const repos = new Map();
  let disposed = false;
  return {
    addClient(req, res, repoRoot, gitDir) {
      if (disposed) {
        try { res.end(); } catch { /* ignore */ }
        return;
      }
      const key = normalizeForCompare(repoRoot);
      let events = repos.get(key);
      if (!events) {
        events = new RepoEvents({ repoRoot, gitDir, runGit, logger });
        repos.set(key, events);
      }
      events.add(req, res);
    },
    dispose() {
      disposed = true;
      for (const events of repos.values()) events.dispose();
      repos.clear();
    }
  };
}
