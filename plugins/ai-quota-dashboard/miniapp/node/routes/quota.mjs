import { ADAPTERS, PROVIDERS } from '../adapters/index.mjs';
import { sendJson } from '../lib/http.mjs';
import { readConfig } from '../lib/store.mjs';

export function createQuotaRoute({ dataDir }) {
  return async function handleQuota(request, response, url) {
    // 查询各家额度：并发调用适配器，未配置的返回 unconfigured
    if (request.method !== 'GET' || url.pathname !== '/api/quota') return false;
    const config = await readConfig(dataDir);
    const results = await Promise.all(
      PROVIDERS.map(async (provider) => {
        const apiKey = config[provider]?.apiKey;
        if (!apiKey) return { provider, status: 'unconfigured' };
        const adapter = ADAPTERS[provider];
        return adapter(apiKey);
      }),
    );
    sendJson(response, 200, { results });
    return true;
  };
}
