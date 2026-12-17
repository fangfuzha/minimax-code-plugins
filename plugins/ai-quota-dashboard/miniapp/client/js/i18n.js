import { PROVIDER_META } from './icons.js';

// --- 国际化字典：覆盖所有用户可见文案 ---
export const I18N = {
  zh: {
    title: 'AI 额度看板',
    refresh: '刷新',
    refreshing: '刷新中…',
    settings: '设置',
    summaryConfigured: '已配置',
    summaryTotal: '总额度',
    summaryUsed: '已用',
    summaryRemaining: '剩余',
    statusOk: '正常',
    statusUnconfigured: '未配置',
    statusError: '错误',
    metricTotal: '总额度',
    metricUsed: '已用',
    metricRemaining: '剩余',
    resetAt: '重置：{time}',
    windowRange: '窗口：{start} ~ {end}',
    level: '等级：{level}',
    accountAvailable: '账户可用',
    accountUnavailable: '账户不可用',
    outputTokens: '输出 tokens：{value}',
    requests: '请求数：{value}',
    nextWindowReset: '下一窗口重置：{time}',
    requestFailed: '请求失败',
    gearTitle: '设置 {name} 密钥',
    provider_minimax: 'MiniMax',
    provider_openai: 'OpenAI',
    provider_anthropic: 'Anthropic',
    provider_deepseek: 'DeepSeek',
    provider_zhipu: '智谱',
    provider_kimi: 'Kimi',
    provider_volcengine: '豆包',
    provider_opencode: 'OpenCode',
    keyModalTitle: '{name} 密钥设置',
    apiKeyFor: '{name} API Key',
    keyPlaceholder: '粘贴 API Key',
    keyPlaceholderFor: '粘贴 {name} 的 API Key',
    configured: '已配置',
    notConfigured: '未配置',
    save: '保存',
    clear: '清除',
    settingsClose: '关闭设置',
    themeColor: '前景色',
    backgroundColor: '背景色',
    language: '语言',
    followHost: '跟随宿主',
    accentBlue: '系统蓝',
    accentPurple: '紫色',
    accentPink: '粉色',
    accentOrange: '橙色',
    accentGreen: '绿色',
    accentGraphite: '石墨灰',
    bgDark: '深色',
    bgLight: '浅色',
    langZh: '简体中文',
    langEn: 'English',
    custom: '自定义',
    themePickerLabel: '自定义前景色',
    bgPickerLabel: '自定义背景色',
    colorSvLabel: '饱和度与明度',
    colorHueLabel: '色相',
    colorHexLabel: '十六进制颜色值',
    colorHexInvalid: '格式应为 #rrggbb',
    settingsSaveFailed: '保存设置失败：{message}',
    refreshed: '已刷新 {time}',
    loadFailed: '加载额度失败：{message}',
    initFailed: '初始化失败：{message}',
    needKey: '请输入 API Key',
    keySaved: '{name} 密钥已保存',
    keyCleared: '{name} 密钥已清除',
    saveFailed: '保存失败：{message}',
    clearFailed: '清除失败：{message}',
  },
  en: {
    title: 'AI Quota Dashboard',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    settings: 'Settings',
    summaryConfigured: 'Configured',
    summaryTotal: 'Total',
    summaryUsed: 'Used',
    summaryRemaining: 'Remaining',
    statusOk: 'OK',
    statusUnconfigured: 'Not configured',
    statusError: 'Error',
    metricTotal: 'Total',
    metricUsed: 'Used',
    metricRemaining: 'Remaining',
    resetAt: 'Resets: {time}',
    windowRange: 'Window: {start} ~ {end}',
    level: 'Level: {level}',
    accountAvailable: 'Account available',
    accountUnavailable: 'Account unavailable',
    outputTokens: 'Output tokens: {value}',
    requests: 'Requests: {value}',
    nextWindowReset: 'Next window resets: {time}',
    requestFailed: 'Request failed',
    gearTitle: 'Set {name} API key',
    provider_minimax: 'MiniMax',
    provider_openai: 'OpenAI',
    provider_anthropic: 'Anthropic',
    provider_deepseek: 'DeepSeek',
    provider_zhipu: 'Zhipu',
    provider_kimi: 'Kimi',
    provider_volcengine: 'Doubao',
    provider_opencode: 'OpenCode',
    keyModalTitle: '{name} API Key',
    apiKeyFor: '{name} API Key',
    keyPlaceholder: 'Paste API Key',
    keyPlaceholderFor: 'Paste your {name} API Key',
    configured: 'Configured',
    notConfigured: 'Not configured',
    save: 'Save',
    clear: 'Clear',
    settingsClose: 'Close settings',
    themeColor: 'Foreground',
    backgroundColor: 'Background',
    language: 'Language',
    followHost: 'Follow host',
    accentBlue: 'System Blue',
    accentPurple: 'Purple',
    accentPink: 'Pink',
    accentOrange: 'Orange',
    accentGreen: 'Green',
    accentGraphite: 'Graphite',
    bgDark: 'Dark',
    bgLight: 'Light',
    langZh: '简体中文',
    langEn: 'English',
    custom: 'Custom',
    themePickerLabel: 'Custom foreground color',
    bgPickerLabel: 'Custom background color',
    colorSvLabel: 'Saturation and brightness',
    colorHueLabel: 'Hue',
    colorHexLabel: 'Hex color value',
    colorHexInvalid: 'Use #rrggbb format',
    settingsSaveFailed: 'Failed to save settings: {message}',
    refreshed: 'Refreshed {time}',
    loadFailed: 'Failed to load quota: {message}',
    initFailed: 'Initialization failed: {message}',
    needKey: 'Enter an API Key',
    keySaved: '{name} key saved',
    keyCleared: '{name} key cleared',
    saveFailed: 'Save failed: {message}',
    clearFailed: 'Clear failed: {message}',
  },
};

let currentLang = 'zh';

export function setCurrentLang(lang) {
  currentLang = lang;
}

export function t(key, params) {
  const dict = I18N[currentLang] ?? I18N.zh;
  let text = dict[key] ?? I18N.zh[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split('{' + name + '}').join(String(value));
    }
  }
  return text;
}

export function providerName(provider) {
  const key = 'provider_' + provider;
  const translated = t(key);
  return translated === key ? (PROVIDER_META[provider]?.name ?? provider) : translated;
}

// 语言：auto 时按宿主 navigator.language 解析（zh 开头 → 简体中文，否则英文）
export function resolveLanguage(setting) {
  if (setting === 'zh' || setting === 'en') return setting;
  return String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
