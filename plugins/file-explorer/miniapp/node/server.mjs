import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { ApiError, mapSessionReason } from './lib/errors.mjs';
import { createEventHub } from './lib/events.mjs';
import { listTree, readFileDetail } from './lib/files.mjs';
import { isWithinPath, validateRelPath } from './lib/paths.mjs';
import { searchWorkspace } from './lib/search.mjs';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
const MAX_SESSION_ID_LENGTH = 200;
const MAX_QUERY_LENGTH = 200;

const ASSET_MIME = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

function sendJson(res, status, body, headers) {
  if (res.headersSent) {
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(headers ?? {})
  });
  res.end(JSON.stringify(body));
}

function sendError(res, error, context, route) {
  if (error instanceof ApiError) {
    sendJson(res, error.status, {
      ok: false,
      error: error.code,
      ...(error.detail ? { detail: error.detail } : {}),
      ...error.extra
    });
    return;
  }
  context.logger?.warn?.('file-explorer.request_failed', {
    route,
    code: String(error?.code ?? 'internal_error')
  });
  sendJson(res, 500, { ok: false, error: 'internal_error' });
}

/** 解析 session 与真实工作区根目录；绝不把绝对路径返回到响应里。 */
async function resolveWorkspace(context, sessionId) {
  if (!context.session || typeof context.session.get !== 'function') {
    throw new ApiError(403, 'session_unavailable', null, { reason: 'unknown' });
  }
  let session;
  try {
    session = await context.session.get(sessionId);
  } catch (error) {
    throw new ApiError(403, 'session_unavailable', null, {
      reason: mapSessionReason(error?.code ?? error?.message)
    });
  }
  if (!session) throw new ApiError(403, 'session_unavailable', null, { reason: 'session_not_found' });
  if (session.isDefaultWorkspace === true) throw new ApiError(422, 'no_project');
  if (typeof session.workspaceDir !== 'string' || session.workspaceDir.trim() === '') {
    throw new ApiError(404, 'no_workspace');
  }

  let root;
  try {
    root = await realpath(session.workspaceDir);
  } catch {
    throw new ApiError(404, 'workspace_unavailable');
  }
  let info;
  try {
    info = await stat(root);
  } catch {
    throw new ApiError(404, 'workspace_unavailable');
  }
  if (!info.isDirectory()) throw new ApiError(404, 'workspace_unavailable');
  return { root, name: basename(root) || 'workspace' };
}

async function handleApi(url, res, context, hub) {
  const sessionId = url.searchParams.get('sessionId');
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > MAX_SESSION_ID_LENGTH) {
    throw new ApiError(400, 'bad_request', 'invalid sessionId');
  }
  const workspace = await resolveWorkspace(context, sessionId);

  switch (url.pathname) {
    case '/api/workspace':
      sendJson(res, 200, { ok: true, workspace: { name: workspace.name }, generatedAt: Date.now() });
      return;
    case '/api/tree': {
      const relPath = url.searchParams.get('path') ?? '';
      const invalid = validateRelPath(relPath, { allowRoot: true });
      if (invalid) throw new ApiError(400, invalid);
      const payload = await listTree(workspace.root, relPath);
      sendJson(res, 200, { ok: true, ...payload });
      return;
    }
    case '/api/file': {
      const relPath = url.searchParams.get('path') ?? '';
      const invalid = validateRelPath(relPath);
      if (invalid) throw new ApiError(400, invalid);
      const file = await readFileDetail(workspace.root, relPath);
      sendJson(res, 200, { ok: true, file });
      return;
    }
    case '/api/search': {
      const query = (url.searchParams.get('q') ?? '').trim();
      if (query === '' || query.length > MAX_QUERY_LENGTH) {
        throw new ApiError(400, 'bad_request', 'invalid q');
      }
      const mode = url.searchParams.get('mode') ?? 'name';
      if (mode !== 'name' && mode !== 'content') {
        throw new ApiError(400, 'bad_request', 'invalid mode');
      }
      const caseSensitive = url.searchParams.get('case') === '1';
      const payload = await searchWorkspace(workspace.root, { query, mode, caseSensitive });
      sendJson(res, 200, { ok: true, ...payload });
      return;
    }
    case '/api/events': {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff'
      });
      res.flushHeaders?.();
      res.write('event: ready\ndata: ' + JSON.stringify({ at: Date.now() }) + '\n\n');
      hub.addClient(res, workspace.root);
      return;
    }
    default:
      throw new ApiError(404, 'not_found');
  }
}

