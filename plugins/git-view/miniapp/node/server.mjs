// git-view Mini App 的本地只读服务。
// 所有 Git 读取接口都是 GET；唯一的非 GET 动作是 POST /api/open-remote：
// 它只按仓库已配置的远程地址（不接收客户端传入的 URL/body）调用宿主或系统默认浏览器打开，
// 不修改仓库、不写 dataDir、不落盘。
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { ApiError, cleanDetail, mapSessionReason } from './lib/errors.mjs';
import { GitError, runGit } from './lib/git.mjs';
import { isWithinPath } from './lib/paths.mjs';
import {
  getChanges,
  getOverview,
  getRefs,
  getRemotes,
  getStashDetail,
  getStashes,
  readGitDir,
  resolveRepo
} from './lib/repo.mjs';
import { remoteWebUrl } from './lib/remote-url.mjs';
import { openExternal } from './lib/open-external.mjs';
import { getCommit, getCommitDiff, getGraph } from './lib/commits.mjs';
import { getChangesDiff } from './lib/worktree.mjs';
import { createEventHub } from './lib/sse.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

function sendJson(res, status, body, headers = {}) {
  if (res.headersSent) {
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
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
  if (error instanceof GitError) {
    if (error.code === 'git_timeout') {
      sendJson(res, 504, { ok: false, error: 'git_timeout' });
      return;
    }
    if (error.code === 'git_unavailable') {
      sendJson(res, 500, { ok: false, error: 'git_unavailable' });
      return;
    }
    sendJson(res, 500, { ok: false, error: 'git_failed', detail: cleanDetail(error.message) ?? undefined });
    return;
  }
  context.logger?.warn?.('git-view.request_failed', { route, code: String(error?.code ?? 'internal_error') });
  sendJson(res, 500, { ok: false, error: 'internal_error' });
}

async function resolveSession(context, sessionId) {
  if (!context.session || typeof context.session.get !== 'function') {
    throw new ApiError(403, 'session_unavailable', null, { reason: 'unknown' });
  }
  let session;
  try {
    session = await context.session.get(sessionId);
  } catch (error) {
    throw new ApiError(403, 'session_unavailable', null, { reason: mapSessionReason(error?.code ?? error?.message) });
  }
  if (!session) throw new ApiError(403, 'session_unavailable', null, { reason: 'session_not_found' });
  if (typeof session.workspaceDir !== 'string' || session.workspaceDir.trim() === '') {
    throw new ApiError(404, 'no_workspace');
  }
  return session;
}

function intParam(url, name, fallback) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'bad_request', `invalid ${name}`);
  return Number(raw);
}

async function handleApi(req, res, url, context, hub) {
  const sessionId = url.searchParams.get('sessionId');
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 200) {
    throw new ApiError(400, 'bad_request', 'invalid sessionId');
  }
  const session = await resolveSession(context, sessionId);
  const repo = await resolveRepo(runGit, session.workspaceDir);

  switch (url.pathname) {
    case '/api/overview':
      sendJson(res, 200, { ok: true, ...(await getOverview(runGit, repo, session.workspaceDir)) });
      return;
    case '/api/changes':
      sendJson(res, 200, { ok: true, ...(await getChanges(runGit, repo)) });
      return;
    case '/api/changes/diff': {
      const payload = await getChangesDiff(runGit, repo, {
        path: url.searchParams.get('path') ?? '',
        side: url.searchParams.get('side') ?? 'unstaged'
      });
      sendJson(res, 200, { ok: true, ...payload });
      return;
    }
    case '/api/graph': {
      const payload = await getGraph(runGit, repo, {
        scope: url.searchParams.get('scope') ?? 'all',
        ref: url.searchParams.get('ref'),
        search: url.searchParams.get('search') ?? '',
        skip: intParam(url, 'skip', 0),
        limit: intParam(url, 'limit', 120)
      });
      sendJson(res, 200, { ok: true, ...payload });
      return;
    }
    case '/api/commit': {
      const hash = url.searchParams.get('hash');
      if (!hash) throw new ApiError(400, 'bad_request', 'hash required');
      sendJson(res, 200, { ok: true, ...(await getCommit(runGit, repo, hash)) });
      return;
    }
    case '/api/commit/diff': {
      const hash = url.searchParams.get('hash');
      if (!hash) throw new ApiError(400, 'bad_request', 'hash required');
      const oldPath = url.searchParams.get('oldPath');
      const payload = await getCommitDiff(runGit, repo, {
        hash,
        path: url.searchParams.get('path') ?? '',
        oldPath: oldPath === null || oldPath === '' ? null : oldPath
      });
      sendJson(res, 200, { ok: true, ...payload });
      return;
    }
    case '/api/refs':
      sendJson(res, 200, { ok: true, ...(await getRefs(runGit, repo)) });
      return;
    case '/api/stashes':
      sendJson(res, 200, { ok: true, stashes: await getStashes(runGit, repo) });
      return;
    case '/api/stash': {
      const index = intParam(url, 'index', 0);
      if (index > 200) throw new ApiError(400, 'bad_request', 'invalid index');
      sendJson(res, 200, { ok: true, ...(await getStashDetail(runGit, repo, index)) });
      return;
    }
    case '/api/events': {
      const gitDir = await readGitDir(runGit, repo);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff'
      });
      res.flushHeaders?.();
      res.write(`event: ready\ndata: ${JSON.stringify({ repo, at: Date.now() })}\n\n`);
      hub.addClient(req, res, repo, gitDir);
      return;
    }
    default:
      throw new ApiError(404, 'not_found');
  }
}

