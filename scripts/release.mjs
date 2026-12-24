#!/usr/bin/env node
// 发布产物版本管理（每个插件一个 GitHub Release 资产）：
//   node scripts/release.mjs pack <plugin>      构建确定性 ZIP 到 dist/，输出 sha256 / size / URL
//   node scripts/release.mjs index <plugin>     用 dist/ 中已有产物更新 minimax-plugin-bazaar.json
//   node scripts/release.mjs publish <plugin>   打包 + 本地/远端 tag + gh release create + 更新索引
// 选项：--notes <text> 发布说明（changelog）；--repo <owner/name> 覆盖 origin 解析的仓库
//
// 约定：
//   - 版本号来自 plugins/<plugin>/.minimax-plugin/plugin.json 的 version（SemVer）
//   - tag 形如 <plugin>-v<version>，资产名 <plugin>-<version>.zip
//   - ZIP 内是插件目录相对路径的扁平根目录（.minimax-plugin/plugin.json 在根）
//   - 发布 ZIP 不含测试：tests/、test/、__tests__/ 目录与 *.test.* / *.spec.* 文件不打进 ZIP（测试仍保留在仓库中）
//   - 已发布的版本条目不可变：修改代码后必须提升版本号并新增 release 条目

import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS_DIR = join(ROOT, 'plugins');
const DIST_DIR = join(ROOT, 'dist');
const INDEX_FILE = join(ROOT, 'minimax-plugin-bazaar.json');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function fail(message) {
  const error = new Error(message);
  error.userFacing = true;
  throw error;
}

function git(args) {
  try {
    return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });
  } catch (error) {
    const stderr = error.stderr ? String(error.stderr).trim() : '';
    fail('git ' + args.join(' ') + ' 失败' + (stderr ? ': ' + stderr : ''));
  }
}

function parseArgs(argv) {
  const opts = { notes: null, repo: null, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--notes') {
      opts.notes = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--notes=')) {
      opts.notes = arg.slice('--notes='.length);
    } else if (arg === '--repo') {
      opts.repo = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--repo=')) {
      opts.repo = arg.slice('--repo='.length);
    } else if (arg.startsWith('--')) {
      fail('未知选项: ' + arg);
    } else {
      opts.positional.push(arg);
    }
  }
  return opts;
}

function repoSlug(override) {
  if (override) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(override)) fail('--repo 格式应为 owner/name');
    return override;
  }
  const remote = git(['remote', 'get-url', 'origin']).trim();
  const match = remote.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) fail('无法从 origin 解析 GitHub 仓库，请使用 --repo owner/name: ' + remote);
  return match[1] + '/' + match[2];
}

async function readManifest(name) {
  const manifestPath = join(PLUGINS_DIR, name, '.minimax-plugin', 'plugin.json');
  if (!existsSync(manifestPath)) fail('找不到插件清单: ' + manifestPath);
  const manifest = JSON.parse((await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, ''));
  if (manifest.name !== name) fail('清单 name (' + manifest.name + ') 与目录名 (' + name + ') 不一致');
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    fail('清单 version 必须为 x.y.z 语义化版本，实际: ' + JSON.stringify(manifest.version));
  }
  return { manifest, manifestPath };
}

function pluginDir(name) {
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(name)) fail('非法插件名: ' + name);
  return join(PLUGINS_DIR, name);
}

function ensurePluginClean(name) {
  const dirty = git(['status', '--porcelain', '--', 'plugins/' + name]).trim();
  if (dirty) {
    fail('plugins/' + name + ' 有未提交改动，请先提交后再打包:\n' + dirty);
  }
}

function listTrackedFiles(name) {
  const prefix = 'plugins/' + name + '/';
  const raw = git(['ls-files', '-z', '--', 'plugins/' + name]);
  const rels = raw
    .split('\0')
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, '/'))
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .filter((p) => p.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!rels.includes('.minimax-plugin/plugin.json')) fail('插件目录缺少 .minimax-plugin/plugin.json');
  return rels;
}

