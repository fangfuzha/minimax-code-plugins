import { readJsonBody, sendJson } from '../lib/http.mjs';
import { SETTINGS_FILENAME, normalizeSettings, readSettings, writeJsonAtomic } from '../lib/store.mjs';
import { validateSettingsPatch } from '../lib/validate.mjs';

export function createSettingsRoute({ dataDir }) {
  return async function handleSettings(request, response, url) {
    if (url.pathname !== '/api/settings') return false;

    // 读取外观与语言设置
    if (request.method === 'GET') {
      sendJson(response, 200, { settings: await readSettings(dataDir) });
      return true;
    }

    // 部分更新设置：只接受 themeColor / backgroundColor / language
    if (request.method === 'PUT') {
      let patch;
      try {
        patch = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: 'invalid_json' });
        return true;
      }
      const error = validateSettingsPatch(patch);
      if (error) {
        sendJson(response, 400, { error });
        return true;
      }
      const current = await readSettings(dataDir);
      const next = normalizeSettings({ ...current, ...patch });
      await writeJsonAtomic(dataDir, SETTINGS_FILENAME, next);
      sendJson(response, 200, { settings: next });
      return true;
    }

    return false;
  };
}
