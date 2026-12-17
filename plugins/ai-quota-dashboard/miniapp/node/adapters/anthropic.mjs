import { fetchJson, toNumber } from './shared.mjs';

// 3. Anthropic：组织级 token 用量分析（需要组织级 key）
export async function queryAnthropic(apiKey) {
  try {
    const res = await fetchJson('https://api.anthropic.com/v1/organizations/analytics/usage', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const rows = Array.isArray(res.data) ? res.data : [];
    const totalTokens =
      toNumber(res.total_tokens) ??
      (rows.length ? rows.reduce((sum, row) => sum + (toNumber(row.total_tokens) ?? 0), 0) : null);
    const outputTokens = toNumber(res.output_tokens) ?? null;
    return {
      provider: 'anthropic',
      status: 'ok',
      data: {
        total: null, // 分析接口不返回额度上限
        used: totalTokens,
        remaining: null,
        unit: 'tokens',
        outputTokens,
        windowStart: null,
        windowEnd: null,
      },
    };
  } catch (error) {
    return { provider: 'anthropic', status: 'error', error: String(error?.message ?? error) };
  }
}
