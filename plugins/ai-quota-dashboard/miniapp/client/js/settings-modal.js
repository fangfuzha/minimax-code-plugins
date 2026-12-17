import { $, DEFAULT_SETTINGS, settings, setSettings } from './state.js';
import { saveSettings } from './api.js';
import { toast } from './render.js';
import { t } from './i18n.js';
import { applyColors, applySettings } from './ui.js';
import { createColorPicker, normalizeHex } from './color-picker.js';

// --- 设置面板（前景色 / 背景色 / 语言，默认均跟随宿主，选择即生效） ---
const COLOR_FIELDS = [
  {
    key: 'themeColor', groupId: 'themeColorGroup', triggerId: 'themeColorCustomOption', swatchId: 'themeColorCustomSwatch',
    popoverId: 'themeColorPopover', svId: 'themeColorSv', svThumbId: 'themeColorSvThumb',
    hueId: 'themeColorHue', hueThumbId: 'themeColorHueThumb', hexInputId: 'themeColorPickerHex',
    hexErrorId: 'themeColorPickerHexError', hostVar: '--accent',
  },
  {
    key: 'backgroundColor', groupId: 'backgroundColorGroup', triggerId: 'bgColorCustomOption', swatchId: null,
    popoverId: 'bgColorPopover', svId: 'bgColorSv', svThumbId: 'bgColorSvThumb',
    hueId: 'bgColorHue', hueThumbId: 'bgColorHueThumb', hexInputId: 'bgColorPickerHex',
    hexErrorId: 'bgColorPickerHexError', hostVar: '--bg',
  },
];
const LANGUAGE_GROUP_ID = 'languageGroup';
const CUSTOM_OPTION_VALUE = 'custom';
const CUSTOM_SWATCH_PLACEHOLDER = 'conic-gradient(from 0deg, #0a84ff, #bf5af2, #ff375f, #ff9f0a, #30d158, #0a84ff)';

// 最近一次服务端确认的设置（保存失败时回滚）与串行保存队列（连续点击合并为最后一次）
let confirmed = null;
let pending = null;
let saving = false;
let lastFocused = null;
// 当前打开的取色浮层（互斥）与各字段取色控制器
let activePicker = null;
const pickers = new Map();

function normalizeColor(value) {
  const s = String(value || '').trim().toLowerCase();
  if (s === 'auto') return 'auto';
  return normalizeHex(s) ?? 'auto';
}

function normalizeLanguage(value) {
  return value === 'zh' || value === 'en' ? value : 'auto';
}

function sameSettings(a, b) {
  return a.themeColor === b.themeColor && a.backgroundColor === b.backgroundColor && a.language === b.language;
}

function hostColorHex(variable) {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
    const match = String(raw).match(/#[0-9a-fA-F]{6}/);
    return match ? match[0].toLowerCase() : '#000000';
  } catch {
    return '#000000';
  }
}

function radioList(groupId) {
  const group = $(groupId);
  return group ? Array.from(group.querySelectorAll('[role="radio"]')) : [];
}

// 选中的选项值：auto 或仍存在的预设值原样返回，其余合法 hex 一律归入「自定义」
function selectedOptionValue(field, value) {
  if (value === 'auto') return 'auto';
  const preset = radioList(field.groupId).find((radio) => radio.dataset && radio.dataset.value === value);
  return preset ? value : CUSTOM_OPTION_VALUE;
}

