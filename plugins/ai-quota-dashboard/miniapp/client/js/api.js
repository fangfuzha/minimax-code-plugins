import { $, DEFAULT_SETTINGS, setConfiguredSet, setQuotaCache, setSettings } from './state.js';
import { renderCards, renderSummary, toast } from './render.js';
import { t } from './i18n.js';

export async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

export async function loadQuota() {
  const btn = $('refreshBtn');
  const label = $('refreshLabel');
  btn.disabled = true;
  label.textContent = t('refreshing');
  try {
    const body = await fetchJson('/api/quota');
    setQuotaCache(Array.isArray(body.results) ? body.results : []);
    renderCards();
    renderSummary();
    const now = new Date();
    const p = (x) => String(x).padStart(2, '0');
    toast(t('refreshed', { time: p(now.getHours()) + ':' + p(now.getMinutes()) + ':' + p(now.getSeconds()) }));
  } catch (error) {
    toast(t('loadFailed', { message: error.message }), true);
  } finally {
    btn.disabled = false;
    label.textContent = t('refresh');
  }
}

export async function loadConfig() {
  const body = await fetchJson('/api/config');
  setConfiguredSet(
    (body.providers ?? []).filter((p) => p.configured).map((p) => p.provider));
}

export async function loadSettings() {
  try {
    const body = await fetchJson('/api/settings');
    setSettings({ ...DEFAULT_SETTINGS, ...(body.settings ?? {}) });
  } catch {
    setSettings({ ...DEFAULT_SETTINGS });
  }
}

export async function saveSettings(next) {
  const body = await fetchJson('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(next),
  });
  return body;
}
