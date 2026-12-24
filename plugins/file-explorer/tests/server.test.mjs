import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import {
  MAX_HINT_PATHS,
  addPendingHint,
  buildWorkspaceChangedData,
  createHintState,
  normalizeHintPath,
  shouldIgnoreWatchEvent
} from '../miniapp/node/lib/events.mjs';

const PLUGIN_ROOT = resolve(import.meta.dirname, '..');
const APP_JS = "const hello = 'world';\n// TODO: needle\nfunction needle() {}\n";
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function buildWorkspace(repo) {
  await mkdir(join(repo, '.git'), { recursive: true });
  await writeFile(join(repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n');
  await writeFile(join(repo, '.git', 'needle-in-git.txt'), 'needle\n');

  await mkdir(join(repo, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  await writeFile(join(repo, 'node_modules', 'pkg', 'needle-name.js'), 'needle\n');

  await mkdir(join(repo, 'src'), { recursive: true });
  await writeFile(join(repo, 'src', 'app.js'), APP_JS);
  await writeFile(join(repo, 'src', 'util.ts'), 'export const x: number = 1;\n');

  await writeFile(join(repo, 'README.md'), '# Fixture\n\nneedle in readme\n');
  await writeFile(join(repo, 'APP.md'), '# Upper\n');
  await writeFile(join(repo, 'empty.txt'), '');
  await writeFile(join(repo, 'image.png'), Buffer.from(PNG_1X1, 'base64'));
  await writeFile(join(repo, 'binary.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0xff, 0x00]));
  await writeFile(join(repo, 'binary-needle.bin'), Buffer.from('needle\u0000more', 'utf8'));
  await writeFile(
    join(repo, 'utf16.txt'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello\nworld\n', 'utf16le')])
  );
  await writeFile(join(repo, 'large.txt'), 'x'.repeat(1024 * 1024 + 64));
  await writeFile(join(repo, 'large-needle.txt'), 'needle' + 'x'.repeat(1024 * 1024));
  await writeFile(join(repo, 'crlf.txt'), 'a\r\nb\r\n');
  await writeFile(join(repo, 'trail.txt'), 'a\n');
  await writeFile(join(repo, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
  await writeFile(join(repo, '.DS_Store'), 'junk');
  await writeFile(join(repo, 'Thumbs.db'), 'junk');

  await mkdir(join(repo, 'nested', 'deep'), { recursive: true });
  await writeFile(join(repo, 'nested', 'deep', 'file.txt'), 'deep needle\n');

  const outside = join(repo, '..', 'outside');
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'secret.txt'), 'outside needle secret\n');
  const links = { file: false, dir: false };
  try {
    await symlink(join(outside, 'secret.txt'), join(repo, 'escape-link.txt'), 'file');
    links.file = true;
  } catch { /* Windows 上可能没有创建符号链接的权限 */ }
  try {
    await symlink(outside, join(repo, 'escape-dir'), 'junction');
    links.dir = true;
  } catch { /* ignore */ }
  return links;
}

function makeContext(repo, dataDir, controller, listen) {
  return {
    pluginRoot: PLUGIN_ROOT,
    dataDir,
    listen: listen ?? { host: '127.0.0.1', port: 0 },
    signal: controller.signal,
    logger: { info() {}, warn() {}, error() {} },
    session: {
      get: async (sessionId) => {
        if (sessionId === 'ok') return { sessionId, workspaceDir: repo, isDefaultWorkspace: false };
        if (sessionId === 'no-project') return { sessionId, workspaceDir: repo, isDefaultWorkspace: true };
        if (sessionId === 'no-workspace') return { sessionId, workspaceDir: '' };
        if (sessionId === 'denied') {
          const error = new Error('denied');
          error.code = 'PERMISSION_DENIED';
          throw error;
        }
        if (sessionId === 'approval') {
          const error = new Error('approval');
          error.code = 'APPROVAL_REQUIRED';
          throw error;
        }
        if (sessionId === 'not-permitted') {
          const error = new Error('not permitted');
          error.code = 'NOT_PERMITTED';
          throw error;
        }
        const error = new Error('missing session');
        error.code = 'NOT_FOUND';
        throw error;
      }
    }
  };
}

async function createEnv(t) {
  const root = await mkdtemp(join(tmpdir(), 'file-explorer-'));
  const repo = join(root, 'workspace');
  const dataDir = join(root, 'data');
  await mkdir(repo, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  const links = await buildWorkspace(repo);
  const controller = new AbortController();
  const context = makeContext(repo, dataDir, controller);
  const handle = await start(context);
  const base = 'http://127.0.0.1:' + handle.port;
  t.after(async () => {
    controller.abort();
    await handle.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { root, repo, dataDir, controller, context, handle, base, links };
}

async function getJson(url) {
  const response = await fetch(url);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch { /* 非 JSON 响应 */ }
  return { response, text, body };
}

async function* sseEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        yield chunk;
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
}

function parseSseEvent(chunk) {
  const event = /(?:^|\n)event:\s*(.+)/.exec(chunk)?.[1]?.trim() ?? null;
  const dataText = chunk
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n');
  let data = null;
  try {
    data = dataText === '' ? null : JSON.parse(dataText);
  } catch { /* 非 JSON data */ }
  return { event, data, dataText };
}

async function nextWorkspaceChanged(iterator, timeoutMs = 5000) {
  const remaining = Math.max(1, timeoutMs);
  const next = await Promise.race([
    iterator.next(),
    sleep(remaining).then(() => null)
  ]);
  if (!next || next.done) return null;
  const parsed = parseSseEvent(next.value);
  if (parsed.event !== 'workspace-changed') return null;
  return { raw: next.value, ...parsed };
}

async function waitForChangedPath(iterator, expectedPath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const changed = await nextWorkspaceChanged(iterator, Math.max(1, deadline - Date.now()));
    if (!changed) return null;
    if (Array.isArray(changed.data?.paths) && changed.data.paths.includes(expectedPath)) return changed;
  }
  return null;
}

test('workspace endpoint returns name only and safe headers', async (t) => {
  const env = await createEnv(t);
  const { response, text, body } = await getJson(env.base + '/api/workspace?sessionId=ok');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(body.ok, true);
  assert.equal(body.workspace.name, 'workspace');
  assert.equal(typeof body.generatedAt, 'number');
  const lower = text.toLowerCase();
  assert.ok(!lower.includes(env.repo.toLowerCase()), 'must not leak the absolute workspace path');
  assert.ok(!lower.includes(env.repo.toLowerCase().replace(/\\/g, '/')), 'must not leak the absolute workspace path');
});

test('tree root: dirs first, .git and OS junk omitted, node_modules shown', async (t) => {
  const env = await createEnv(t);
  const { response, body } = await getJson(env.base + '/api/tree?sessionId=ok');
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.path, '');
  assert.equal(body.truncated, false);
  const names = body.entries.map((entry) => entry.name);
  assert.ok(!names.includes('.git'));
  assert.ok(!names.includes('.DS_Store'));
  assert.ok(!names.includes('Thumbs.db'));
  assert.ok(names.includes('node_modules'));
  assert.ok(names.includes('src'));
  const kinds = body.entries.map((entry) => entry.kind);
  const firstFile = kinds.indexOf('file');
  assert.ok(firstFile > 0);
  assert.ok(kinds.slice(firstFile).every((kind) => kind === 'file'), 'directories must come first');
  const readme = body.entries.find((entry) => entry.name === 'README.md');
  assert.equal(readme.kind, 'file');
  assert.equal(typeof readme.size, 'number');
  assert.ok(Number.isInteger(readme.mtimeMs));
  const src = body.entries.find((entry) => entry.name === 'src');
  assert.ok(Number.isInteger(src.mtimeMs));
  assert.equal(src.size, undefined);
});

test('tree sorts naturally', async (t) => {
  const env = await createEnv(t);
  await mkdir(join(env.repo, 'beta2'), { recursive: true });
  await mkdir(join(env.repo, 'beta10'), { recursive: true });
  await mkdir(join(env.repo, 'Zeta'), { recursive: true });
  await writeFile(join(env.repo, 'a2.txt'), '');
  await writeFile(join(env.repo, 'a10.txt'), '');
  const { body } = await getJson(env.base + '/api/tree?sessionId=ok');
  const names = body.entries.map((entry) => entry.name);
  assert.ok(names.indexOf('beta2') < names.indexOf('beta10'));
  assert.ok(names.indexOf('a2.txt') < names.indexOf('a10.txt'));
  assert.ok(names.indexOf('Zeta') < names.indexOf('a2.txt'), 'directories come before files');
});

test('tree lists nested directories lazily', async (t) => {
  const env = await createEnv(t);
  const root = await getJson(env.base + '/api/tree?sessionId=ok&path=');
  const nested = await getJson(env.base + '/api/tree?sessionId=ok&path=src');
  assert.equal(nested.response.status, 200);
  assert.equal(nested.body.path, 'src');
  const names = nested.body.entries.map((entry) => entry.name).sort();
  assert.deepEqual(names, ['app.js', 'util.ts']);
  assert.equal(nested.body.entries.find((entry) => entry.name === 'app.js').path, 'src/app.js');
  const deep = await getJson(env.base + '/api/tree?sessionId=ok&path=nested%2Fdeep');
  assert.deepEqual(deep.body.entries.map((entry) => entry.name), ['file.txt']);
  assert.equal(root.body.path, '');
});

test('tree rejects invalid paths', async (t) => {
  const env = await createEnv(t);
  const invalid = ['..', '/abs', 'a\\b', 'a//b', 'src/', 'C:', 'a/./b', 'x\u0000y'];
  for (const value of invalid) {
    const { response, body } = await getJson(env.base + '/api/tree?sessionId=ok&path=' + encodeURIComponent(value));
    assert.equal(response.status, 400, 'path ' + JSON.stringify(value));
    assert.equal(body.error, 'path_invalid');
  }
});

test('tree reports not_a_directory and not_found', async (t) => {
  const env = await createEnv(t);
  const file = await getJson(env.base + '/api/tree?sessionId=ok&path=README.md');
  assert.equal(file.response.status, 400);
  assert.equal(file.body.error, 'not_a_directory');
  const missing = await getJson(env.base + '/api/tree?sessionId=ok&path=missing-dir');
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error, 'not_found');
});

test('tree caps entries at 1000 and marks truncated', async (t) => {
  const env = await createEnv(t);
  const dir = join(env.repo, 'many');
  await mkdir(dir, { recursive: true });
  await Promise.all(
    Array.from({ length: 1005 }, (_, index) => writeFile(join(dir, 'f' + String(index).padStart(4, '0') + '.txt'), ''))
  );
  const { body } = await getJson(env.base + '/api/tree?sessionId=ok&path=many');
  assert.equal(body.entries.length, 1000);
  assert.equal(body.truncated, true);
});

test('file returns text metadata and content', async (t) => {
  const env = await createEnv(t);
  const { response, body } = await getJson(env.base + '/api/file?sessionId=ok&path=src%2Fapp.js');
  assert.equal(response.status, 200);
  const file = body.file;
  assert.equal(file.kind, 'text');
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.path, 'src/app.js');
  assert.equal(file.name, 'app.js');
  assert.equal(file.dir, 'src');
  assert.equal(file.ext, 'js');
  assert.equal(file.content, APP_JS);
  assert.equal(file.lineCount, 4);
  assert.equal(file.returnedLines, 4);
  assert.equal(file.truncated, false);
  assert.equal(typeof file.size, 'number');
  assert.ok(Number.isInteger(file.mtimeMs));
});

test('file line counting: empty, CRLF and trailing newline', async (t) => {
  const env = await createEnv(t);
  const empty = await getJson(env.base + '/api/file?sessionId=ok&path=empty.txt');
  assert.equal(empty.body.file.kind, 'text');
  assert.equal(empty.body.file.content, '');
  assert.equal(empty.body.file.lineCount, 0);
  assert.equal(empty.body.file.returnedLines, 0);
  assert.equal(empty.body.file.truncated, false);

  const crlf = await getJson(env.base + '/api/file?sessionId=ok&path=crlf.txt');
  assert.equal(crlf.body.file.content, 'a\r\nb\r\n');
  assert.equal(crlf.body.file.lineCount, 3);
  assert.equal(crlf.body.file.returnedLines, 3);

  const trail = await getJson(env.base + '/api/file?sessionId=ok&path=trail.txt');
  assert.equal(trail.body.file.lineCount, 2);
});

test('file decodes UTF-16LE with BOM', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/file?sessionId=ok&path=utf16.txt');
  assert.equal(body.file.kind, 'text');
  assert.equal(body.file.encoding, 'utf-16le');
  assert.equal(body.file.content, 'hello\nworld\n');
  assert.equal(body.file.lineCount, 3);
});

test('file reports binary for NUL content', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/file?sessionId=ok&path=binary.bin');
  assert.equal(body.file.kind, 'binary');
  assert.equal(body.file.content, undefined);
  assert.equal(body.file.dataUrl, undefined);
});

test('file reports too_large above the text cap', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/file?sessionId=ok&path=large.txt');
  assert.equal(body.file.kind, 'too_large');
  assert.equal(body.file.limitBytes, 1048576);
  assert.equal(body.file.content, undefined);
});

test('file returns image data URL and caps large images', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/file?sessionId=ok&path=image.png');
  assert.equal(body.file.kind, 'image');
  assert.equal(body.file.mime, 'image/png');
  assert.ok(body.file.dataUrl.startsWith('data:image/png;base64,'));

  await writeFile(join(env.repo, 'big.png'), Buffer.alloc(2 * 1024 * 1024 + 1));
  const big = await getJson(env.base + '/api/file?sessionId=ok&path=big.png');
  assert.equal(big.body.file.kind, 'too_large');
  assert.equal(big.body.file.limitBytes, 2097152);
  assert.equal(big.body.file.dataUrl, undefined);
});

test('file treats SVG as text', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/file?sessionId=ok&path=icon.svg');
  assert.equal(body.file.kind, 'text');
  assert.ok(body.file.content.includes('<svg'));
});

