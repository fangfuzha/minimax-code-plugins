export class ApiError extends Error {
  constructor(status, code, detail = null, extra = {}) {
    super(detail ?? code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail ?? null;
    this.extra = extra;
  }
}

/** 把任意值收敛成不超过 500 字符的单行说明，去掉 NUL。 */
export function cleanDetail(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/\u0000/g, '').replace(/[\r\n]+/g, ' ').trim();
  if (text === '') return null;
  return text.length > 500 ? text.slice(0, 500) : text;
}

/** 宿主 session 错误码 → 契约 reason。大小写不敏感，未知归入 unknown。 */
export function mapSessionReason(code) {
  const value = String(code ?? '').toUpperCase();
  if (value === '') return 'unknown';
  if (value.includes('NOT_PERMITTED')) return 'NOT_PERMITTED';
  if (value.includes('PERMISSION_DENIED')) return 'PERMISSION_DENIED';
  if (value.includes('APPROVAL_REQUIRED')) return 'APPROVAL_REQUIRED';
  if (value.includes('NOT_FOUND')) return 'session_not_found';
  return 'unknown';
}
