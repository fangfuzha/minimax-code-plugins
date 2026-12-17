import { fetchJson, toNumber } from './shared.mjs';

// 4. DeepSeek：账户余额
export async function queryDeepSeek(apiKey) {
  try {
    const res = await fetchJson('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const balance = Array.isArray(res.balance_infos) ? res.balance_infos[0] : null;
    if (!balance) throw new Error('响应缺少 balance_infos');
    const total = toNumber(balance.total_balance);
    const granted = toNumber(balance.granted_balance) ?? 0;
    const toppedUp = toNumber(balance.topped_up_balance) ?? 0;
    const used = total !== null ? granted + toppedUp - total : null; // 赠送+充值-总额=已消耗
    return {
      provider: 'deepseek',
      status: 'ok',
      data: {
        total,
        used,
        remaining: total,
        unit: balance.currency ? String(balance.currency) : null,
        isAvailable: res.is_available ?? null,
        windowStart: null,
        windowEnd: null,
      },
    };
  } catch (error) {
    return { provider: 'deepseek', status: 'error', error: String(error?.message ?? error) };
  }
}
