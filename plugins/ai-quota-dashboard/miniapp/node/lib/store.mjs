import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { isColor, LANGUAGES } from './validate.mjs';

export const CONFIG_FILENAME = 'config.json';
export const SETTINGS_FILENAME = 'settings.json';
export const DEFAULT_SETTINGS = { themeColor: 'auto', backgroundColor: 'auto', language: 'auto' };

// 读取密钥配置（文件不存在或损坏时返回空对象）
export async function readConfig(dataDir) {
  try {
    const raw = await readFile(join(dataDir, CONFIG_FILENAME), 'utf8');
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

// 原子写入：先写临时文件再 rename，避免写一半导致配置损坏
export async function writeJsonAtomic(dataDir, filename, value) {
  await mkdir(dataDir, { recursive: true });
  const target = join(dataDir, filename);
  const tmp = join(dataDir, `${filename}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, target);
}

// 归一化设置：未知或非法字段回退默认值
export function normalizeSettings(raw) {
  const settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return settings;
  if (isColor(raw.themeColor)) settings.themeColor = raw.themeColor;
  if (isColor(raw.backgroundColor)) settings.backgroundColor = raw.backgroundColor;
  if (LANGUAGES.includes(raw.language)) settings.language = raw.language;
  return settings;
}

// 读取外观/语言设置（文件不存在或损坏时返回默认值）
export async function readSettings(dataDir) {
  try {
    const raw = await readFile(join(dataDir, SETTINGS_FILENAME), 'utf8');
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
