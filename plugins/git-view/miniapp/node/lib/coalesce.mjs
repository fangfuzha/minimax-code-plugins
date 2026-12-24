// 并发单飞（in-flight coalescing）：只共享正在进行中的 Promise，
// 一旦 settle（resolve/reject）立即清理，不做结果缓存，避免陈旧数据。
const inflight = new Map();
const fnIds = new WeakMap();
let nextFnId = 1;

/** 把函数对象映射为稳定的字符串标识，用于区分不同的 runGit 包装器。 */
export function identityKey(fn) {
  if (typeof fn !== 'function') return '0';
  let id = fnIds.get(fn);
  if (id === undefined) {
    id = nextFnId;
    nextFnId += 1;
    fnIds.set(fn, id);
  }
  return String(id);
}

/** 同一 key 的并发调用共享同一个 Promise；结束后立即清理，顺序调用会重新执行。 */
export function singleFlight(key, fn) {
  const keyText = String(key);
  const existing = inflight.get(keyText);
  if (existing) return existing;
  const promise = Promise.resolve().then(fn);
  inflight.set(keyText, promise);
  const cleanup = () => {
    if (inflight.get(keyText) === promise) inflight.delete(keyText);
  };
  promise.then(cleanup, cleanup);
  return promise;
}
