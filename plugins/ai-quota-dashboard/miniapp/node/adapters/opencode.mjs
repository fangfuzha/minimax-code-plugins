import { fetchJson, toNumber } from './shared.mjs';

// 8. OpenCode：Go 计划用量（滚动/周/月三个窗口的百分比）
// 端点：GET https://opencode.ai/inference/go/v1/usage，Bearer 鉴权
// 注意：这里返回的是 Go 套餐限额用量百分比，不是 Zen/Console 的账户余额；
// 官方目前没有公开的账户余额 API（余额只能在 Console 网页里看）。
export async function queryOpencode(apiKey) {
  try {
    const res = await fetchJson('https://opencode.ai/inference/go/v1/usage', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const usage = res?.usage && typeof res.usage === 'object' ? res.usage : {};
    const windows = ['rolling', 'weekly', 'monthly']
      .filter((type) => usage[type] && typeof usage[type] === 'object')
      .map((type) => {
        const percent = toNumber(usage[type].percent);
        return {
          type,
          unit: '%',
          total: 100,
          used: percent,
          remaining: percent === null ? null : 100 - percent,
          percentage: percent,
          status: usage[type].status ? String(usage[type].status) : null,
          resetAt: usage[type].resetsAt ? String(usage[type].resetsAt) : null,
        };
      });
    if (!windows.length) throw new Error('响应缺少 usage 窗口');
    const primary = windows.find((item) => item.type === 'monthly') ?? windows[0];
    return {
      provider: 'opencode',
      status: 'ok',
      data: {
        total: primary.total,
        used: primary.used,
        remaining: primary.remaining,
        unit: '%',
        windowStart: null,
        windowEnd: primary.resetAt,
        windows,
      },
    };
  } catch (error) {
    return { provider: 'opencode', status: 'error', error: String(error?.message ?? error) };
  }
}
