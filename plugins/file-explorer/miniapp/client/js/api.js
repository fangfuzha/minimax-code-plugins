// 与 Node 侧通信：统一信封解析 + 手写 SSE（fetch + ReadableStream）。
export class ApiError extends Error {
  constructor(code, { detail = null, status = 0, reason = null } = {}) {
    super(detail || code);
    this.name = 'ApiError';
    this.code = code;
    this.detail = detail;
    this.status = status;
    this.reason = reason;
  }
}

function buildUrl(path, params = {}) {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

export async function getJson(path, params = {}, signal) {
  let response;
  try {
    response = await fetch(buildUrl(path, params), {
      signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('network', { detail: error?.message ?? null });
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok || !body || body.ok === false) {
    const code = body?.error || (response.status === 403 ? 'session_unavailable' : 'unknown');
    throw new ApiError(code, {
      detail: body?.detail ?? null,
      status: response.status,
      reason: body?.reason ?? null,
    });
  }
  return body;
}

export function fetchWorkspace(sessionId, signal) {
  return getJson('/api/workspace', { sessionId }, signal);
}

export function fetchTree(sessionId, path = '', signal) {
  return getJson('/api/tree', { sessionId, path }, signal);
}

export function fetchFile(sessionId, path, signal) {
  return getJson('/api/file', { sessionId, path }, signal);
}

export function fetchSearch(sessionId, { q, mode, caseSensitive }, signal) {
  return getJson('/api/search', {
    sessionId,
    q,
    mode,
    case: caseSensitive ? '1' : '0',
  }, signal);
}

/**
 * 打开 SSE：不用 EventSource，凭据由同源 fetch 携带。
 * 断线后按 1s → 2s → 5s → 10s 退避重连；收到 ready 后重置退避。
 * handlers: { onReady(payload), onWorkspaceChanged(payload), onStatus('connecting'|'connected'|'disconnected') }
 */
export function openEvents(sessionId, handlers = {}) {
  const RETRY_DELAYS = [1000, 2000, 5000, 10000];
  let closed = false;
  let attempt = 0;
  let controller = null;
  let timer = null;

  const setStatus = (status) => handlers.onStatus?.(status);

  function handleBlock(raw) {
    let event = 'message';
    const data = [];
    for (const line of raw.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const index = line.indexOf(':');
      const field = index < 0 ? line : line.slice(0, index);
      let value = index < 0 ? '' : line.slice(index + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (!data.length) return;
    let payload = null;
    try {
      payload = JSON.parse(data.join('\n'));
    } catch {
      payload = null;
    }
    if (event === 'ready') {
      attempt = 0;
      handlers.onReady?.(payload);
    } else if (event === 'workspace-changed') {
      handlers.onWorkspaceChanged?.(payload);
    }
  }

  async function connect() {
    if (closed) return;
    timer = null;
    setStatus('connecting');
    controller = new AbortController();
    try {
      const response = await fetch(`/api/events?sessionId=${encodeURIComponent(sessionId)}`, {
        signal: controller.signal,
        headers: { Accept: 'text/event-stream' },
        cache: 'no-store',
      });
      if (!response.ok || !response.body) {
        throw new ApiError(response.status === 403 ? 'session_unavailable' : 'network', { status: response.status });
      }
      setStatus('connected');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        let separator = buffer.indexOf('\n\n');
        while (separator >= 0) {
          const raw = buffer.slice(0, separator);
          buffer = buffer.slice(separator + 2);
          handleBlock(raw);
          separator = buffer.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (closed || error?.name === 'AbortError') return;
    }
    if (closed) return;
    setStatus('disconnected');
    const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
    attempt += 1;
    timer = setTimeout(connect, delay);
  }

  void connect();

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      controller?.abort();
      controller = null;
    },
  };
}