test('file rejects directories, missing paths and empty path', async (t) => {
  const env = await createEnv(t);
  const dir = await getJson(env.base + '/api/file?sessionId=ok&path=src');
  assert.equal(dir.response.status, 400);
  assert.equal(dir.body.error, 'not_a_file');
  const missing = await getJson(env.base + '/api/file?sessionId=ok&path=missing.txt');
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error, 'not_found');
  const empty = await getJson(env.base + '/api/file?sessionId=ok&path=');
  assert.equal(empty.response.status, 400);
  assert.equal(empty.body.error, 'path_invalid');
  const traversal = await getJson(env.base + '/api/file?sessionId=ok&path=' + encodeURIComponent('../README.md'));
  assert.equal(traversal.response.status, 400);
  assert.equal(traversal.body.error, 'path_invalid');
});

test('file and tree refuse symlink escapes', async (t) => {
  const env = await createEnv(t);
  if (!env.links.file) {
    t.diagnostic('file symlink not permitted on this OS; skipped');
  } else {
    const { response, body } = await getJson(env.base + '/api/file?sessionId=ok&path=escape-link.txt');
    assert.equal(response.status, 403);
    assert.equal(body.error, 'forbidden');
  }
  const tree = await getJson(env.base + '/api/tree?sessionId=ok');
  assert.ok(!tree.body.entries.some((entry) => entry.name === 'escape-link.txt'));
  assert.ok(!tree.body.entries.some((entry) => entry.name === 'escape-dir'));
});

