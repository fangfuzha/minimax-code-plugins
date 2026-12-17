import { $, configuredSet, modalProvider, setModalProvider } from './state.js';
import { PROVIDER_META } from './icons.js';
import { providerName, t } from './i18n.js';
import { fetchJson, loadConfig, loadQuota } from './api.js';
import { toast } from './render.js';

// --- 密钥设置模态窗口（入口为各卡片右上角的齿轮图标） ---
export function updateModalStatus() {
  if (!modalProvider) return;
  const on = configuredSet.has(modalProvider);
  $('modalStatus').textContent = on ? t('configured') : t('notConfigured');
  $('modalStatus').className = 'modal-status' + (on ? ' on' : '');
}

export function updateKeyModalTexts() {
  if (!modalProvider) return;
  const icon = PROVIDER_META[modalProvider]?.icon ?? '❓';
  const name = providerName(modalProvider);
  $('modalTitle').textContent = icon + ' ' + t('keyModalTitle', { name });
  $('modalLabel').textContent = t('apiKeyFor', { name });
  $('modalKey').placeholder = t('keyPlaceholderFor', { name });
  updateModalStatus();
}

export function openKeyModal(provider) {
  setModalProvider(provider);
  $('modalKey').value = '';
  updateKeyModalTexts();
  $('keyModal').classList.add('show');
  $('modalKey').focus();
}

export function closeKeyModal() {
  setModalProvider(null);
  $('keyModal').classList.remove('show');
}

export function initKeyModal() {
  $('cards').addEventListener('click', (event) => {
    const btn = event.target.closest('.gear');
    if (btn) openKeyModal(btn.dataset.provider);
  });
  $('modalClose').onclick = closeKeyModal;
  $('keyModal').addEventListener('click', (event) => {
    if (event.target === $('keyModal')) closeKeyModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('keyModal').classList.contains('show')) closeKeyModal();
  });
  $('modalSave').onclick = async () => {
    if (!modalProvider) return;
    const name = providerName(modalProvider);
    const value = $('modalKey').value.trim();
    if (!value) { toast(t('needKey'), true); return; }
    $('modalSave').disabled = true;
    try {
      await fetchJson('/api/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: modalProvider, apiKey: value }),
      });
      $('modalKey').value = '';
      await loadConfig();
      updateModalStatus();
      await loadQuota();
      toast(t('keySaved', { name }));
    } catch (error) {
      toast(t('saveFailed', { message: error.message }), true);
    } finally {
      $('modalSave').disabled = false;
    }
  };
  $('modalClear').onclick = async () => {
    if (!modalProvider) return;
    const name = providerName(modalProvider);
    $('modalClear').disabled = true;
    try {
      await fetchJson('/api/config/' + modalProvider, { method: 'DELETE' });
      $('modalKey').value = '';
      await loadConfig();
      updateModalStatus();
      await loadQuota();
      toast(t('keyCleared', { name }));
    } catch (error) {
      toast(t('clearFailed', { message: error.message }), true);
    } finally {
      $('modalClear').disabled = false;
    }
  };
}
