import { fetchJson, toNumber } from './shared.mjs';

// 1. MiniMax：Coding Plan 剩余配额
// 注意：current_interval_usage_count 是「剩余配额」，不是已用量
export async function queryMinimax(apiKey) {
  try {
    const res = await fetchJson('https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const total = toNumber(res.current_interval_total_count);
    const remaining = toNumber(res.current_interval_usage_count); // 剩余配额
    const used = total !== null && remaining !== null ? total - remaining : null;
    return {
      provider: 'minimax',
      status: 'ok',
      data: {
        total,
        used,
        remaining,
        unit: '次',
        windowStart: res.current_interval_start_time ?? null,
        windowEnd: res.current_interval_end_time ?? null,
      },
    };
  } catch (error) {
    return { provider: 'minimax', status: 'error', error: String(error?.message ?? error) };
  }
}