test('search name matches paths and returns metadata', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=app');
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'name');
  assert.equal(body.query, 'app');
  assert.equal(body.truncated, false);
  assert.equal(body.truncationReason, null);
  const paths = body.results.map((result) => result.path);
  assert.ok(paths.includes('src/app.js'));
  assert.ok(paths.includes('APP.md'));
  const first = body.results[0];
  assert.equal(typeof first.size, 'number');
  assert.ok(Number.isInteger(first.mtimeMs));
  assert.equal(first.dir, '');
  assert.equal(first.name, 'APP.md');
});

test('search name honors the case flag', async (t) => {
  const env = await createEnv(t);
  const insensitive = await getJson(env.base + '/api/search?sessionId=ok&q=app');
  const sensitive = await getJson(env.base + '/api/search?sessionId=ok&q=app&case=1');
  const insensitivePaths = insensitive.body.results.map((result) => result.path);
  const sensitivePaths = sensitive.body.results.map((result) => result.path);
  assert.ok(insensitivePaths.includes('APP.md'));
  assert.ok(!sensitivePaths.includes('APP.md'));
  assert.ok(sensitivePaths.includes('src/app.js'));
});

test('search skips .git, node_modules and symlinked directories', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle');
  const paths = body.results.map((result) => result.path);
  assert.ok(paths.includes('binary-needle.bin'));
  assert.ok(paths.includes('large-needle.txt'));
  assert.ok(!paths.some((path) => path.startsWith('.git/')));
  assert.ok(!paths.some((path) => path.startsWith('node_modules/')));
  assert.ok(!paths.some((path) => path.startsWith('escape-dir/')));
});

