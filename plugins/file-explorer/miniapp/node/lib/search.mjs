import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareNames, decodeText, MAX_TEXT_BYTES } from './files.mjs';
import { joinRel } from './paths.mjs';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.next', 'dist', 'build', 'target',
  '.venv', 'venv', '__pycache__', '.cache', '.turbo', '.parcel-cache', 'coverage'
]);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const MAX_SCAN_FILES = 5000;
const MAX_CONTENT_BYTES = 16 * 1024 * 1024;
const TIME_LIMIT_MS = 4000;
const MAX_NAME_RESULTS = 100;
const MAX_CONTENT_FILES = 100;
const MAX_LINES_PER_FILE = 20;
const MAX_TOTAL_MATCHES = 200;
const SNIPPET_WINDOW = 240;
const SNIPPET_LEAD = 80;
const CONTENT_BATCH_SIZE = 12;
const CONTENT_CONCURRENCY = 6;

function escapeRegExp(value) {
  return value.replace(/[.*+?^{}()$|\[\]\\]/g, '\\$&');
}

/**
 * 确定性遍历：每个目录先按自然序递归子目录，再按自然序产出普通文件。
 * 跳过符号链接、非常规条目、被忽略的目录与系统垃圾文件。
 * 只读取目录项类型；文件元数据由调用方按需获取（避免全量 lstat）。
 */
async function* walkFiles(relDir, target) {
  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch {
    return;
  }

  const dirs = [];
  const files = [];
  for (const dirent of dirents) {
    if (dirent.isSymbolicLink()) continue;
    if (dirent.isDirectory()) {
      if (!SKIP_DIRS.has(dirent.name)) dirs.push(dirent.name);
    } else if (dirent.isFile()) {
      if (!SKIP_FILES.has(dirent.name)) files.push(dirent.name);
    }
  }
  dirs.sort(compareNames);
  files.sort(compareNames);

  for (const name of dirs) {
    // Dirent 已把符号链接与 Windows junction/重解析点标记为 symbolic link，
    // 上面已过滤，无需再对每个目录 lstat。
    yield* walkFiles(joinRel(relDir, name), join(target, name));
  }

  for (const name of files) {
    yield {
      path: joinRel(relDir, name),
      name,
      dir: relDir,
      target: join(target, name)
    };
  }
}

function scoreName(relPath, name, query, caseSensitive) {
  const fold = (value) => (caseSensitive ? value : value.toLowerCase());
  const haystack = fold(relPath);
  const needle = fold(query);
  if (!haystack.includes(needle)) return null;
  const nameHay = fold(name);
  if (nameHay.startsWith(needle)) return 0;
  if (nameHay.includes(needle)) return 1;
  return 2;
}

