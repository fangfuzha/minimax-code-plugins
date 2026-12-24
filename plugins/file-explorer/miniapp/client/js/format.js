// 纯格式化工具：字节、路径、数字、时间与错误码本地化。
import { getLocale, t } from './i18n.js';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  let size = n;
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const text = size >= 10 ? String(Math.round(size)) : size.toFixed(1);
  return `${text} ${UNITS[unit]}`;
}

export function splitPath(value) {
  const path = String(value ?? '');
  const index = path.lastIndexOf('/');
  return index < 0 ? { dir: '', name: path } : { dir: path.slice(0, index), name: path.slice(index + 1) };
}

export function extOf(name) {
  const base = String(name ?? '').split('/').pop() ?? '';
  const index = base.lastIndexOf('.');
  return index <= 0 ? '' : base.slice(index + 1).toLowerCase();
}

export function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const locale = getLocale() === 'zh' ? 'zh-CN' : 'en-US';
  try {
    return new Intl.NumberFormat(locale).format(n);
  } catch {
    return String(n);
  }
}

export function formatTime(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) return '';
  const locale = getLocale() === 'zh' ? 'zh-CN' : 'en-US';
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return '';
  }
}

const SESSION_REASONS = new Set(['APPROVAL_REQUIRED', 'NOT_PERMITTED', 'PERMISSION_DENIED', 'session_not_found', 'unknown']);
const ERROR_CODES = new Set([
  'network',
  'bad_request',
  'session_unavailable',
  'no_workspace',
  'no_project',
  'workspace_unavailable',
  'path_invalid',
  'forbidden',
  'not_found',
  'not_a_directory',
  'not_a_file',
  'internal_error',
  'unknown',
  'no_session_api',
  'no_session',
]);

export function errorInfo(error) {
  const raw = typeof error === 'string' ? error : error?.code;
  const code = ERROR_CODES.has(raw) ? raw : 'unknown';
  const reason = typeof error === 'object' && error ? error.reason : null;
  let message = t(`errors.${code}.message`);
  if (code === 'session_unavailable' && reason && SESSION_REASONS.has(reason)) {
    message = t(`session.${reason}`);
  }
  return { code, title: t(`errors.${code}.title`), message };
}

export function errorText(error) {
  return errorInfo(error).message;
}