test('search rejects bad parameters', async (t) => {
  const env = await createEnv(t);
  const cases = [
    '/api/search?sessionId=ok',
    '/api/search?sessionId=ok&q=',
    '/api/search?sessionId=ok&q=%20%20',
    '/api/search?sessionId=ok&q=' + 'a'.repeat(201),
    '/api/search?sessionId=ok&q=x&mode=bad'
  ];
  for (const route of cases) {
    const { response, body } = await getJson(env.base + route);
    assert.equal(response.status, 400, route);
    assert.equal(body.error, 'bad_request');
  }
});

test('search content returns lines and snippet metadata', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  assert.equal(body.mode, 'content');
  assert.equal(body.truncated, false);
  assert.equal(body.truncationReason, null);
  const app = body.results.find((result) => result.path === 'src/app.js');
  assert.ok(app);
  assert.equal(app.matches.length, 2);
  assert.deepEqual(app.matches.map((match) => match.line), [2, 3]);
  const first = app.matches[0];
  assert.equal(first.text, '// TODO: needle');
  assert.equal(first.matchStart, 9);
  assert.equal(first.matchLength, 6);
  assert.equal(first.truncatedLine, false);
  assert.equal(typeof body.scannedBytes, 'number');
  assert.ok(body.totalMatches >= 4);
});

test('search content honors the case flag', async (t) => {
  const env = await createEnv(t);
  await writeFile(join(env.repo, 'case.txt'), 'Needle\nneedle\n');
  const insensitive = await getJson(env.base + '/api/search?sessionId=ok&q=Needle&mode=content');
  const fileInsensitive = insensitive.body.results.find((result) => result.path === 'case.txt');
  assert.equal(fileInsensitive.matches.length, 2);
  const sensitive = await getJson(env.base + '/api/search?sessionId=ok&q=Needle&mode=content&case=1');
  const fileSensitive = sensitive.body.results.find((result) => result.path === 'case.txt');
  assert.equal(fileSensitive.matches.length, 1);
  assert.equal(fileSensitive.matches[0].line, 1);
});

test('search content skips binary and oversized files', async (t) => {
  const env = await createEnv(t);
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  const paths = body.results.map((result) => result.path);
  assert.ok(!paths.includes('binary-needle.bin'));
  assert.ok(!paths.includes('large-needle.txt'));
});

