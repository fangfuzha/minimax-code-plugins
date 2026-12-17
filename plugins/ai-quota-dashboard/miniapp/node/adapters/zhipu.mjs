import { fetchJson, toNumber } from './shared.mjs';

// 5. 智谱：用量配额（注意：Authorization 不加 Bearer 前缀）
export async function queryZhipu(apiKey) {
  try {
    const res = await fetchJson('https://open.bigmodel.cn/api/monitor/usage/quota/limit', {
      headers: { Authorization: apiKey },
    });
    if (res.code !== 200 || res.success !== true) {
      throw new Error(res.msg ? String(res.msg) : `code ${res.code}`);
    }
    const limits = (Array.isArray(res.data?.limits) ? res.data.limits : [])
      .filter((item) => item.type === 'CREDIT_LIMIT')
      .sort((a, b) => toNumber(a.nextResetTime) - toNumber(b.nextResetTime)); // 按重置时间升序
    const primary = limits[0] ?? null; // 前条目为 5 小时窗口
    const data = {
      total: primary ? toNumber(primary.number) : null,
      used: primary ? toNumber(primary.currentValue) : null,
      remaining: primary ? toNumber(primary.remaining) : null,
      unit: primary?.unit ? String(primary.unit) : null,
      level: res.data?.level ?? null,
      windowStart: null,
      windowEnd: primary?.nextResetTime ? new Date(toNumber(primary.nextResetTime)).toISOString() : null,
      // 全部窗口（含每周窗口），便于前端展示
      windows: limits.map((item) => ({
        type: item.type,
        unit: item.unit ? String(item.unit) : null,
        total: toNumber(item.number),
        used: toNumber(item.currentValue),
        remaining: toNumber(item.remaining),
        percentage: toNumber(item.percentage),
        resetAt: item.nextResetTime ? new Date(toNumber(item.nextResetTime)).toISOString() : null,
      })),
    };
    return { provider: 'zhipu', status: 'ok', data };
  } catch (error) {
    return { provider: 'zhipu', status: 'error', error: String(error?.message ?? error) };
  }
}
