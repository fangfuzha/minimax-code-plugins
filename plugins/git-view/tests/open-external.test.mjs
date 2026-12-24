import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openExternal } from '../miniapp/node/lib/open-external.mjs';

function fakeSpawn({ mode = 'spawn', message = 'ENOENT' } = {}) {
  const calls = [];
  const children = [];
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options });
    if (mode === 'throw') throw new Error(message);
    const child = new EventEmitter();
    child.unrefCalled = false;
    child.unref = () => { child.unrefCalled = true; };
    children.push(child);
    if (mode === 'spawn') process.nextTick(() => child.emit('spawn'));
    else if (mode === 'error') process.nextTick(() => child.emit('error', new Error(message)));
    return child;
  };
  return { calls, children, spawnImpl };
}

test('openExternal：win32 用 rundll32.exe 且剔除 ELECTRON_RUN_AS_NODE', async () => {
  const saved = Object.entries(process.env).filter(([key]) => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE');
  process.env.ELECTRON_RUN_AS_NODE = '1';
  process.env.electron_run_as_node = '1';
  try {
    const { calls, children, spawnImpl } = fakeSpawn();
    const url = 'https://github.com/o/r?a=1&b=2';
    const result = await openExternal(url, { platform: 'win32', spawnImpl });
    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'rundll32.exe');
    assert.deepEqual(calls[0].args, ['url.dll,FileProtocolHandler', url]);
    const options = calls[0].options;
    assert.equal(options.detached, true);
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.windowsHide, true);
    assert.ok(!Object.keys(options.env).some((key) => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'));
    assert.equal(children[0].unrefCalled, true);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  }
});

test('openExternal：darwin 用 open、linux 用 xdg-open', async () => {
  for (const [platform, command] of [['darwin', 'open'], ['linux', 'xdg-open']]) {
    const { calls, spawnImpl } = fakeSpawn();
    const url = 'https://github.com/o/r';
    const result = await openExternal(url, { platform, spawnImpl });
    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, command);
    assert.deepEqual(calls[0].args, [url]);
    assert.equal(calls[0].options.detached, true);
    assert.equal(calls[0].options.stdio, 'ignore');
    assert.equal(calls[0].options.windowsHide, false);
  }
});

test('openExternal：拒绝非 https 与未知平台，且不 spawn', async () => {
  for (const url of ['http://github.com/o/r', 'file:///tmp/repo', 'javascript:alert(1)', 'ftp://example.com/x', '', null, undefined]) {
    const { calls, spawnImpl } = fakeSpawn();
    const result = await openExternal(url, { platform: 'win32', spawnImpl });
    assert.deepEqual(result, { ok: false, reason: 'invalid-url' }, String(url));
    assert.equal(calls.length, 0);
  }
  const { calls, spawnImpl } = fakeSpawn();
  const unsupported = await openExternal('https://github.com/o/r', { platform: 'freebsd', spawnImpl });
  assert.deepEqual(unsupported, { ok: false, reason: 'unsupported-platform:freebsd' });
  assert.equal(calls.length, 0);
});

test('openExternal：spawn error 与同步抛错返回 ok:false', async () => {
  const errorSpawn = fakeSpawn({ mode: 'error', message: 'spawn ENOENT' });
  const errored = await openExternal('https://github.com/o/r', { platform: 'linux', spawnImpl: errorSpawn.spawnImpl });
  assert.deepEqual(errored, { ok: false, reason: 'spawn ENOENT' });

  const throwSpawn = fakeSpawn({ mode: 'throw', message: 'boom' });
  const thrown = await openExternal('https://github.com/o/r', { platform: 'linux', spawnImpl: throwSpawn.spawnImpl });
  assert.deepEqual(thrown, { ok: false, reason: 'boom' });
});

test('openExternal：在 spawn 事件后才 resolve 成功', async () => {
  let child;
  let resolved = false;
  const spawnImpl = () => {
    child = new EventEmitter();
    child.unref = () => {};
    return child;
  };
  const promise = openExternal('https://github.com/o/r', { platform: 'linux', spawnImpl });
  promise.then(() => { resolved = true; });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.equal(resolved, false);
  child.emit('spawn');
  assert.deepEqual(await promise, { ok: true });
});
