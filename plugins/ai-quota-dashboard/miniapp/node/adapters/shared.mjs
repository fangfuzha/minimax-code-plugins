export const REQUEST_TIMEOUT_MS = 15000;

// 统一 JSON 请求封装：超时、非 2xx 时抛出 Error
export async function fetchJson(url, { method = 'GET', headers = {}, body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { method, headers, body, signal: controller.signal });
    const text = await response.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null; // 非 JSON 响应体交给调用方按 HTTP 状态处理
      }
    }
    if (!response.ok) {
      const message =
        json?.error?.message ?? json?.message ?? json?.msg ?? `HTTP ${response.status}`;
      throw new Error(typeof message === 'string' && message ? message : `HTTP ${response.status}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
