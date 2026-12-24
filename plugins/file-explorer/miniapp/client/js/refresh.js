// 纯函数：SSE 变更负载校验、变更路径→父目录映射、有界并发执行器。

export const MAX_CHANGED_PATHS = 64;
export const MAX_CHANGED_PATH_LENGTH = 512;
export const LOAD_CONCURRENCY = 6;

const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function normalizeChangedPath(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_CHANGED_PATH_LENGTH) return null;
  if (value !== value.trim()) return null;
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return null;
  if (value.includes('\\') || CONTROL_RE.test(value)) return null;
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return value;
}

// 非数组、空数组、超长、任一条目非法 → null（调用方回退为全量刷新）。
export function normalizeChangedPaths(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHANGED_PATHS) return null;
  const paths = [];
  const seen = new Set();
  for (const item of raw) {
    const path = normalizeChangedPath(item);
    if (!path) return null;
    if (seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return paths.length ? paths : null;
}

// SSE workspace-changed 负载：{ at, paths?: string[] }；缺失/非法/溢出均回退全量刷新。
export function parseChangedPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { full: true, paths: [] };
  const paths = normalizeChangedPaths(payload.paths);
  if (!paths) return { full: true, paths: [] };
  return { full: false, paths };
}

// 根目录文件 → ''；深层路径 → 所属父目录；去重并保持首次出现顺序。
export function changedParentDirs(paths) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(paths) ? paths : []) {
    const path = normalizeChangedPath(raw);
    if (!path) continue;
    const index = path.lastIndexOf('/');
    const parent = index < 0 ? '' : path.slice(0, index);
    if (seen.has(parent)) continue;
    seen.add(parent);
    out.push(parent);
  }
  return out;
}

export function runConcurrent(items, limit, worker) {
  const queue = Array.isArray(items) ? items.slice() : [];
  const total = queue.length;
  if (!total) return Promise.resolve();
  const parallel = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 1, total));
  let cursor = 0;
  const run = async () => {
    while (cursor < total) {
      const index = cursor;
      cursor += 1;
      await worker(queue[index], index);
    }
  };
  const workers = [];
  for (let index = 0; index < parallel; index += 1) workers.push(run());
  return Promise.all(workers).then(() => undefined);
}