test('search content caps 20 matching lines per file', async (t) => {
  const env = await createEnv(t);
  const lines = Array.from({ length: 25 }, (_, index) => 'needle line ' + index);
  await writeFile(join(env.repo, 'many-needles.txt'), lines.join('\n') + '\n');
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  const file = body.results.find((result) => result.path === 'many-needles.txt');
  assert.equal(file.matches.length, 20);
  assert.equal(body.truncated, true);
  assert.equal(body.truncationReason, 'result_limit');
});

test('search content caps 200 matches overall', async (t) => {
  const env = await createEnv(t);
  const bulk = join(env.repo, 'bulk');
  await mkdir(bulk, { recursive: true });
  for (let index = 0; index < 11; index += 1) {
    const lines = Array.from({ length: 20 }, () => 'needle');
    await writeFile(join(bulk, 'b' + String(index).padStart(2, '0') + '.txt'), lines.join('\n') + '\n');
  }
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  assert.equal(body.totalMatches, 200);
  assert.equal(body.truncated, true);
  assert.equal(body.truncationReason, 'result_limit');
  const sum = body.results.reduce((total, result) => total + result.matches.length, 0);
  assert.equal(sum, 200);
});

test('search content centers long-line snippets within 240 chars', async (t) => {
  const env = await createEnv(t);
  const line = 'a'.repeat(500) + 'needle' + 'b'.repeat(500);
  await writeFile(join(env.repo, 'long-line.txt'), line + '\n');
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  const file = body.results.find((result) => result.path === 'long-line.txt');
  const match = file.matches[0];
  assert.ok(match.text.length <= 240);
  assert.equal(match.truncatedLine, true);
  assert.equal(match.matchStart, 80);
  assert.equal(match.text.slice(match.matchStart, match.matchStart + 6), 'needle');
});

test('only GET is allowed and the workspace stays byte-identical', async (t) => {
  const env = await createEnv(t);
  const watched = ['src/app.js', 'README.md', 'empty.txt', 'image.png'];
  const before = await Promise.all(watched.map((rel) => readFile(join(env.repo, ...rel.split('/')))));
  const routes = [
    '/api/tree?sessionId=ok',
    '/api/file?sessionId=ok&path=README.md',
    '/api/search?sessionId=ok&q=x',
    '/api/events?sessionId=ok',
    '/'
  ];
  for (const route of routes) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const response = await fetch(env.base + route, { method });
      assert.equal(response.status, 405, method + ' ' + route);
      assert.equal(response.headers.get('allow'), 'GET');
      if (method !== 'HEAD') {
        const body = await response.json();
        assert.equal(body.error, 'method_not_allowed');
      }
    }
  }
  const after = await Promise.all(watched.map((rel) => readFile(join(env.repo, ...rel.split('/')))));
  for (let index = 0; index < watched.length; index += 1) {
    assert.ok(before[index].equals(after[index]), watched[index] + ' must not change');
  }
});

test('static assets: favicon, unknown routes and traversal are rejected', async (t) => {
  const env = await createEnv(t);
  const favicon = await fetch(env.base + '/favicon.ico');
  assert.equal(favicon.status, 204);

  const unknown = await getJson(env.base + '/nope');
  assert.equal(unknown.response.status, 404);
  assert.equal(unknown.body.error, 'not_found');

  const traversal = await getJson(env.base + '/assets/%2e%2e%2fpackage.json');
  assert.equal(traversal.response.status, 400);
  assert.equal(traversal.body.error, 'bad_request');

  const backslash = await getJson(env.base + '/assets/css%5c..%5cpackage.json');
  assert.equal(backslash.response.status, 400);

  const nul = await getJson(env.base + '/assets/%00.js');
  assert.equal(nul.response.status, 400);

  const badExt = await getJson(env.base + '/assets/tokens.map');
  assert.equal(badExt.response.status, 404);

  const dotfile = await getJson(env.base + '/assets/.env');
  assert.equal(dotfile.response.status, 404);

  const badEncoding = await getJson(env.base + '/assets/%E0%A4%A');
  assert.equal(badEncoding.response.status, 400);

  const normalized = await getJson(env.base + '/assets/%2e%2e/%2e%2e/package.json');
  assert.notEqual(normalized.response.status, 200);
});

test('HTML surface uses a strict CSP when the client is present', async (t) => {
  const env = await createEnv(t);
  for (const route of ['/', '/dashboard']) {
    const response = await fetch(env.base + route);
    if (response.status === 404) {
      const body = await response.json();
      assert.equal(body.error, 'not_found');
      t.diagnostic('miniapp/client/index.html not present yet');
      continue;
    }
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'self'/);
    assert.ok(!csp.includes('unsafe-inline'));
    assert.ok(!csp.includes('unsafe-eval'));
  }
});

