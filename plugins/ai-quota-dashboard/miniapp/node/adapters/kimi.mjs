import { fetchJson, toNumber } from './shared.mjs';

// 6. Kimi（月之暗面）：账户余额
export async function queryKimi(apiKey) {
  try {
    const res = await fetchJson('https://api.moonshot.cn/v1/users/me/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.code !== 0) {
      throw new Error(res.message ? String(res.message) : `code ${res.code}`);
    }
    const remaining = toNumber(res.data?.available_balance);
    return {
      provider: 'kimi',
      status: 'ok',
      data: {
        total: null, // 余额接口不返回总额度
        used: null,
        remaining,
        unit: '元',
        windowStart: null,
        windowEnd: null,
      },
    };
  } catch (error) {
    return { provider: 'kimi', status: 'error', error: String(error?.message ?? error) };
  }
}