// 测试路径不打进发布 ZIP（测试仍保留在仓库中）：tests/、test/、__tests__/ 目录与 *.test.* / *.spec.* 文件
const TEST_DIR_NAMES = new Set(['tests', 'test', '__tests__']);
const TEST_FILE_RE = /\.(test|spec)\.[^.]+$/i;

function isTestPath(rel) {
  const segments = rel.split('/');
  if (TEST_DIR_NAMES.has(segments[0])) return true;
  if (segments.slice(0, -1).includes('__tests__')) return true;
  return TEST_FILE_RE.test(segments[segments.length - 1]);
}

// ---------- 确定性 ZIP（store/deflate、固定时间戳、排序、扁平根目录） ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = 0x0021; // 1980-01-01
  const FLAGS = 0x0800; // UTF-8

  for (const { rel, data } of entries) {
    const name = Buffer.from(rel, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAGS, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0x81a40000, 38); // -rw-r--r--
    central.writeUInt32LE(offset, 42);

    localParts.push(local, name, compressed);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function releaseUrl(slug, tag, asset) {
  return 'https://github.com/' + slug + '/releases/download/' + tag + '/' + asset;
}

function artifactNames(manifest) {
  const version = manifest.version;
  const tag = manifest.name + '-v' + version;
  const asset = manifest.name + '-' + version + '.zip';
  return { version, tag, asset, zipPath: join(DIST_DIR, asset) };
}

async function buildArtifact(name) {
  ensurePluginClean(name);
  const { manifest } = await readManifest(name);
  const tracked = listTrackedFiles(name);
  const rels = tracked.filter((rel) => !isTestPath(rel));
  const excludedTests = tracked.length - rels.length;
  const entries = [];
  for (const rel of rels) {
    const full = join(pluginDir(name), ...rel.split('/'));
    entries.push({ rel, data: await readFile(full) });
  }
  const zip = buildZip(entries);
  const names = artifactNames(manifest);
  await mkdir(DIST_DIR, { recursive: true });
  await writeFile(names.zipPath, zip);
  const sha256 = sha256Hex(zip);
  const size = zip.length;
  return { name, manifest, ...names, sha256, size, fileCount: entries.length, files: rels, excludedTests };
}

async function packCommand(name, opts) {
  const info = await buildArtifact(name);
  const slug = repoSlug(opts.repo);
  const download_url = releaseUrl(slug, info.tag, info.asset);
  console.log('built dist/' + info.asset + ' (files=' + info.fileCount + ', excludedTests=' + info.excludedTests + ', size=' + info.size + ', sha256=' + info.sha256 + ')');
  console.log('tag: ' + info.tag);
  console.log('download_url: ' + download_url);
  return { ...info, slug, download_url };
}

// ---------- 索引 JSON 格式化（保持既有风格：2 空格缩进、原始类型数组单行、CRLF） ----------
function formatValue(value, indent) {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((item) => item === null || typeof item !== 'object')) {
      return '[' + value.map((item) => JSON.stringify(item)).join(', ') + ']';
    }
    const inner = value.map((item) => '  '.repeat(indent + 1) + formatValue(item, indent + 1)).join(',\n');
    return '[\n' + inner + '\n' + pad + ']';
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    const inner = keys
      .map((key) => '  '.repeat(indent + 1) + JSON.stringify(key) + ': ' + formatValue(value[key], indent + 1))
      .join(',\n');
    return '{\n' + inner + '\n' + pad + '}';
  }
  return JSON.stringify(value);
}

async function readIndex() {
  const raw = await readFile(INDEX_FILE, 'utf8');
  return { raw, index: JSON.parse(raw.replace(/^\uFEFF/, '')) };
}

function existingChangelog(index, name, version) {
  return index.plugins?.[name]?.releases?.[version]?.changelog ?? null;
}