test('session and workspace errors map to contract codes', async (t) => {
  const env = await createEnv(t);
  const missing = await getJson(env.base + '/api/workspace');
  assert.equal(missing.response.status, 400);
  assert.equal(missing.body.error, 'bad_request');

  const tooLong = await getJson(env.base + '/api/workspace?sessionId=' + 'a'.repeat(201));
  assert.equal(tooLong.response.status, 400);

  const expectations = [
    ['unknown', 'session_not_found'],
    ['denied', 'PERMISSION_DENIED'],
    ['approval', 'APPROVAL_REQUIRED'],
    ['not-permitted', 'NOT_PERMITTED']
  ];
  for (const [sessionId, reason] of expectations) {
    const { response, body } = await getJson(env.base + '/api/workspace?sessionId=' + sessionId);
    assert.equal(response.status, 403, sessionId);
    assert.equal(body.error, 'session_unavailable');
    assert.equal(body.reason, reason);
  }

  const noProject = await getJson(env.base + '/api/workspace?sessionId=no-project');
  assert.equal(noProject.response.status, 422);
  assert.equal(noProject.body.error, 'no_project');

  const noWorkspace = await getJson(env.base + '/api/workspace?sessionId=no-workspace');
  assert.equal(noWorkspace.response.status, 404);
  assert.equal(noWorkspace.body.error, 'no_workspace');

  await rm(env.repo, { recursive: true, force: true });
  const gone = await getJson(env.base + '/api/workspace?sessionId=ok');
  assert.equal(gone.response.status, 404);
  assert.equal(gone.body.error, 'workspace_unavailable');
});

test('SSE sends ready and workspace-changed on file changes', async (t) => {
  const env = await createEnv(t);
  const response = await fetch(env.base + '/api/events?sessionId=ok');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const iterator = sseEvents(response)[Symbol.asyncIterator]();
  const ready = await iterator.next();
  assert.match(ready.value, /event: ready/);
  const readyEvent = parseSseEvent(ready.value);
  assert.equal(readyEvent.event, 'ready');
  assert.deepEqual(Object.keys(readyEvent.data), ['at'], 'ready payload contract must stay unchanged');
  assert.equal(typeof readyEvent.data.at, 'number');
  const repoPattern = new RegExp(env.repo.replace(/[.*+?^{}()$|[\]\\]/g, '\\$&'), 'i');
  assert.doesNotMatch(ready.value, repoPattern);

  const pending = iterator.next();
  await writeFile(join(env.repo, 'watched.txt'), 'hello\n');
  const changed = await Promise.race([pending, sleep(5000).then(() => null)]);
  assert.ok(changed, 'expected workspace-changed within 5s');
  assert.match(changed.value, /event: workspace-changed/);
  const changedEvent = parseSseEvent(changed.value);
  assert.equal(changedEvent.event, 'workspace-changed');
  assert.equal(typeof changedEvent.data.at, 'number');
  assert.ok(Array.isArray(changedEvent.data.paths), 'expected changed-path hint');
  assert.ok(changedEvent.data.paths.includes('watched.txt'), JSON.stringify(changedEvent.data));
  assert.doesNotMatch(changed.value, repoPattern);
  assert.ok(!changed.value.toLowerCase().includes(env.repo.toLowerCase().replace(/\\/g, '/')));
  await iterator.return();

  await writeFile(join(env.repo, 'after-close.txt'), 'x\n');
  await sleep(100);
  const second = await fetch(env.base + '/api/events?sessionId=ok');
  const secondIterator = sseEvents(second)[Symbol.asyncIterator]();
  const secondReady = await secondIterator.next();
  assert.match(secondReady.value, /event: ready/);
  await secondIterator.return();
});

test('SSE requires a valid session before streaming', async (t) => {
  const env = await createEnv(t);
  const missing = await getJson(env.base + '/api/events');
  assert.equal(missing.response.status, 400);
  assert.equal(missing.body.error, 'bad_request');
  const denied = await getJson(env.base + '/api/events?sessionId=denied');
  assert.equal(denied.response.status, 403);
  assert.equal(denied.body.error, 'session_unavailable');
});

test('dispose is fast with an SSE client and frees the port', async (t) => {
  const env = await createEnv(t);
  const response = await fetch(env.base + '/api/events?sessionId=ok');
  const iterator = sseEvents(response)[Symbol.asyncIterator]();
  await iterator.next();

  const started = Date.now();
  await env.handle.dispose();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, 'dispose took ' + elapsed + 'ms');

  const ending = await Promise.race([
    iterator.next().then((result) => (result.done ? 'done' : 'event')).catch(() => 'closed'),
    sleep(2000).then(() => 'timeout')
  ]);
  assert.ok(ending === 'done' || ending === 'closed', 'SSE should end, got ' + ending);

  const secondController = new AbortController();
  const secondContext = makeContext(env.repo, env.dataDir, secondController, {
    host: '127.0.0.1',
    port: env.handle.port
  });
  const secondHandle = await start(secondContext);
  try {
    const { response: secondResponse } = await getJson(
      'http://127.0.0.1:' + secondHandle.port + '/api/workspace?sessionId=ok'
    );
    assert.equal(secondResponse.status, 200);
  } finally {
    secondController.abort();
    await secondHandle.dispose();
  }
});


