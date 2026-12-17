export const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
export const LANGUAGES = ['auto', 'zh', 'en'];

export function isColor(value) {
  return typeof value === 'string' && (value === 'auto' || COLOR_PATTERN.test(value));
}

// 校验 PUT /api/settings 的补丁：返回错误码，合法时为 null
export function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'invalid_json';
  if ('themeColor' in patch && !isColor(patch.themeColor)) return 'invalid_themeColor';
  if ('backgroundColor' in patch && !isColor(patch.backgroundColor)) return 'invalid_backgroundColor';
  if ('language' in patch && !LANGUAGES.includes(patch.language)) return 'invalid_language';
  return null;
}
