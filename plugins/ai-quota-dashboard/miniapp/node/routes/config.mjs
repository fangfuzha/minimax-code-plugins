import { PROVIDERS } from '../adapters/index.mjs';
import { readJsonBody, sendJson } from '../lib/http.mjs';
import { CONFIG_FILENAME, readConfig, writeJsonAtomic } from '../lib/store.mjs';

export function createConfigRoute({ dataDir }) {
  return async function handleConfig(request, response, url) {
    // 查看配置状态（不返回密钥值）
    if (request.method === 'GET' && url.pathname === '/api/config') {
      const config = await readConfig(dataDir);
      const providers = PROVIDERS.map((provider) => ({
        provider,
        configured: Boolean(config[provider]?.apiKey),
      }));
      sendJson(response, 200, { providers });
      return true;
    }

    // 保存某家的密钥，body: { provider, apiKey }
    if (request.method === 'POST' && url.pathname === '/api/config') {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: 'invalid_json' });
        return true;
      }
      const { provider, apiKey } = body;
      if (!PROVIDERS.includes(provider)) {
        sendJson(response, 400, { error: 'unknown_provider', providers: PROVIDERS });
        return true;
      }
      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        sendJson(response, 400, { error: 'apiKey_required' });
        return true;
      }
      const config = await readConfig(dataDir);
      config[provider] = { apiKey: apiKey.trim() };
      await writeJsonAtomic(dataDir, CONFIG_FILENAME, config);
      sendJson(response, 200, { provider, saved: true });
      return true;
    }

    // 删除某家的密钥
    const deleteMatch = url.pathname.match(/^\/api\/config\/([a-z0-9_-]+)$/);
    if (request.method === 'DELETE' && deleteMatch) {
      const provider = deleteMatch[1];
      if (!PROVIDERS.includes(provider)) {
        sendJson(response, 400, { error: 'unknown_provider', providers: PROVIDERS });
        return true;
      }
      const config = await readConfig(dataDir);
      if (!(provider in config)) {
        sendJson(response, 200, { provider, deleted: false });
        return true;
      }
      delete config[provider];
      await writeJsonAtomic(dataDir, CONFIG_FILENAME, config);
      sendJson(response, 200, { provider, deleted: true });
      return true;
    }

    return false;
  };
}