// roving tabindex：选中项 tabindex=0，其余 -1；无匹配项（自定义颜色）时回退到第一项
function syncRadioGroup(radios, value) {
  let matched = null;
  for (const radio of radios) {
    const on = radio.dataset.value === value;
    if (on) matched = radio;
    radio.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const tabbable = matched || radios[0] || null;
  for (const radio of radios) {
    const isTab = radio === tabbable;
    radio.setAttribute('tabindex', isTab ? '0' : '-1');
    radio.tabIndex = isTab ? 0 : -1;
  }
}

function colorShownValue(field, value = normalizeColor(settings[field.key])) {
  return value === 'auto' ? hostColorHex(field.hostVar) : value;
}

function paintColorField(field, fieldValue, { preview = false } = {}) {
  const value = normalizeColor(fieldValue);
  const selected = selectedOptionValue(field, value);
  if (field.swatchId) {
    const swatch = $(field.swatchId);
    if (swatch && swatch.style && typeof swatch.style.setProperty === 'function') {
      // 「自定义」色块：自定义值或取色预览时显示该 hex，否则显示占位渐变
      const swatchValue = preview || selected === CUSTOM_OPTION_VALUE ? value : CUSTOM_SWATCH_PLACEHOLDER;
      swatch.style.setProperty('--swatch', swatchValue);
    }
  }
  return colorShownValue(field, value);
}

function syncColorField(field) {
  const value = normalizeColor(settings[field.key]);
  const radios = radioList(field.groupId);
  syncRadioGroup(radios, selectedOptionValue(field, value));
  // 取色浮层拖动/输入预览中时不用旧设置覆盖该字段的色块
  if (activePicker && activePicker.field.key === field.key && activePicker.picker.isOpen() && activePicker.picker.isDirty()) return;
  paintColorField(field, value);
}

function syncPanel() {
  for (const field of COLOR_FIELDS) syncColorField(field);
  syncRadioGroup(radioList(LANGUAGE_GROUP_ID), normalizeLanguage(settings.language));
  if (activePicker && activePicker.picker.isOpen() && !activePicker.picker.isDirty()) {
    activePicker.picker.sync(colorShownValue(activePicker.field));
  }
}

function snapshotConfirmed() {
  if (confirmed === null) confirmed = { ...settings };
}

function rollback() {
  if (!confirmed) return;
  setSettings({ ...confirmed });
  applySettings();
  syncPanel();
}

function queueSave() {
  pending = { ...settings };
  if (!saving) void flushSave();
}

async function flushSave() {
  if (saving) return;
  saving = true;
  try {
    while (pending) {
      const target = pending;
      pending = null;
      try {
        const body = await saveSettings({ ...target });
        const saved = { ...DEFAULT_SETTINGS, ...((body && body.settings) || target) };
        confirmed = { ...saved };
        if (!pending && sameSettings(settings, target)) {
          setSettings({ ...saved });
          applySettings();
          syncPanel();
        }
      } catch (error) {
        pending = null;
        rollback();
        toast(t('settingsSaveFailed', { message: error.message }), true);
        break;
      }
    }
  } finally {
    saving = false;
  }
}

function applySetting(key, rawValue) {
  const value = key === 'language' ? normalizeLanguage(rawValue) : normalizeColor(rawValue);
  if (settings[key] === value) {
    syncPanel();
    return;
  }
  snapshotConfirmed();
  setSettings({ ...settings, [key]: value });
  applySettings();
  syncPanel();
  queueSave();
}

function previewFieldColor(field, hex) {
  // 本地实时预览：只改内联 CSS 变量与自定义色块，不改 settings、不发请求
  applyColors({ ...settings, [field.key]: hex });
  paintColorField(field, hex, { preview: true });
}

function commitFieldColor(field, hex) {
  if (normalizeColor(settings[field.key]) === hex) {
    applyColors(settings);
    syncPanel();
    return;
  }
  snapshotConfirmed();
  setSettings({ ...settings, [field.key]: hex });
  applySettings();
  syncPanel();
  queueSave();
}

function positionColorPopover(field) {
  const trigger = $(field.triggerId);
  const popover = $(field.popoverId);
  if (!trigger || !popover) return;
  if (typeof trigger.getBoundingClientRect !== 'function' || typeof popover.getBoundingClientRect !== 'function') return;
  const rect = trigger.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const vw = (typeof window !== 'undefined' && window.innerWidth) || 1024;
  const vh = (typeof window !== 'undefined' && window.innerHeight) || 768;
  const width = (popRect && popRect.width) || popover.offsetWidth || 268;
  const height = (popRect && popRect.height) || popover.offsetHeight || 214;
  const margin = 8;
  let left = Math.min(rect.left, vw - width - margin);
  left = Math.max(margin, left);
  let top = rect.bottom + 8;
  if (top + height > vh - margin) {
    const above = rect.top - height - 8;
    top = above >= margin ? above : Math.max(margin, vh - height - margin);
  }
  popover.style.left = Math.round(left) + 'px';
  popover.style.top = Math.round(top) + 'px';
}

function closeActiveColorPicker({ restoreFocus = true } = {}) {
  if (!activePicker) return false;
  const { field, picker, trigger } = activePicker;
  activePicker = null;
  picker.closePopover({ commit: true });
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  // 关闭后按当前 settings 重绘（若未产生改动，撤销预览态）
  applyColors(settings);
  syncPanel();
  if (restoreFocus && trigger && typeof trigger.focus === 'function') trigger.focus();
  return true;
}

function toggleColorPicker(field) {
  if (activePicker && activePicker.field.key === field.key) {
    closeActiveColorPicker();
    return;
  }
  if (activePicker) closeActiveColorPicker({ restoreFocus: false });
  const picker = pickers.get(field.key);
  const trigger = $(field.triggerId);
  if (!picker || !trigger) return;
  activePicker = { field, picker, trigger };
  picker.openPopover(colorShownValue(field));
  trigger.setAttribute('aria-expanded', 'true');
  positionColorPopover(field);
  const sv = $(field.svId);
  if (sv && typeof sv.focus === 'function') sv.focus();
}

function customFieldForRadio(radio) {
  if (!radio || !radio.id) return null;
  return COLOR_FIELDS.find((field) => field.triggerId === radio.id) || null;
}

function activateRadio(radio) {
  const group = radio && typeof radio.closest === 'function' ? radio.closest('[role="radiogroup"]') : null;
  if (!group) return;
  const key = group.dataset.setting;
  if (!key) return;
  // 颜色分组的「自定义」选项：不改 settings，打开（或切换）取色浮层
  const customField = customFieldForRadio(radio);
  if (customField) {
    toggleColorPicker(customField);
    return;
  }
  // 离开「自定义」切到其他选项时关闭浮层并应用对应值
  if (activePicker) closeActiveColorPicker({ restoreFocus: false });
  applySetting(key, radio.dataset.value);
  if (typeof radio.focus === 'function') radio.focus();
}

function handleRadioKeydown(event) {
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return false;
  const active = document.activeElement;
  if (!active || typeof active.getAttribute !== 'function' || active.getAttribute('role') !== 'radio') return false;
  const group = typeof active.closest === 'function' ? active.closest('[role="radiogroup"]') : null;
  if (!group) return false;
  const options = Array.from(group.querySelectorAll('[role="radio"]'));
  const idx = options.indexOf(active);
  if (idx === -1) return false;
  let next = idx;
  if (key === 'ArrowRight' || key === 'ArrowDown') next = (idx + 1) % options.length;
  else if (key === 'ArrowLeft' || key === 'ArrowUp') next = (idx - 1 + options.length) % options.length;
  else if (key === 'Home') next = 0;
  else next = options.length - 1;
  event.preventDefault();
  activateRadio(options[next]);
  return true;
}

function openSettingsModal() {
  closeActiveColorPicker({ restoreFocus: false });
  const active = document.activeElement;
  lastFocused = active && active !== document.body && typeof active.focus === 'function' ? active : $('settingsBtn');
  syncPanel();
  $('settingsModal').classList.add('show');
  const closeBtn = $('settingsClose');
  if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
}

function closeSettingsModal() {
  closeActiveColorPicker({ restoreFocus: false });
  $('settingsModal').classList.remove('show');
  const target = lastFocused && typeof lastFocused.focus === 'function' ? lastFocused : $('settingsBtn');
  lastFocused = null;
  if (target && typeof target.focus === 'function') target.focus();
}

function isOutsideActivePicker(target) {
  if (!activePicker || !target) return false;
  const { trigger, picker } = activePicker;
  if (trigger === target || (typeof trigger.contains === 'function' && trigger.contains(target))) return false;
  if (picker.contains(target)) return false;
  return true;
}

export function initSettingsModal() {
  const modal = $('settingsModal');
  $('settingsBtn').onclick = openSettingsModal;
  $('settingsClose').onclick = closeSettingsModal;
  modal.addEventListener('click', (event) => {
    if (event.target === modal) {
      closeSettingsModal();
      return;
    }
    const radio = event.target && typeof event.target.closest === 'function' ? event.target.closest('[role="radio"]') : null;
    if (radio) activateRadio(radio);
  });
  for (const field of COLOR_FIELDS) {
    pickers.set(field.key, createColorPicker({
      field,
      popoverId: field.popoverId,
      svId: field.svId,
      svThumbId: field.svThumbId,
      hueId: field.hueId,
      hueThumbId: field.hueThumbId,
      hexInputId: field.hexInputId,
      hexErrorId: field.hexErrorId,
      onPreview: (hex) => previewFieldColor(field, hex),
      onCommit: (hex) => commitFieldColor(field, hex),
    }));
  }
  const handleOutside = (event) => {
    if (!activePicker) return;
    const target = event ? event.target : null;
    if (isOutsideActivePicker(target)) closeActiveColorPicker();
  };
  document.addEventListener('pointerdown', handleOutside, true);
  document.addEventListener('click', handleOutside);
  document.addEventListener('keydown', (event) => {
    if (!modal.classList.contains('show')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (activePicker) {
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        closeActiveColorPicker();
        return;
      }
      closeSettingsModal();
      return;
    }
    handleRadioKeydown(event);
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (activePicker) positionColorPopover(activePicker.field);
    });
  }
  document.addEventListener('scroll', () => {
    if (activePicker) positionColorPopover(activePicker.field);
  }, true);
}