async function serveHtml(res, target) {
  let body;
  try {
    body = await readFile(target);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CSP
  });
  res.end(body);
}

async function serveAsset(res, relative, clientRoot) {
  if (relative === '' || relative.includes('\0') || relative.includes('\\')) {
    throw new ApiError(400, 'bad_request');
  }
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ApiError(400, 'bad_request');
  }
  if (segments.some((segment) => segment.startsWith('.'))) throw new ApiError(404, 'not_found');

  const ext = extname(relative).toLowerCase();
  const mime = ASSET_MIME.get(ext);
  if (!mime) throw new ApiError(404, 'not_found');

  const target = resolve(clientRoot, ...segments);
  if (!isWithinPath(target, clientRoot)) throw new ApiError(400, 'bad_request');

  let real;
  try {
    real = await realpath(target);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  let rootReal;
  try {
    rootReal = await realpath(clientRoot);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  if (!isWithinPath(real, rootReal)) throw new ApiError(400, 'bad_request');

  let info;
  try {
    info = await stat(real);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  if (!info.isFile()) throw new ApiError(404, 'not_found');

  let body;
  try {
    body = await readFile(real);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

async function serveStatic(url, res, clientRoot) {
  const pathname = url.pathname;
  if (pathname === '/' || pathname === '/dashboard') {
    await serveHtml(res, join(clientRoot, 'index.html'));
    return;
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'X-Content-Type-Options': 'nosniff' });
    res.end();
    return;
  }
  if (pathname.startsWith('/assets/')) {
    let relative;
    try {
      relative = decodeURIComponent(pathname.slice('/assets/'.length));
    } catch {
      throw new ApiError(400, 'bad_request');
    }
    await serveAsset(res, relative, clientRoot);
    return;
  }
  throw new ApiError(404, 'not_found');
}

async function handleRequest(req, res, context, clientRoot, hub) {
  if ((req.method ?? 'GET') !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
    return;
  }
  let url;
  try {
    url = new URL(req.url ?? '/', 'http://miniapp.local');
  } catch {
    sendJson(res, 400, { ok: false, error: 'bad_request' });
    return;
  }
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(url, res, context, hub);
    else await serveStatic(url, res, clientRoot);
  } catch (error) {
    sendError(res, error, context, url.pathname);
  }
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const hub = createEventHub({ logger: context.logger });
  const server = createServer((req, res) => {
    void handleRequest(req, res, context, clientRoot, hub);
  });

  const host = context.listen?.host ?? '127.0.0.1';
  const requestedPort = context.listen?.port ?? 0;
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : requestedPort;

  let disposing = null;
  const onAbort = () => { void dispose(); };
  const dispose = () => {
    if (disposing) return disposing;
    disposing = (async () => {
      hub.dispose();
      context.signal?.removeEventListener?.('abort', onAbort);
      const closed = new Promise((resolveClosed) => server.close(() => resolveClosed()));
      server.closeIdleConnections?.();
      const forceTimer = setTimeout(() => server.closeAllConnections?.(), 300);
      forceTimer.unref?.();
      const timeout = new Promise((resolveTimeout) => {
        const timer = setTimeout(resolveTimeout, 1500);
        timer.unref?.();
      });
      await Promise.race([closed, timeout]);
      clearTimeout(forceTimer);
    })();
    return disposing;
  };
  context.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose, server, port };
}
