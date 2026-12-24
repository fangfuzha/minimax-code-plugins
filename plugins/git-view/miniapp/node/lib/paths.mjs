import { resolve, sep } from 'node:path';

export const MAX_REPO_PATH_LENGTH = 4096;

/**
 * 校验仓库相对路径。合法返回 null，否则返回契约错误码。
 * 只接受 '/' 分隔的相对路径，拒绝绝对路径、'..'、反斜杠与控制字符。
 */
export function validateRepoPath(value) {
  if (typeof value !== 'string' || value === '') return 'path_invalid';
  if (value.length > MAX_REPO_PATH_LENGTH) return 'path_invalid';
  if (value.startsWith('/')) return 'path_invalid';
  if (/^[A-Za-z]:/.test(value)) return 'path_invalid';
  if (value.includes('\\')) return 'path_invalid';
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'path_invalid';
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return 'path_invalid';
  return null;
}

export function isValidHashFormat(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{4,40}$/.test(value);
}

/** refs/heads|remotes|tags 下的完整 ref 名格式校验。 */
export function isValidRefFormat(value) {
  if (typeof value !== 'string' || value === '' || value.length > 1024) return false;
  if (!/^refs\/(heads|remotes|tags)\//.test(value)) return false;
  if (/[\s~^:?*\[\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.includes('..') || value.includes('@{') || value.includes('//')) return false;
  if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false;
  return true;
}

/** 比较路径时统一为绝对路径；Windows 下大小写不敏感。 */
export function normalizeForCompare(target) {
  const absolute = resolve(target);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

export function isWithinPath(child, parent) {
  const childNorm = normalizeForCompare(child);
  const parentNorm = normalizeForCompare(parent);
  if (childNorm === parentNorm) return true;
  const prefix = parentNorm.endsWith(sep) ? parentNorm : parentNorm + sep;
  return childNorm.startsWith(prefix);
}
