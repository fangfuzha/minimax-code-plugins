import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityKey, singleFlight } from '../miniapp/node/lib/coalesce.mjs';

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

test('singleFlight：同 key 并发共享一次执行与同一 Promise', async () => {
  let calls = 0;
  const gate = deferred();
  const fn = () => {
    calls += 1;
    return gate.promise;
  };
  const p1 = singleFlight('coalesce:same', fn);
  const p2 = singleFlight('coalesce:same', fn);
  assert.equal(p1, p2);
  gate.resolve('value');
  assert.deepEqual(await Promise.all([p1, p2]), ['value', 'value']);
  assert.equal(calls, 1);
});

test('singleFlight：不同 key 独立执行', async () => {
  const gateA = deferred();
  const gateB = deferred();
  let callsA = 0;
  let callsB = 0;
  const p1 = singleFlight('coalesce:key-a', () => {
    callsA += 1;
    return gateA.promise;
  });
  const p2 = singleFlight('coalesce:key-b', () => {
    callsB += 1;
    return gateB.promise;
  });
  assert.notEqual(p1, p2);
  gateA.resolve('a');
  gateB.resolve('b');
  assert.equal(await p1, 'a');
  assert.equal(await p2, 'b');
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);
});

test('singleFlight：resolve 后清理，顺序调用重新执行', async () => {
  let calls = 0;
  const first = singleFlight('coalesce:seq', async () => {
    calls += 1;
    return calls;
  });
  assert.equal(await first, 1);
  const second = singleFlight('coalesce:seq', async () => {
    calls += 1;
    return calls;
  });
  assert.notEqual(first, second);
  assert.equal(await second, 2);
  assert.equal(calls, 2);
});

test('singleFlight：reject 后清理，后续调用重新执行', async () => {
  let calls = 0;
  const gate = deferred();
  const fn = () => {
    calls += 1;
    return gate.promise;
  };
  const p1 = singleFlight('coalesce:reject', fn);
  const p2 = singleFlight('coalesce:reject', fn);
  assert.equal(p1, p2);
  gate.reject(new Error('boom'));
  await assert.rejects(p1, /boom/);
  await assert.rejects(p2, /boom/);
  const ok = singleFlight('coalesce:reject', async () => {
    calls += 1;
    return 'ok';
  });
  assert.equal(await ok, 'ok');
  assert.equal(calls, 2);
});

test('singleFlight：fn 同步抛错也正确清理', async () => {
  let calls = 0;
  const thrower = () => {
    calls += 1;
    throw new Error('sync boom');
  };
  await assert.rejects(() => singleFlight('coalesce:throw', thrower), /sync boom/);
  const recovered = await singleFlight('coalesce:throw', async () => {
    calls += 1;
    return 'recovered';
  });
  assert.equal(recovered, 'recovered');
  assert.equal(calls, 2);
  await assert.rejects(() => singleFlight('coalesce:throw-2', thrower), /sync boom/);
  assert.equal(await singleFlight('coalesce:throw-2', async () => 'ok'), 'ok');
});

test('identityKey：同一函数稳定、不同函数区分', () => {
  const a = () => {};
  const b = () => {};
  assert.equal(identityKey(a), identityKey(a));
  assert.notEqual(identityKey(a), identityKey(b));
});
