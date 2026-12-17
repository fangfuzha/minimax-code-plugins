import { quotaCache, settings } from './state.js';
import { resolveLanguage, setCurrentLang, t } from './i18n.js';
import { renderCards, renderSummary } from './render.js';
import { updateKeyModalTexts } from './key-modal.js';

export function applyLanguage(lang) {
  setCurrentLang(lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('title');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll('[data-i18n-aria-label]')) el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  updateKeyModalTexts();
  if (quotaCache.length) {
    renderCards();
    renderSummary();
  }
}

// 颜色：本函数管理的内联 CSS 变量清单（每次 applyColors 先统一清理，auto 时回落到 tokens.css 的宿主主题默认）
const MANAGED_COLOR_VARS = [
  '--bg', '--surface', '--surface-2', '--card-sheen', '--modal-bg', '--toast-bg',
  '--hairline', '--separator', '--fill', '--fill-2',
  '--label', '--label-2', '--label-3', '--accent',
  '--icon-brand', '--icon-minimax', '--icon-deepseek',
];
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DARK_SURFACE_MIX = 0.08;
const DARK_SURFACE_2_MIX = 0.13;
const LIGHT_SURFACE_MIX = 0.9;

function parseHexColor(hex) {
  if (!HEX_COLOR_RE.test(hex)) return null;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

// 将 RGB 与白色按 amount 混合（0 = 原色，1 = 纯白），返回 #rrggbb
function mixHexWithWhite(rgb, amount) {
  const channel = (c) => Math.round(c + (255 - c) * amount).toString(16).padStart(2, '0');
  return '#' + channel(rgb.r) + channel(rgb.g) + channel(rgb.b);
}

// 颜色：前景色非 auto 时覆盖 --label / --label-2 / --label-3 / --accent（优先于背景色派生的默认文字色）；
// 背景色非 auto 时以该 hex 为 --bg，并按亮度（深 / 浅）派生 --surface / --surface-2 / --card-sheen /
// --modal-bg / --toast-bg / --hairline / --separator / --fill / --fill-2 及默认文字色与图标色；auto 时全部移除回到宿主配色
export function applyColors(next) {
  const style = document.documentElement.style;
  const themeColor = next.themeColor && next.themeColor !== 'auto' ? String(next.themeColor) : 'auto';
  const bgCandidate = next.backgroundColor && next.backgroundColor !== 'auto' ? String(next.backgroundColor).trim() : 'auto';
  const bgRgb = bgCandidate !== 'auto' ? parseHexColor(bgCandidate) : null;
  const hasCustomBg = bgRgb !== null;

  for (const name of MANAGED_COLOR_VARS) style.removeProperty(name);

  if (hasCustomBg) {
    const lum = (0.2126 * bgRgb.r + 0.7152 * bgRgb.g + 0.0722 * bgRgb.b) / 255;
    const dark = lum < 0.5;
    style.setProperty('--bg', bgCandidate);
    if (dark) {
      const surface2 = mixHexWithWhite(bgRgb, DARK_SURFACE_2_MIX);
      const surface2Rgb = parseHexColor(surface2);
      style.setProperty('--surface', mixHexWithWhite(bgRgb, DARK_SURFACE_MIX));
      style.setProperty('--surface-2', surface2);
      style.setProperty('--card-sheen', 'linear-gradient(180deg, rgba(255, 255, 255, 0.045), rgba(255, 255, 255, 0.012))');
      style.setProperty('--modal-bg', `rgba(${surface2Rgb.r}, ${surface2Rgb.g}, ${surface2Rgb.b}, 0.92)`);
      style.setProperty('--toast-bg', `rgba(${surface2Rgb.r}, ${surface2Rgb.g}, ${surface2Rgb.b}, 0.94)`);
      style.setProperty('--hairline', 'rgba(255, 255, 255, 0.08)');
      style.setProperty('--separator', 'rgba(84, 84, 88, 0.6)');
      style.setProperty('--fill', 'rgba(120, 120, 128, 0.24)');
      style.setProperty('--fill-2', 'rgba(120, 120, 128, 0.16)');
      style.setProperty('--icon-brand', '#f5f5f7');
      style.setProperty('--icon-minimax', '#e73562');
      style.setProperty('--icon-deepseek', '#5786fe');
      if (themeColor === 'auto') {
        style.setProperty('--label', '#ffffff');
        style.setProperty('--label-2', 'rgba(235, 235, 245, 0.62)');
        style.setProperty('--label-3', 'rgba(235, 235, 245, 0.32)');
      }
    } else {
      style.setProperty('--surface', mixHexWithWhite(bgRgb, LIGHT_SURFACE_MIX));
      style.setProperty('--surface-2', bgCandidate);
      style.setProperty('--card-sheen', 'linear-gradient(180deg, rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0.65))');
      style.setProperty('--modal-bg', 'rgba(255, 255, 255, 0.92)');
      style.setProperty('--toast-bg', 'rgba(255, 255, 255, 0.94)');
      style.setProperty('--hairline', 'rgba(0, 0, 0, 0.08)');
      style.setProperty('--separator', 'rgba(60, 60, 67, 0.18)');
      style.setProperty('--fill', 'rgba(120, 120, 128, 0.16)');
      style.setProperty('--fill-2', 'rgba(120, 120, 128, 0.10)');
      style.setProperty('--icon-brand', '#1d1d1f');
      style.setProperty('--icon-minimax', '#d62550');
      style.setProperty('--icon-deepseek', '#3457d5');
      if (themeColor === 'auto') {
        style.setProperty('--label', '#1d1d1f');
        style.setProperty('--label-2', 'rgba(60, 60, 67, 0.62)');
        style.setProperty('--label-3', 'rgba(60, 60, 67, 0.34)');
      }
    }
  }

  if (themeColor !== 'auto') {
    style.setProperty('--label', themeColor);
    style.setProperty('--label-2', themeColor);
    style.setProperty('--label-3', themeColor);
    style.setProperty('--accent', themeColor);
  }
}

export function applySettings() {
  applyColors(settings);
  applyLanguage(resolveLanguage(settings.language));
}
