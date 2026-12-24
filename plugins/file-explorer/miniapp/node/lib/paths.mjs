import { resolve, sep } from 'node:path';

export const MAX_REL_PATH_LENGTH = 4096;

/**
 * 校验工作区相对路径。合法返回 null，否则返回契约错误码。
 * 只接受 '/' 分隔的相对路径；根目录仅允许 omitted/空串（allowRoot）。
 */
export function validateRelPath(value, { allowRoot = false } = {}) {
  if (typeof value !== 'string') return 'path_invalid';
  if (value === '') return allowRoot ? null : 'path_invalid';
  if (value.length > MAX_REL_PATH_LENGTH) return 'path_invalid';
  if (value.startsWith('/')) return 'path_invalid';
  if (/^[A-Za-z]:/.test(value)) return 'path_invalid';
  if (value.includes('\\')) return 'path_invalid';
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'path_invalid';
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return 'path_invalid';
  return null;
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

export function joinRel(base, name) {
  return base === '' ? name : `${base}/${name}`;
}

export function parentRel(relPath) {
  const index = relPath.lastIndexOf('/');
  return index < 0 ? '' : relPath.slice(0, index);
}

export function baseName(relPath) {
  const index = relPath.lastIndexOf('/');
  return index < 0 ? relPath : relPath.slice(index + 1);
}

/** 小写扩展名（不含点）；无扩展名或隐藏文件名返回空串。 */
export function extensionOf(name) {
  const index = name.lastIndexOf('.');
  if (index <= 0) return '';
  return name.slice(index + 1).toLowerCase();
}
