import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ApiError } from './errors.mjs';
import { baseName, extensionOf, isWithinPath, joinRel, parentRel } from './paths.mjs';

export const MAX_TREE_ENTRIES = 1000;
export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_PREVIEW_LINES = 5000;

const IMAGE_MIME = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
  ['avif', 'image/avif']
]);

const ALLOWED_CONTROL = new Set([9, 10, 12, 13]);

/** 自然排序：数字按数值比较，忽略大小写，最后用原始值兜底保证稳定。 */
export function compareNames(a, b) {
  const natural = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  if (natural !== 0) return natural;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 把工作区相对路径解析为真实路径，并做双保险的越界检查：
 * 逐段 lstat 拒绝符号链接/重解析点，最后 realpath 必须仍在工作区内。
 */
export async function resolveInside(rootReal, relPath) {
  const target = relPath === '' ? rootReal : resolve(rootReal, ...relPath.split('/'));
  if (!isWithinPath(target, rootReal)) throw new ApiError(403, 'forbidden');

  let current = rootReal;
  for (const segment of relPath === '' ? [] : relPath.split('/')) {
    current = join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch {
      throw new ApiError(404, 'not_found');
    }
    if (info.isSymbolicLink()) throw new ApiError(403, 'forbidden');
  }

  let real;
  try {
    real = await realpath(target);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  if (!isWithinPath(real, rootReal)) throw new ApiError(403, 'forbidden');
  return target;
}

function hasTooManyControls(text) {
  if (text.length === 0) return false;
  let controls = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code < 32 && !ALLOWED_CONTROL.has(code)) || code === 127) controls += 1;
  }
  return controls / text.length > 0.1;
}

function finishText(text, encoding) {
  if (hasTooManyControls(text)) return { ok: false, reason: 'control' };
  return { ok: true, encoding, text };
}

/**
 * 判定文件是否为可解码文本。支持 UTF-8（严格）与带 BOM 的 UTF-16 LE/BE。
 * 无 BOM 却含 NUL、非法 UTF-8、控制字符占比过高都视为二进制。
 */
export function decodeText(buffer) {
  if (buffer.length === 0) return { ok: true, encoding: 'utf-8', text: '' };
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return finishText(buffer.subarray(2).toString('utf16le'), 'utf-16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = buffer.subarray(2);
    const evenLength = body.length - (body.length % 2);
    const copy = Buffer.from(body.subarray(0, evenLength));
    copy.swap16();
    return finishText(copy.toString('utf16le'), 'utf-16be');
  }
  if (buffer.includes(0)) return { ok: false, reason: 'nul' };

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return { ok: false, reason: 'invalid-utf8' };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return finishText(text, 'utf-8');
}

/** 按编辑器口径拆行：CRLF/CR 归一为 LF；空串视为 0 行。 */
export function normalizedLines(text) {
  if (text === '') return [];
  return text.replace(/\r\n?/g, '\n').split('\n');
}

export async function listTree(rootReal, relPath) {
  const target = await resolveInside(rootReal, relPath);
  const info = await lstat(target);
  if (!info.isDirectory()) throw new ApiError(400, 'not_a_directory');

  const dirents = await readdir(target, { withFileTypes: true });
  const entries = [];
  for (const dirent of dirents) {
    const isDirectory = dirent.isDirectory();
    const isFile = dirent.isFile();
    if (!isDirectory && !isFile) continue;
    if (isDirectory && dirent.name === '.git') continue;
    if (isFile && (dirent.name === '.DS_Store' || dirent.name === 'Thumbs.db')) continue;

    let childInfo;
    try {
      childInfo = await lstat(join(target, dirent.name));
    } catch {
      continue;
    }
    if (childInfo.isSymbolicLink()) continue;
    if (!childInfo.isDirectory() && !childInfo.isFile()) continue;

    const entry = {
      name: dirent.name,
      path: joinRel(relPath, dirent.name),
      kind: childInfo.isDirectory() ? 'dir' : 'file',
      mtimeMs: Math.trunc(childInfo.mtimeMs)
    };
    if (childInfo.isFile()) entry.size = childInfo.size;
    entries.push(entry);
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return compareNames(a.name, b.name);
  });

  const truncated = entries.length > MAX_TREE_ENTRIES;
  return {
    path: relPath,
    entries: truncated ? entries.slice(0, MAX_TREE_ENTRIES) : entries,
    truncated
  };
}

export async function readFileDetail(rootReal, relPath) {
  const target = await resolveInside(rootReal, relPath);
  const info = await lstat(target);
  if (!info.isFile()) throw new ApiError(400, 'not_a_file');

  const name = baseName(relPath);
  const base = {
    path: relPath,
    name,
    dir: parentRel(relPath),
    ext: extensionOf(name),
    size: info.size,
    mtimeMs: Math.trunc(info.mtimeMs)
  };

  const mime = IMAGE_MIME.get(base.ext);
  if (mime) {
    if (info.size > MAX_IMAGE_BYTES) return { ...base, kind: 'too_large', limitBytes: MAX_IMAGE_BYTES };
    const buffer = await readFile(target);
    if (buffer.length > MAX_IMAGE_BYTES) return { ...base, kind: 'too_large', limitBytes: MAX_IMAGE_BYTES };
    return { ...base, kind: 'image', mime, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
  }

  if (info.size > MAX_TEXT_BYTES) return { ...base, kind: 'too_large', limitBytes: MAX_TEXT_BYTES };
  const buffer = await readFile(target);
  if (buffer.length > MAX_TEXT_BYTES) return { ...base, kind: 'too_large', limitBytes: MAX_TEXT_BYTES };

  const decoded = decodeText(buffer);
  if (!decoded.ok) return { ...base, kind: 'binary' };

  const lines = normalizedLines(decoded.text);
  const lineCount = lines.length;
  const truncated = lineCount > MAX_PREVIEW_LINES;
  return {
    ...base,
    kind: 'text',
    encoding: decoded.encoding,
    content: truncated ? lines.slice(0, MAX_PREVIEW_LINES).join('\n') : decoded.text,
    lineCount,
    returnedLines: truncated ? MAX_PREVIEW_LINES : lineCount,
    truncated
  };
}
