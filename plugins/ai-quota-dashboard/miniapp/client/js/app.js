import { $ } from './state.js';
import { t } from './i18n.js';
import { loadConfig, loadQuota, loadSettings } from './api.js';
import { toast } from './render.js';
import { initKeyModal } from './key-modal.js';
import { initSettingsModal } from './settings-modal.js';
import { applySettings } from './ui.js';

$('refreshBtn').onclick = loadQuota;
initKeyModal();
initSettingsModal();
loadSettings()
  .then(() => { applySettings(); return loadConfig(); })
  .then(loadQuota)
  .catch((error) => toast(t('initFailed', { message: error.message }), true));