test('SSE workspace-changed paths cover file create, edit and delete without leaking absolute paths', async (t) => {
  const env = await createEnv(t);
  const removable = join(env.repo, 'src', 'removable.txt');
  await writeFile(removable, 'before watch\n');
  const response = await fetch(env.base + '/api/events?sessionId=ok');
  const iterator = sseEvents(response)[Symbol.asyncIterator]();
  const ready = await iterator.next();
  assert.match(ready.value, /event: ready/);

  await writeFile(join(env.repo, 'src', 'new-hint.txt'), 'created\n');
  const created = await waitForChangedPath(iterator, 'src/new-hint.txt');
  assert.ok(created, 'expected workspace-changed with created file path');
  assert.ok(Array.isArray(created.data.paths));
  for (const rel of created.data.paths) {
    assert.ok(!rel.startsWith('/'), rel);
    assert.ok(!/^[A-Za-z]:/.test(rel), rel);
    assert.ok(!rel.includes('\\'), rel);
    assert.ok(!rel.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'), rel);
  }
  const repoPosix = env.repo.replace(/\\/g, '/');
  assert.ok(!created.raw.toLowerCase().includes(env.repo.toLowerCase()));
  assert.ok(!created.raw.toLowerCase().includes(repoPosix.toLowerCase()));

  await writeFile(join(env.repo, 'src', 'util.ts'), 'export const x: number = 2;\n');
  const edited = await waitForChangedPath(iterator, 'src/util.ts');
  assert.ok(edited, 'expected workspace-changed with edited file path');

  await rm(removable, { force: true });
  const deleted = await waitForChangedPath(iterator, 'src/removable.txt');
  assert.ok(deleted, 'expected workspace-changed with deleted file path');
  await iterator.return();
});

test('SSE ignores changes under ignored paths and OS junk files', async (t) => {
  const env = await createEnv(t);
  const controller = new AbortController();
  const response = await fetch(env.base + '/api/events?sessionId=ok', { signal: controller.signal });
  const iterator = sseEvents(response)[Symbol.asyncIterator]();
  await iterator.next();
  const pending = iterator.next().catch(() => null);
  await writeFile(join(env.repo, '.DS_Store'), 'junk-2');
  await writeFile(join(env.repo, 'Thumbs.db'), 'junk-2');
  await writeFile(join(env.repo, '.git', 'extra-ignored.txt'), 'junk');
  await writeFile(join(env.repo, 'node_modules', 'pkg', 'extra-ignored.js'), 'junk');
  await mkdir(join(env.repo, '.next'), { recursive: true });
  await writeFile(join(env.repo, '.next', 'bundle.js'), 'junk');
  const changed = await Promise.race([pending, sleep(1000).then(() => null)]);
  controller.abort();
  await pending;
  assert.equal(changed, null, 'ignored paths must not emit workspace-changed');
  await iterator.return().catch(() => {});
});

test('SSE hint normalization accepts safe relative paths and rejects unsafe values', () => {
  assert.equal(normalizeHintPath('src/app.js'), 'src/app.js');
  assert.equal(normalizeHintPath('src\\app.js'), 'src/app.js');
  assert.equal(normalizeHintPath('./src/app.js'), 'src/app.js');
  assert.equal(normalizeHintPath('././src/app.js'), 'src/app.js');
  assert.equal(normalizeHintPath('deep/nested/file name.txt'), 'deep/nested/file name.txt');
  assert.equal(normalizeHintPath('a'.repeat(512)), 'a'.repeat(512));
  const rejected = [
    '', '.', './', '/abs/path', '\\\\server\\\\share', '../x', 'a/../b', '../x/y', 'a/./b',
    'C:\\x', 'c:x', 'a//b', 'a/', 'bad\u0000name', 'line\nbreak', 'tab\there',
    'a'.repeat(513), '.git/config', 'node_modules/pkg/x.js', '.next/bundle.js',
    '.cache/x', '.turbo/x', '.DS_Store', 'sub/Thumbs.db', null, undefined, 42, {}
  ];
  for (const value of rejected) {
    assert.equal(normalizeHintPath(value), null, JSON.stringify(value));
  }
});

test('SSE watch filter drops directory change events and keeps files and renames', () => {
  assert.equal(shouldIgnoreWatchEvent('change', true), true);
  assert.equal(shouldIgnoreWatchEvent('change', false), false);
  assert.equal(shouldIgnoreWatchEvent('rename', true), false);
  assert.equal(shouldIgnoreWatchEvent('rename', false), false);
});

test('SSE hint accumulation omits paths on overflow or unsafe input', () => {
  const state = createHintState();
  for (let index = 0; index < MAX_HINT_PATHS; index += 1) {
    addPendingHint(state, 'dir/file-' + index + '.txt', 'change');
  }
  assert.equal(state.unknown, false);
  assert.equal(state.entries.size, MAX_HINT_PATHS);
  addPendingHint(state, 'dir/file-' + MAX_HINT_PATHS + '.txt', 'change');
  assert.equal(state.unknown, true);
  assert.equal(state.entries.size, 0);
  assert.ok(!('paths' in buildWorkspaceChangedData(state.unknown ? undefined : [...state.entries.keys()], 5)));

  const existing = createHintState();
  addPendingHint(existing, 'src/a.txt', 'change');
  addPendingHint(existing, 'src/a.txt', 'rename');
  addPendingHint(existing, 'src/b.txt', 'change');
  assert.equal(existing.unknown, false);
  assert.deepEqual([...existing.entries.keys()], ['src/a.txt', 'src/b.txt']);
  assert.ok(existing.entries.get('src/a.txt').has('change'));
  assert.ok(existing.entries.get('src/a.txt').has('rename'));

  const unsafe = createHintState();
  addPendingHint(unsafe, 'src/a.txt', 'change');
  addPendingHint(unsafe, '../escape.txt', 'change');
  assert.equal(unsafe.unknown, true);
  assert.equal(unsafe.entries.size, 0);

  const unknown = createHintState();
  addPendingHint(unknown, null, 'change');
  assert.equal(unknown.unknown, true);
});

test('SSE changed payload omits paths when absent, invalid, duplicated or over 64', () => {
  assert.deepEqual(buildWorkspaceChangedData(undefined, 1000), { at: 1000 });
  assert.deepEqual(buildWorkspaceChangedData(null, 1000), { at: 1000 });
  assert.deepEqual(buildWorkspaceChangedData([], 1000), { at: 1000 });
  assert.deepEqual(buildWorkspaceChangedData(['src/a.txt', '../bad'], 1000), { at: 1000 });
  assert.deepEqual(buildWorkspaceChangedData(['src/a.txt', './src/a.txt'], 1000), { at: 1000 });
  assert.deepEqual(buildWorkspaceChangedData(['.git/config'], 1000), { at: 1000 });
  const over = Array.from({ length: MAX_HINT_PATHS + 1 }, (_, index) => 'f' + index + '.txt');
  assert.deepEqual(buildWorkspaceChangedData(over, 1000), { at: 1000 });
  const max = Array.from({ length: MAX_HINT_PATHS }, (_, index) => 'f' + index + '.txt');
  assert.equal(buildWorkspaceChangedData(max, 1000).paths.length, MAX_HINT_PATHS);
  assert.deepEqual(buildWorkspaceChangedData(['src\\a.txt', './src/b.txt'], 1000), {
    at: 1000,
    paths: ['src/a.txt', 'src/b.txt']
  });
  assert.equal(typeof buildWorkspaceChangedData(['a.txt']).at, 'number');
});

test('search content preserves deterministic order and caps across concurrent batches', async (t) => {
  const env = await createEnv(t);
  const bulk = join(env.repo, 'batched');
  await mkdir(bulk, { recursive: true });
  for (let index = 0; index < 25; index += 1) {
    const lines = Array.from({ length: 10 }, (_, line) => 'needle ' + line);
    await writeFile(join(bulk, 'f' + String(index).padStart(2, '0') + '.txt'), lines.join('\n') + '\n');
  }
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  assert.equal(body.totalMatches, 200);
  assert.equal(body.truncated, true);
  assert.equal(body.truncationReason, 'result_limit');
  assert.equal(body.scannedFiles, 20);
  const bulkResults = body.results.filter((result) => result.dir === 'batched');
  assert.deepEqual(
    bulkResults.map((result) => result.path),
    Array.from({ length: 20 }, (_, index) => 'batched/f' + String(index).padStart(2, '0') + '.txt')
  );
  assert.ok(bulkResults.every((result) => result.matches.length === 10));
  const matchTotal = body.results.reduce((total, result) => total + result.matches.length, 0);
  assert.equal(matchTotal, 200);
});

test('search content stops at the 16 MiB byte budget in scan order', async (t) => {
  const env = await createEnv(t);
  const bytesDir = join(env.repo, 'bytes');
  await mkdir(bytesDir, { recursive: true });
  const block = 'a'.repeat(1024 * 1024);
  await Promise.all(
    Array.from({ length: 16 }, (_, index) =>
      writeFile(join(bytesDir, 'f' + String(index).padStart(2, '0') + '.txt'), block)
    )
  );
  await writeFile(join(bytesDir, 'f16.txt'), 'needle\n');
  const { body } = await getJson(env.base + '/api/search?sessionId=ok&q=needle&mode=content');
  assert.equal(body.truncated, true);
  assert.equal(body.truncationReason, 'byte_limit');
  assert.equal(body.scannedBytes, 16 * 1024 * 1024);
  assert.equal(body.scannedFiles, 17);
  assert.equal(body.results.length, 0);
});
