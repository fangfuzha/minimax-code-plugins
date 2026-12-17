import { fetchJson, toNumber } from './shared.mjs';

// 7. 豆包（火山引擎）：推理用量
// 鉴权：优先 Bearer token（火山引擎 API Key 方式）；AccessKey 签名方式需额外密钥，不在单 key 配置范围内
export async function queryVolcengine(apiKey) {
  try {
    const res = await fetchJson(
      'https://ark.cn-beijing.volcengineapi.com/?Action=GetInferenceUsage&Version=2024-01-01',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: '{}',
      },
    );
    const result = res.Result ?? res;
    const used = toNumber(result.TotalTokens ?? result.total_tokens) ?? null;
    const requests = toNumber(result.TotalCount ?? result.total_count) ?? null;
    return {
      provider: 'volcengine',
      status: 'ok',
      data: {
        total: null, // 用量接口不返回额度上限
        used,
        remaining: null,
        unit: 'tokens',
        requests,
        windowStart: null,
        windowEnd: null,
      },
    };
  } catch (error) {
    return { provider: 'volcengine', status: 'error', error: String(error?.message ?? error) };
  }
}