function buildMatch(line, index, query, lineNumber) {
  const initialStart = Math.max(0, index - SNIPPET_LEAD);
  const end = Math.min(line.length, initialStart + SNIPPET_WINDOW);
  const start = Math.max(0, Math.min(initialStart, end - SNIPPET_WINDOW));
  return {
    line: lineNumber,
    text: line.slice(start, end),
    matchStart: index - start,
    matchLength: query.length,
    truncatedLine: start > 0 || end < line.length
  };
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runnerCount = Math.min(limit, items.length);
  const runners = Array.from({ length: runnerCount }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function collectMatches(text, pattern, query) {
  const lines = text.split('\n');
  const matches = [];
  let fileCapped = false;
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const matchIndex = line.search(pattern);
    if (matchIndex < 0) continue;
    if (matches.length >= MAX_LINES_PER_FILE) {
      fileCapped = true;
      break;
    }
    matches.push(buildMatch(line, matchIndex, query, index + 1));
  }
  return { matches, fileCapped };
}

async function searchByName(rootReal, { query, caseSensitive, deadline }) {
  const nameResults = [];
  let scannedFiles = 0;
  let truncated = false;
  let truncationReason = null;
  const markTruncated = (reason) => {
    truncated = true;
    if (truncationReason === null) truncationReason = reason;
  };

  for await (const entry of walkFiles('', rootReal)) {
    if (Date.now() > deadline) {
      markTruncated('time_limit');
      break;
    }
    if (scannedFiles >= MAX_SCAN_FILES) {
      markTruncated('file_limit');
      break;
    }
    scannedFiles += 1;

    const score = scoreName(entry.path, entry.name, query, caseSensitive);
    if (score === null) continue;

    let info;
    try {
      info = await lstat(entry.target);
    } catch {
      continue;
    }
    if (!info.isFile() || info.isSymbolicLink()) continue;

    if (nameResults.length >= MAX_NAME_RESULTS) {
      markTruncated('result_limit');
      break;
    }
    nameResults.push({
      path: entry.path,
      name: entry.name,
      dir: entry.dir,
      size: info.size,
      mtimeMs: Math.trunc(info.mtimeMs),
      score
    });
  }

  nameResults.sort((a, b) => a.score - b.score || compareNames(a.path, b.path));
  return {
    mode: 'name',
    query,
    results: nameResults.map(({ score, ...rest }) => rest),
    scannedFiles,
    truncated,
    truncationReason
  };
}

async function searchContent(rootReal, { query, pattern, deadline }) {
  const contentResults = [];
  let scannedFiles = 0;
  let scannedBytes = 0;
  let totalMatches = 0;
  let truncated = false;
  let truncationReason = null;

  const mark = (reason) => {
    truncated = true;
    if (truncationReason === null) truncationReason = reason;
  };

  const iterator = walkFiles('', rootReal)[Symbol.asyncIterator]();
  let done = false;
  let stop = false;
  try {
    while (!done && !stop) {
      const chunk = [];
      while (chunk.length < CONTENT_BATCH_SIZE) {
        const next = await iterator.next();
        if (next.done) {
          done = true;
          break;
        }
        chunk.push(next.value);
      }
      if (chunk.length === 0) break;

      // 并行获取本批文件的元数据；失败/非常规条目视为不存在（与顺序遍历一致）。
      const infos = await Promise.all(chunk.map(async (entry) => {
        try {
          const info = await lstat(entry.target);
          if (!info.isFile() || info.isSymbolicLink()) return null;
          return { entry, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
        } catch {
          return null;
        }
      }));

      // 预读计划（按顺序估算，仅决定可安全并行读取的文件；截断判定留到提交阶段）。
      const prefetchIndexes = [];
      let plannedScanned = scannedFiles;
      let plannedBytes = scannedBytes;
      for (let index = 0; index < infos.length; index += 1) {
        const info = infos[index];
        if (!info) continue;
        if (plannedScanned >= MAX_SCAN_FILES) break;
        plannedScanned += 1;
        if (info.size > MAX_TEXT_BYTES) continue;
        if (plannedBytes + info.size > MAX_CONTENT_BYTES) break;
        plannedBytes += info.size;
        prefetchIndexes.push(index);
      }

      const prefetched = new Map();
      if (prefetchIndexes.length > 0) {
        const buffers = await mapWithConcurrency(prefetchIndexes, CONTENT_CONCURRENCY, async (index) => {
          try {
            return await readFile(infos[index].entry.target);
          } catch {
            return null;
          }
        });
        for (let i = 0; i < prefetchIndexes.length; i += 1) {
          prefetched.set(prefetchIndexes[i], buffers[i]);
        }
      }

      // 严格按顺序提交结果与 caps，与顺序扫描语义一致。
      for (let index = 0; index < infos.length; index += 1) {
        const info = infos[index];
        if (!info) continue;
        if (Date.now() > deadline) {
          mark('time_limit');
          stop = true;
          break;
        }
        if (scannedFiles >= MAX_SCAN_FILES) {
          mark('file_limit');
          stop = true;
          break;
        }
        scannedFiles += 1;

        if (info.size > MAX_TEXT_BYTES) continue;
        if (scannedBytes + info.size > MAX_CONTENT_BYTES) {
          mark('byte_limit');
          stop = true;
          break;
        }

        let buffer;
        if (prefetched.has(index)) {
          buffer = prefetched.get(index);
        } else {
          try {
            buffer = await readFile(info.entry.target);
          } catch {
            buffer = null;
          }
        }
        if (!buffer) continue;
        scannedBytes += buffer.length;

        const decoded = decodeText(buffer);
        if (!decoded.ok) continue;

        const { matches, fileCapped } = collectMatches(decoded.text, pattern, query);
        if (fileCapped) mark('result_limit');
        if (matches.length === 0) continue;
        if (contentResults.length >= MAX_CONTENT_FILES) {
          mark('result_limit');
          stop = true;
          break;
        }

        const budget = MAX_TOTAL_MATCHES - totalMatches;
        if (matches.length > budget) {
          matches.length = budget;
          mark('result_limit');
        }
        contentResults.push({
          path: info.entry.path,
          name: info.entry.name,
          dir: info.entry.dir,
          size: info.size,
          mtimeMs: info.mtimeMs,
          matches
        });
        totalMatches += matches.length;
        if (totalMatches >= MAX_TOTAL_MATCHES) {
          mark('result_limit');
          stop = true;
          break;
        }
      }
    }
  } finally {
    if (!done) {
      try { await iterator.return?.(); } catch { /* ignore */ }
    }
  }

  return {
    mode: 'content',
    query,
    results: contentResults,
    scannedFiles,
    scannedBytes,
    totalMatches,
    truncated,
    truncationReason
  };
}

export async function searchWorkspace(rootReal, { query, mode, caseSensitive }) {
  const deadline = Date.now() + TIME_LIMIT_MS;
  if (mode === 'name') {
    return searchByName(rootReal, { query, caseSensitive, deadline });
  }
  const pattern = new RegExp(escapeRegExp(query), caseSensitive ? '' : 'i');
  return searchContent(rootReal, { query, pattern, deadline });
}
