import { fetchJson, toNumber } from './shared.mjs';

// 2. OpenAI：组织级用量成本（需要组织级 key）
export async function queryOpenAI(apiKey) {
  try {
    const res = await fetchJson('https://api.openai.com/v1/organization/costs', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const costs = Array.isArray(res.costs) ? res.costs : Array.isArray(res.data) ? res.data : [];
    const total = costs.reduce((sum, item) => sum + (toNumber(item.amount) ?? 0), 0);
    const currency = costs.find((item) => item.currency)?.currency ?? null;
    return {
      provider: 'openai',
      status: 'ok',
      data: {
        total,
        used: total, // 成本口径：已花费即用量
        remaining: null, // 组织成本接口不返回剩余额度
        unit: currency ? String(currency) : null,
        windowStart: null,
        windowEnd: null,
      },
    };
  } catch (error) {
    return { provider: 'openai', status: 'error', error: String(error?.message ?? error) };
  }
}
