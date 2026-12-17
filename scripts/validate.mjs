#!/usr/bin/env node
// Validate the Plugin packages in this repository.
//
// Checks the MiniMax Plugin contract we target:
//   - .minimax-plugin/plugin.json exists, is an object, and has the required fields
//   - every referenced icon / MCP file / Skill file exists
//   - MCP files declare a supported transport and no credential fields
//   - Skill frontmatter has a name matching its directory and a non-empty description
//   - package.json mcode.miniApp points to an existing, structurally valid Mini App config
//   - package paths stay portable (ASCII, no symlinks, no path escape)
//
// Usage: node scripts/validate.mjs

import { readFileSync, readdirSync, statSync, existsSync, lstatSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginsDir = join(root, 'plugins');
const errors = [];
const notes = [];

const fail = (msg) => errors.push(msg);
const CATEGORIES = new Set([
  'Office', 'Studio', 'Design & Sites', 'Code', 'Business',
  'Sales', 'Productivity', 'Science & Healthcare', 'Education', 'Other'
]);
const NAME_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const TRANSPORTS = new Set(['stdio', 'streamable-http', 'sse']);
const FORBIDDEN_MCP_KEYS = ['auth', 'oauth', 'headers', 'env', 'token', 'apiKey'];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) fail(`symlink not allowed: ${relative(root, full)}`);
    if (st.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function readJson(path) {
  const raw = readFileSync(path, 'utf8');
  if (raw.charCodeAt(0) === 0xfeff) fail(`BOM found: ${relative(root, path)}`);
  return JSON.parse(raw);
}

function checkPortablePath(p, where) {
  if (/[^\x20-\x7e]/.test(p)) fail(`non-ASCII path in ${where}: ${p}`);
  if (p.includes('\\')) fail(`backslash in ${where}: ${p}`);
  if (p.startsWith('/') || p.split('/').includes('..')) fail(`absolute or escaping path in ${where}: ${p}`);
}

for (const pluginName of readdirSync(pluginsDir)) {
  const dir = join(pluginsDir, pluginName);
  if (!statSync(dir).isDirectory()) continue;

  const manifestPath = join(dir, '.minimax-plugin', 'plugin.json');
  if (!existsSync(manifestPath)) {
    fail(`${pluginName}: missing .minimax-plugin/plugin.json`);
    continue;
  }

  const manifest = readJson(manifestPath);
  for (const field of ['schemaVersion', 'name', 'version', 'description', 'author', 'icon', 'category', 'exampleQueries', 'apps', 'mcpServers', 'skills']) {
    if (!(field in manifest)) fail(`${pluginName}: manifest missing required field "${field}"`);
  }
  if (manifest.schemaVersion !== 1) fail(`${pluginName}: schemaVersion must be 1`);
  if (!NAME_RE.test(manifest.name ?? '')) fail(`${pluginName}: invalid name "${manifest.name}"`);
  if (manifest.name !== pluginName) fail(`${pluginName}: manifest name "${manifest.name}" must equal the directory name`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? '')) fail(`${pluginName}: version must be SemVer, got "${manifest.version}"`);
  if (!CATEGORIES.has(manifest.category)) fail(`${pluginName}: unknown category "${manifest.category}"`);
  if (!Array.isArray(manifest.exampleQueries) || manifest.exampleQueries.length === 0) fail(`${pluginName}: exampleQueries must be a non-empty array`);
  for (const q of manifest.exampleQueries ?? []) {
    if (typeof q !== 'string' || !q.trim()) fail(`${pluginName}: exampleQueries entries must be non-empty strings`);
  }
  if (!Array.isArray(manifest.apps)) fail(`${pluginName}: apps must be an array`);

  const iconPath = join(dir, manifest.icon ?? '');
  if (!existsSync(iconPath)) fail(`${pluginName}: icon "${manifest.icon}" not found`);
  else {
    const head = readFileSync(iconPath).subarray(0, 8);
    if (!head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) fail(`${pluginName}: icon is not a PNG`);
  }

  const capabilities = [];
  for (const rel of manifest.mcpServers ?? []) {
    checkPortablePath(rel, `${pluginName} mcpServers`);
    const full = join(dir, rel);
    if (!existsSync(full)) { fail(`${pluginName}: MCP file "${rel}" not found`); continue; }
    const cfg = readJson(full);
    if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object' || Object.keys(cfg.mcpServers).length === 0) {
      fail(`${pluginName}: "${rel}" has no mcpServers`);
      continue;
    }
    for (const [serverName, server] of Object.entries(cfg.mcpServers)) {
      if (!NAME_RE.test(serverName)) fail(`${pluginName}: invalid MCP server name "${serverName}"`);
      if (!TRANSPORTS.has(server.type)) fail(`${pluginName}: MCP "${serverName}" uses unsupported transport "${server.type}"`);
      for (const key of Object.keys(server)) {
        if (FORBIDDEN_MCP_KEYS.includes(key) && key !== 'headers') fail(`${pluginName}: MCP "${serverName}" must not declare "${key}"`);
      }
      if (server.headers && Object.keys(server.headers).length > 0) fail(`${pluginName}: MCP "${serverName}" must not ship headers`);
      if (server.type !== 'stdio' && !/^https:\/\//.test(server.url ?? '')) fail(`${pluginName}: MCP "${serverName}" needs an https URL`);
      capabilities.push(`mcp:${serverName}`);
    }
  }

  for (const rel of manifest.skills ?? []) {
    checkPortablePath(rel, `${pluginName} skills`);
    if (!/^skills\/[^/]+\/SKILL\.md$/.test(rel)) fail(`${pluginName}: skill path must be skills/<name>/SKILL.md, got "${rel}"`);
    const full = join(dir, rel);
    if (!existsSync(full)) { fail(`${pluginName}: Skill file "${rel}" not found`); continue; }
    const text = readFileSync(full, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) fail(`${pluginName}: BOM in ${rel}`);
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) { fail(`${pluginName}: ${rel} has no YAML frontmatter`); continue; }
    const name = fm[1].match(/^name:\s*(.+)$/m);
    const desc = fm[1].match(/^description:\s*(.+)$/m);
    if (!name) fail(`${pluginName}: ${rel} frontmatter has no name`);
    else if (name[1].trim() !== rel.split('/')[1]) fail(`${pluginName}: ${rel} name "${name[1].trim()}" must equal the skill directory name`);
    if (!desc || !desc[1].trim()) fail(`${pluginName}: ${rel} frontmatter description is empty`);
    capabilities.push(`skill:${rel.split('/')[1]}`);
  }

  for (const app of manifest.apps ?? []) {
    const full = join(dir, app);
    if (!existsSync(full)) { fail(`${pluginName}: App file "${app}" not found`); continue; }
    const cfg = readJson(full);
    if (cfg.schemaVersion !== 1 || typeof cfg.provider !== 'string' || !cfg.provider) {
      fail(`${pluginName}: App file "${app}" must declare schemaVersion 1 and a provider`);
    }
  }

  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = readJson(pkgPath);
    const miniApp = pkg.mcode?.miniApp;
    if (miniApp) {
      checkPortablePath(miniApp, `${pluginName} mcode.miniApp`);
      const miniAppPath = join(dir, miniApp);
      if (!existsSync(miniAppPath)) {
        fail(`${pluginName}: Mini App config "${miniApp}" not found`);
      } else {
        const cfg = readJson(miniAppPath);
        if (cfg.schemaVersion !== 1) fail(`${pluginName}: Mini App "${miniApp}" must declare schemaVersion 1`);
        if (!cfg.runtime || typeof cfg.runtime !== 'object' || typeof cfg.runtime.entry !== 'string' || !cfg.runtime.entry) {
          fail(`${pluginName}: Mini App "${miniApp}" must declare runtime.entry`);
        } else {
          checkPortablePath(cfg.runtime.entry, `${pluginName} Mini App runtime.entry`);
          if (!existsSync(join(dir, cfg.runtime.entry))) fail(`${pluginName}: Mini App runtime.entry "${cfg.runtime.entry}" not found`);
        }
        if (cfg.artifacts !== undefined) {
          if (!cfg.artifacts || typeof cfg.artifacts !== 'object') {
            fail(`${pluginName}: Mini App artifacts must be an object`);
          } else {
            for (const kind of ['client', 'node']) {
              const list = cfg.artifacts[kind];
              if (!Array.isArray(list)) { fail(`${pluginName}: Mini App artifacts.${kind} must be an array`); continue; }
              for (const rel of list) {
                checkPortablePath(rel, `${pluginName} Mini App artifacts.${kind}`);
                if (!existsSync(join(dir, rel))) fail(`${pluginName}: Mini App artifact "${rel}" not found`);
              }
            }
          }
        }
        capabilities.push('miniapp:' + pluginName);
      }
    }
  }

  if (capabilities.length === 0) fail(`${pluginName}: package declares no capability`);
  notes.push(`${pluginName} ${manifest.version}: ${capabilities.join(', ')}`);
  for (const file of walk(dir)) {
    const rel = relative(root, file);
    if (/\.(env|pem|key|p12|pfx)$/i.test(file) || /(^|[\\/])\.env/.test(file)) fail(`possible secret file: ${rel}`);
  }
}

for (const note of notes) console.log('ok  ' + note);
if (errors.length > 0) {
  for (const e of errors) console.error('ERR ' + e);
  console.error(`\n${errors.length} problem(s) found`);
  process.exit(1);
}
console.log('\nValidated ' + notes.length + ' plugins.');