/**
 * 用系统默认浏览器打开当前仓库的远程地址（只读动作，不写仓库、不落盘）。
 * 不接受任何客户端 URL 或 body 字段：目标始终来自仓库 .git/config 的 remotes。
 */
async function handleOpenRemote(req, res, url, context) {
  req.resume();
  const sessionId = url.searchParams.get('sessionId');
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 200) {
    throw new ApiError(400, 'bad_request', 'invalid sessionId');
  }
  const session = await resolveSession(context, sessionId);
  const repo = await resolveRepo(runGit, session.workspaceDir);
  const gitDir = await readGitDir(runGit, repo);
  const remotes = await getRemotes(runGit, repo, gitDir);
  const target = remoteWebUrl(remotes);
  if (!target) {
    throw new ApiError(422, 'no_remote_url', 'no valid https remote url');
  }
  const opener = typeof context.openExternal === 'function' ? context.openExternal : openExternal;
  let opened;
  try {
    opened = await opener(target);
  } catch (error) {
    throw new ApiError(502, 'open_failed', cleanDetail(String(error?.message ?? error)));
  }
  if (opened === false || (opened && opened.ok === false)) {
    throw new ApiError(502, 'open_failed', cleanDetail(opened?.reason || 'open failed'));
  }
  context.logger?.info?.('git-view.open_remote', { ok: true });
  sendJson(res, 200, { ok: true, url: target });
}

async function serveFile(res, target, contentType, isHtml) {
  let body;
  try {
    body = await readFile(target);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (isHtml) headers['Content-Security-Policy'] = CSP;
  res.writeHead(200, headers);
  res.end(body);
}

async function serveStatic(url, res, clientRoot) {
  const { pathname } = url;
  if (pathname === '/' || pathname === '/dashboard') {
    await serveFile(res, join(clientRoot, 'index.html'), MIME['.html'], true);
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
      throw new ApiError(400, 'bad_request', 'invalid asset path');
    }
    if (relative === '' || relative.includes('\0') || relative.includes('\\')
      || relative.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new ApiError(400, 'bad_request', 'invalid asset path');
    }
    const ext = extname(relative).toLowerCase();
    if (!MIME[ext]) throw new ApiError(404, 'not_found');
    const target = resolve(clientRoot, relative);
    if (!isWithinPath(target, clientRoot)) throw new ApiError(400, 'bad_request', 'invalid asset path');
    let real;
    try {
      real = await realpath(target);
    } catch {
      throw new ApiError(404, 'not_found');
    }
    const rootReal = await realpath(clientRoot);
    if (!isWithinPath(real, rootReal)) throw new ApiError(400, 'bad_request', 'invalid asset path');
    await serveFile(res, real, MIME[ext], false);
    return;
  }
  throw new ApiError(404, 'not_found');
}

async function handleRequest(req, res, context, clientRoot, hub) {
  let url;
  try {
    url = new URL(req.url ?? '/', 'http://miniapp.local');
  } catch {
    sendJson(res, 400, { ok: false, error: 'bad_request' });
    return;
  }
  const method = req.method ?? 'GET';
  const isOpenRemote = url.pathname === '/api/open-remote';
  if (isOpenRemote && method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
    return;
  }
  if (!isOpenRemote && method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
    return;
  }
  try {
    if (isOpenRemote) await handleOpenRemote(req, res, url, context);
    else if (url.pathname.startsWith('/api/')) await handleApi(req, res, url, context, hub);
    else await serveStatic(url, res, clientRoot);
  } catch (error) {
    sendError(res, error, context, url.pathname);
  }
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const hub = createEventHub({ runGit, logger: context.logger });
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
  const dispose = () => {
    if (disposing) return disposing;
    disposing = (async () => {
      hub.dispose();
      context.signal?.removeEventListener?.('abort', onAbort);
      server.closeAllConnections?.();
      await Promise.race([
        new Promise((resolveClose) => server.close(() => resolveClose())),
        new Promise((resolveTimeout) => {
          const timer = setTimeout(resolveTimeout, 1500);
          timer.unref?.();
        })
      ]);
    })();
    return disposing;
  };
  const onAbort = () => { void dispose(); };
  context.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose, server, port };
}
