// AI 额度看板 Mini App Node 服务
// 路由：
//   GET  /dashboard        → 返回 client/index.html
//   GET  /api/quota        → 并发调用 8 个适配器，返回各家额度数据
//   GET  /api/config       → 返回已配置的 provider 列表（不返回密钥值）
//   POST /api/config       → 保存密钥配置，body: { provider, apiKey }
//   DELETE /api/config/:provider → 删除某家的密钥配置
//   GET  /api/settings     → 返回外观与语言设置（themeColor / backgroundColor / language）
//   PUT  /api/settings     → 部分更新设置，body: { themeColor?, backgroundColor?, language? }
// 密钥存储在 context.dataDir/config.json，设置存储在 context.dataDir/settings.json，
// 均原子写入（临时文件 + rename）。

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { sendJson } from './lib/http.mjs';
import { createDashboardRoute } from './routes/dashboard.mjs';
import { createQuotaRoute } from './routes/quota.mjs';
import { createConfigRoute } from './routes/config.mjs';
import { createSettingsRoute } from './routes/settings.mjs';

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientRoot, 'index.html'));
  const dataDir = context.dataDir;
  const routes = [
    createDashboardRoute({ clientRoot, clientEntry }),
    createQuotaRoute({ dataDir }),
    createConfigRoute({ dataDir }),
    createSettingsRoute({ dataDir }),
  ];

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      for (const route of routes) {
        if (await route(request, response, url)) return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      sendJson(response, 500, { error: String(error?.message ?? error) });
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
