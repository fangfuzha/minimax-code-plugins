import { watch } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeForCompare } from './paths.mjs';

const KEEP_ALIVE_MS = 25000;
const DEBOUNCE_MS = 250;
const MIN_EMIT_INTERVAL_MS = 500;
const POLL_MS = 4000;
const POLL_MAX_ENTRIES = 5000;
const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '.next', '.cache', '.turbo']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const POLL_SKIP_DIRS = new Set(['.git', 'node_modules', '.next', '.cache', '.turbo', 'dist', 'build', 'target']);
export const MAX_HINT_PATHS = 64;
export const MAX_HINT_PATH_LENGTH = 512;

function isIgnoredRelative(filename) {
  if (filename === null || filename === undefined) return false;
  const segments = String(filename).replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.length === 0) return false;
  if (IGNORED_FILES.has(segments[segments.length - 1])) return true;
  return segments.some((segment) => IGNORED_SEGMENTS.has(segment));
}

/**
 * 把 fs.watch 的相对路径规范化为工作区相对提示路径；任何不安全、被忽略或
 * 不可解析的值返回 null（调用方据此省略 paths，让客户端做全量刷新）。
 */
export function normalizeHintPath(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.replace(/\\/g, '/');
  while (value.startsWith('./')) value = value.slice(2);
  if (value === '' || value === '.' || value.length > MAX_HINT_PATH_LENGTH) return null;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  if (IGNORED_FILES.has(segments[segments.length - 1])) return null;
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) return null;
  return value;
}

export function createHintState() {
  return { entries: new Map(), unknown: false };
}

/**
 * 记录一个待发送的 watcher 提示。path -> 事件类型集合；无法规范化或超过
 * 64 个唯一路径时标记 unknown 并清空（最终省略 paths）。
 */
export function addPendingHint(state, rawPath, eventType) {
  if (state.unknown) return state;
  const normalized = normalizeHintPath(rawPath);
  if (normalized === null) {
    state.unknown = true;
    state.entries.clear();
    return state;
  }
  let types = state.entries.get(normalized);
  if (!types) {
    if (state.entries.size >= MAX_HINT_PATHS) {
      state.unknown = true;
      state.entries.clear();
      return state;
    }
    types = new Set();
    state.entries.set(normalized, types);
  }
  types.add(eventType === 'change' ? 'change' : 'rename');
  return state;
}

/** 目录 'change' 事件（Windows 上常由 atime 更新触发）应被忽略；rename 保留。 */
export function shouldIgnoreWatchEvent(eventType, isDirectory) {
  return eventType === 'change' && isDirectory === true;
}

/** 构造 workspace-changed payload；paths 不合法或缺失时省略 paths 字段。 */
export function buildWorkspaceChangedData(paths, at = Date.now()) {
  const data = { at };
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_HINT_PATHS) return data;
  const normalized = [];
  const seen = new Set();
  for (const raw of paths) {
    const value = normalizeHintPath(raw);
    if (value === null || seen.has(value)) return data;
    seen.add(value);
    normalized.push(value);
  }
  data.paths = normalized;
  return data;
}

class WorkspaceEvents {
  constructor({ root, logger }) {
    this.root = root;
    this.logger = logger;
    this.clients = new Set();
    this.watcher = null;
    this.pollTimer = null;
    this.keepAliveTimer = null;
    this.emitTimer = null;
    this.pending = false;
    this.hintState = createHintState();
    this.flushing = false;
    this.generation = 0;
    this.lastEmit = 0;
    this.lastFingerprint = undefined;
    this.polling = false;
    this.started = false;
    this.disposed = false;
  }

  add(res) {
    if (this.disposed) {
      try { res.end(); } catch { /* ignore */ }
      return;
    }
    const client = { res };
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
    this.generation += 1;
    this.hintState = createHintState();
    try {
      this.watcher = watch(this.root, { recursive: true }, (event, filename) => {
        if (isIgnoredRelative(filename)) return;
        if (typeof filename !== 'string' || filename === '') {
          this.mark();
          return;
        }
        const normalized = normalizeHintPath(filename);
        if (normalized === null) {
          this.mark();
          return;
        }
        this.mark({ path: normalized, eventType: event });
      });
      this.watcher.on?.('error', () => this.fallbackToPolling());
    } catch {
      this.fallbackToPolling();
    }
    this.keepAliveTimer = setInterval(() => this.keepAlive(), KEEP_ALIVE_MS);
    this.keepAliveTimer.unref?.();
  }

