import { spawn as nodeSpawn } from 'node:child_process';

/**
 * 为 URL 选择不经 shell 的系统打开命令。
 * 不能经 cmd /c start：URL 中的 & | < > ^ % ( ) 会被 cmd 当作命令语法执行（命令注入）。
 * rundll32 + FileProtocolHandler 直接交给 ShellExecute，URL 原样作为单个参数传递，不经任何 shell。
 */
export function spawnCommandForUrl(url, platform = process.platform) {
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], windowsHide: true };
  if (platform === 'darwin') return { command: 'open', args: [url], windowsHide: false };
  if (platform === 'linux') return { command: 'xdg-open', args: [url], windowsHide: false };
  return null;
}

/**
 * Mini App runner 以 ELECTRON_RUN_AS_NODE=1 启动。若子进程仍带这个变量，
 * 注册的协议处理器会以纯 Node 模式启动而不是桌面端，导致链接被静默丢弃。
 * 从子进程环境中剔除它（大小写不敏感）。
 */
export function childEnvForOpen(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue;
    clean[key] = value;
  }
  return clean;
}

/**
 * 用系统默认浏览器打开一个 https URL（detached，不等待浏览器退出）。
 * 只接受 https://；拒绝时不 spawn。返回 { ok: true } 或 { ok: false, reason }。
 */
export function openExternal(url, { platform = process.platform, spawnImpl = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
      resolve({ ok: false, reason: 'invalid-url' });
      return;
    }
    const spec = spawnCommandForUrl(url, platform);
    if (!spec) {
      resolve({ ok: false, reason: 'unsupported-platform:' + platform });
      return;
    }
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawnImpl(spec.command, spec.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: spec.windowsHide,
        env: childEnvForOpen(process.env)
      });
    } catch (err) {
      finish({ ok: false, reason: err?.message ?? String(err) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish({ ok: false, reason: 'spawn-failed' });
      return;
    }
    child.once('error', (err) => finish({ ok: false, reason: err?.message ?? String(err) }));
    child.once('spawn', () => {
      try { child.unref?.(); } catch { /* ignore */ }
      finish({ ok: true });
    });
  });
}