async function updateIndex({ name, version, slug, tag, asset, sha256, size, notes }) {
  const { index } = await readIndex();
  const plugin = index.plugins?.[name];
  if (!plugin) fail('minimax-plugin-bazaar.json 中没有插件条目: ' + name);
  if (!plugin.releases || typeof plugin.releases !== 'object') plugin.releases = {};
  const prev = plugin.releases[version] ?? {};
  const changelog = notes ?? prev.changelog ?? version;
  plugin.releases[version] = {
    ...prev,
    changelog,
    updated_at: new Date().toISOString(),
    download_url: releaseUrl(slug, tag, asset),
    sha256,
    size,
  };
  const text = formatValue(index, 0) + '\n';
  await writeFile(INDEX_FILE, text, 'utf8');
  return plugin.releases[version];
}

async function indexCommand(name, opts) {
  const { manifest } = await readManifest(name);
  const names = artifactNames(manifest);
  if (!existsSync(names.zipPath)) fail('找不到产物 ' + names.zipPath + '，请先运行: node scripts/release.mjs pack ' + name);
  const data = await readFile(names.zipPath);
  const slug = repoSlug(opts.repo);
  const sha256 = sha256Hex(data);
  const size = data.length;
  const entry = await updateIndex({ name, version: names.version, slug, tag: names.tag, asset: names.asset, sha256, size, notes: opts.notes });
  console.log('index updated: plugins.' + name + '.releases["' + names.version + '"]');
  console.log(JSON.stringify(entry, null, 2));
  return { manifest, ...names, sha256, size, slug, entry };
}

function gh(args) {
  return spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8' });
}

function ghReleaseExists(slug, tag) {
  const res = gh(['release', 'view', tag, '--repo', slug, '--json', 'name']);
  if (res.status === 0) return true;
  const output = (res.stderr || '') + (res.stdout || '');
  if (/not found|could not resolve|Could not find/i.test(output)) return false;
  fail('gh release view ' + tag + ' 失败: ' + output.trim());
}

async function publishCommand(name, opts) {
  const packed = await packCommand(name, opts);
  const { tag, zipPath, manifest, version, slug, asset, sha256, size } = packed;
  const head = git(['rev-parse', 'HEAD']).trim();
  const tagExists = (() => {
    try {
      return execFileSync('git', ['-C', ROOT, 'rev-parse', '-q', '--verify', 'refs/tags/' + tag], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  })();
  if (!tagExists) {
    git(['tag', '-a', tag, '-m', (manifest.displayName ?? name) + ' v' + version]);
    console.log('tag created: ' + tag);
  } else if (git(['rev-list', '-n', '1', tag]).trim() !== head) {
    fail('tag ' + tag + ' 已存在且不指向 HEAD，已发布 tag 不可移动');
  }
  git(['push', 'origin', 'refs/tags/' + tag]);
  console.log('tag pushed: ' + tag);
  if (ghReleaseExists(slug, tag)) fail('GitHub Release ' + tag + ' 已存在；已发布产物不可覆盖，请提升版本号');
  const { index } = await readIndex();
  const notes = opts.notes ?? existingChangelog(index, name, version) ?? ((manifest.displayName ?? name) + ' v' + version);
  const title = (manifest.displayName ?? name) + ' v' + version;
  const created = gh(['release', 'create', tag, zipPath, '--repo', slug, '--title', title, '--notes', notes]);
  if (created.status !== 0) fail('gh release create 失败: ' + ((created.stderr || '') + (created.stdout || '')).trim());
  console.log('release created: ' + releaseUrl(slug, tag, asset));
  const entry = await updateIndex({ name, version, slug, tag, asset, sha256, size, notes: opts.notes });
  console.log('index updated: plugins.' + name + '.releases["' + version + '"]');
  console.log(JSON.stringify(entry, null, 2));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [command, name] = opts.positional;
  if (!command || !name || !['pack', 'index', 'publish'].includes(command)) {
    console.log('用法: node scripts/release.mjs <pack|index|publish> <plugin> [--notes <text>] [--repo <owner/name>]');
    process.exitCode = command ? 1 : 0;
    return;
  }
  if (command === 'pack') await packCommand(name, opts);
  else if (command === 'index') await indexCommand(name, opts);
  else await publishCommand(name, opts);
}

main().catch((error) => {
  console.error('error: ' + (error?.message ?? error));
  process.exit(1);
});