  fallbackToPolling() {
    if (this.disposed) return;
    this.logger?.warn?.('file-explorer.sse_watch_unavailable');
    // watcher 失效后，挂起事件无法保证路径完整：强制全量刷新。
    this.hintState = createHintState();
    this.hintState.unknown = true;
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* ignore */ }
      this.watcher = null;
    }
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => { void this.poll(); }, POLL_MS);
    this.pollTimer.unref?.();
    void this.poll();
  }

  stop() {
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* ignore */ }
      this.watcher = null;
    }
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.pollTimer = null;
    this.keepAliveTimer = null;
    this.emitTimer = null;
    this.pending = false;
    this.hintState = createHintState();
    this.flushing = false;
    this.generation += 1;
    this.started = false;
    this.lastFingerprint = undefined;
  }

  dispose() {
    this.disposed = true;
    for (const client of [...this.clients]) {
      try { client.res.end(); } catch { /* ignore */ }
    }
    this.clients.clear();
    this.stop();
  }

  mark(hint) {
    if (this.disposed || this.clients.size === 0) return;
    this.pending = true;
    if (hint && typeof hint === 'object' && typeof hint.path === 'string') {
      addPendingHint(this.hintState, hint.path, hint.eventType);
    } else {
      // 无具体路径信息（poll 回退 / filename 为空 / 事件失效）：省略 paths。
      this.hintState.unknown = true;
      this.hintState.entries.clear();
    }
    if (this.emitTimer || this.flushing) return;
    this.scheduleFlush();
  }

  scheduleFlush() {
    if (this.emitTimer || this.flushing) return;
    const delay = Math.max(DEBOUNCE_MS, MIN_EMIT_INTERVAL_MS - (Date.now() - this.lastEmit));
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      void this.flush();
    }, delay);
    this.emitTimer.unref?.();
  }

  async flush() {
    this.emitTimer = null;
    if (this.flushing || !this.pending) return;
    const generation = this.generation;
    const state = this.hintState;
    this.hintState = createHintState();
    this.pending = false;
    this.flushing = true;
    try {
      let data;
      if (state.unknown) {
        data = buildWorkspaceChangedData(undefined);
      } else {
        const entries = [...state.entries.entries()];
        const decisions = await Promise.all(entries.map(async ([rel, types]) => {
          if (types.has('rename') || !types.has('change')) return rel;
          let isDirectory = false;
          try {
            const info = await stat(join(this.root, ...rel.split('/')));
            isDirectory = info.isDirectory();
          } catch {
            isDirectory = false; // 文件已删除/竞态：保留事件
          }
          return shouldIgnoreWatchEvent('change', isDirectory) ? null : rel;
        }));
        const kept = decisions.filter((rel) => rel !== null).sort();
        if (kept.length > 0) data = buildWorkspaceChangedData(kept);
      }
      if (generation === this.generation && !this.disposed && this.clients.size > 0) {
        if (data !== undefined) {
          this.lastEmit = Date.now();
          this.emit(data);
        }
      }
    } finally {
      if (generation === this.generation) {
        this.flushing = false;
        if (this.pending && !this.disposed && this.clients.size > 0) this.scheduleFlush();
      }
    }
  }

  emit(data) {
    const payload = 'event: workspace-changed\ndata: ' + JSON.stringify(data) + '\n\n';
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
      const fingerprint = await this.fingerprint();
      if (this.lastFingerprint !== undefined && fingerprint !== this.lastFingerprint) this.mark();
      this.lastFingerprint = fingerprint;
    } finally {
      this.polling = false;
    }
  }

  async fingerprint() {
    const parts = [];
    let count = 0;
    const visit = async (dir, rel) => {
      if (count >= POLL_MAX_ENTRIES) return;
      let dirents;
      try {
        dirents = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (count >= POLL_MAX_ENTRIES) return;
        if (dirent.isDirectory()) {
          if (POLL_SKIP_DIRS.has(dirent.name)) continue;
          parts.push('d:' + rel + dirent.name);
          await visit(join(dir, dirent.name), rel + dirent.name + '/');
        } else if (dirent.isFile()) {
          if (IGNORED_FILES.has(dirent.name)) continue;
          count += 1;
          try {
            const info = await stat(join(dir, dirent.name));
            parts.push('f:' + rel + dirent.name + ':' + info.mtimeMs + ':' + info.size);
          } catch { /* ignore */ }
        }
      }
    };
    await visit(this.root, '');
    return parts.join('|');
  }
}

/** 按工作区共享 watcher；无客户端时自动关闭。 */
export function createEventHub({ logger }) {
  const groups = new Map();
  let disposed = false;
  return {
    addClient(res, root) {
      if (disposed) {
        try { res.end(); } catch { /* ignore */ }
        return;
      }
      const key = normalizeForCompare(root);
      let events = groups.get(key);
      if (!events) {
        events = new WorkspaceEvents({ root, logger });
        groups.set(key, events);
      }
      events.add(res);
    },
    dispose() {
      disposed = true;
      for (const events of groups.values()) events.dispose();
      groups.clear();
    }
  };
}
