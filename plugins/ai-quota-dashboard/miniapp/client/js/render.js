import { PROVIDER_ICONS, PROVIDER_META, PROVIDERS } from './icons.js';
import { escapeHtml, fmt, fmtTime } from './format.js';
import { providerName, t } from './i18n.js';
import { $, quotaCache } from './state.js';

function iconHtml(provider) {
  const icon = PROVIDER_ICONS[provider];
  if (!icon) return `<span class="icon">${(PROVIDER_META[provider] ?? { icon: '❓' }).icon}</span>`;
  return `<span class="icon" data-provider="${escapeHtml(provider)}">${icon}</span>`;
}

function cardHtml(item) {
  const name = providerName(item.provider);
  const d = item.data;
  const badge =
    item.status === 'ok'
      ? '<span class="badge ok">' + t('statusOk') + '</span>'
      : item.status === 'unconfigured'
        ? '<span class="badge unconfigured">' + t('statusUnconfigured') + '</span>'
        : '<span class="badge error">' + t('statusError') + '</span>';
  const unit = d?.unit ? ' ' + d.unit : '';
  let metrics;
  if (item.status === 'ok' && d) {
    metrics = `
      <div class="metrics">
        <div class="metric"><div class="label">${t('metricTotal')}</div><div class="value">${fmt(d.total)}${escapeHtml(unit)}</div></div>
        <div class="metric"><div class="label">${t('metricUsed')}</div><div class="value">${fmt(d.used)}</div></div>
        <div class="metric"><div class="label">${t('metricRemaining')}</div><div class="value">${fmt(d.remaining)}</div></div>
      </div>`;
  } else {
    metrics = `
      <div class="metrics">
        <div class="metric"><div class="label">${t('metricTotal')}</div><div class="value dim">-</div></div>
        <div class="metric"><div class="label">${t('metricUsed')}</div><div class="value dim">-</div></div>
        <div class="metric"><div class="label">${t('metricRemaining')}</div><div class="value dim">-</div></div>
      </div>`;
  }
  let progress = '';
  if (item.status === 'ok' && d && d.total && d.remaining !== null) {
    const pct = Math.min(100, Math.max(0, ((d.total - d.remaining) / d.total) * 100));
    progress = `<div class="progress"><div style="width:${pct.toFixed(1)}%"></div></div>`;
  }
  let extra = '';
  if (item.status === 'error') {
    extra = `<div class="extra extra-error"><span class="err-text">⚠ ${escapeHtml(item.error || t('requestFailed'))}</span></div>`;
  } else if (d) {
    const bits = [];
    if (d.windowEnd) bits.push(t('resetAt', { time: fmtTime(d.windowEnd) }));
    if (d.windowStart && d.windowEnd) bits.push(t('windowRange', { start: fmtTime(d.windowStart), end: fmtTime(d.windowEnd) }));
    if (d.level) bits.push(t('level', { level: String(d.level) }));
    if (d.isAvailable !== null && d.isAvailable !== undefined) bits.push(d.isAvailable ? t('accountAvailable') : t('accountUnavailable'));
    if (d.outputTokens !== null && d.outputTokens !== undefined) bits.push(t('outputTokens', { value: fmt(d.outputTokens) }));
    if (d.requests !== null && d.requests !== undefined) bits.push(t('requests', { value: fmt(d.requests) }));
    if (d.windows && d.windows.length > 1) {
      const next = d.windows.find((w) => w.resetAt);
      if (next) bits.push(t('nextWindowReset', { time: fmtTime(next.resetAt) }));
    }
    const plainText = bits.join(' · ');
    extra = bits.length
      ? `<div class="extra extra-info" title="${escapeHtml(plainText)}">${escapeHtml(plainText)}</div>`
      : '';
  }
  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">${iconHtml(item.provider)}${escapeHtml(name)} ${badge}</div>
        <button class="gear" data-provider="${escapeHtml(item.provider)}" title="${escapeHtml(t('gearTitle', { name }))}">⚙️</button>
      </div>
      ${metrics}
      ${progress}
      ${extra}
    </div>`;
}

const STATUS_RANK = new Map([
  ['ok', 0],
  ['error', 1],
  ['unconfigured', 2],
]);

export function renderCards() {
  // 有效配置优先：ok → error → unconfigured（未知状态归入未配置组），同组保持原顺序；不修改 quotaCache
  const ordered = quotaCache
    .map((item, index) => ({ item, index, rank: STATUS_RANK.get(item?.status) ?? 2 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
  $('cards').innerHTML = ordered.map(cardHtml).join('');
}

export function renderSummary() {
  const configured = quotaCache.filter((q) => q.status !== 'unconfigured').length;
  let total = 0, used = 0, remaining = 0, hasTotal = false;
  for (const q of quotaCache) {
    if (q.status !== 'ok' || !q.data) continue;
    const d = q.data;
    if (d.total !== null && d.total !== undefined) { total += d.total; hasTotal = true; }
    if (d.remaining !== null && d.remaining !== undefined) remaining += d.remaining;
    if (d.used !== null && d.used !== undefined) used += d.used;
  }
  $('sumConfigured').textContent = `${configured} / ${PROVIDERS.length}`;
  $('sumTotal').textContent = hasTotal ? fmt(total) : '-';
  $('sumUsed').textContent = fmt(used);
  $('sumRemaining').textContent = fmt(remaining);
}

let toastTimer = null;
export function toast(message, isErr) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 2600);
}
