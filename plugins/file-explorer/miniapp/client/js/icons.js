// 内联 SVG 图标：24 网格、1.6 描边、currentColor，跟随主题。
import { svg } from './dom.js';

const ICONS = {
  folder: [['path', { d: 'M3 6.5A2.5 2.5 0 0 1 5.5 4h3.2l2 2.2h7.8A2.5 2.5 0 0 1 21 8.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z' }]],
  folderOpen: [
    ['path', { d: 'M3 6.5A2.5 2.5 0 0 1 5.5 4h3.2l2 2.2h7.8A2.5 2.5 0 0 1 21 8.7v.8' }],
    ['path', { d: 'M3.2 11h18l-2.1 7.2A2.5 2.5 0 0 1 16.7 20H5.1a2 2 0 0 1-1.9-2.5Z' }],
  ],
  file: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
  ],
  fileCode: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
    ['path', { d: 'm10.5 12-2 2 2 2' }],
    ['path', { d: 'm13.5 12 2 2-2 2' }],
  ],
  fileImage: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
    ['circle', { cx: 10, cy: 12, r: 1.2 }],
    ['path', { d: 'm7.5 18 3-3.5 2 2 1.5-1.5 2.5 3' }],
  ],
  fileData: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
    ['path', { d: 'M9 12h6' }],
    ['path', { d: 'M9 15.5h4' }],
  ],
  fileDoc: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
    ['path', { d: 'M8.5 13h7' }],
    ['path', { d: 'M8.5 16h7' }],
    ['path', { d: 'M8.5 10h3' }],
  ],
  fileConfig: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
    ['circle', { cx: 12, cy: 14, r: 2 }],
    ['path', { d: 'M12 10.5v1.5M12 16v1.5M8.5 14H10M14 14h1.5' }],
  ],
  chevronRight: [['path', { d: 'm9 6 6 6-6 6' }]],
  chevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
  search: [
    ['circle', { cx: 11, cy: 11, r: 6 }],
    ['path', { d: 'm20 20-4.5-4.5' }],
  ],
  close: [
    ['path', { d: 'M6 6l12 12' }],
    ['path', { d: 'M18 6 6 18' }],
  ],
  refresh: [
    ['path', { d: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.7' }],
    ['path', { d: 'M20 4v4.7h-4.7' }],
    ['path', { d: 'M20 12a8 8 0 0 1-13.7 5.6L4 15.3' }],
    ['path', { d: 'M4 20v-4.7h4.7' }],
  ],
  lock: [
    ['rect', { x: 5, y: 10.5, width: 14, height: 9.5, rx: 2 }],
    ['path', { d: 'M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5' }],
  ],
  wrap: [
    ['path', { d: 'M4 6h16' }],
    ['path', { d: 'M4 12h12a3 3 0 0 1 0 6h-3' }],
    ['path', { d: 'm15 15-2 3 2 3' }],
    ['path', { d: 'M4 18h5' }],
  ],
  copy: [
    ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
    ['path', { d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }],
  ],
  back: [
    ['path', { d: 'M19 12H5' }],
    ['path', { d: 'm11 6-6 6 6 6' }],
  ],
  warning: [
    ['path', { d: 'M12 3 2.5 20h19L12 3Z' }],
    ['path', { d: 'M12 9v5' }],
    ['path', { d: 'M12 17.5h.01' }],
  ],
  check: [['path', { d: 'm5 12.5 4.5 4.5L19 7' }]],
  collapse: [
    ['path', { d: 'M9 3v6H3' }],
    ['path', { d: 'M15 21v-6h6' }],
    ['path', { d: 'm3 9 6-6' }],
    ['path', { d: 'm21 15-6 6' }],
  ],
  expand: [
    ['path', { d: 'M3 9V3h6' }],
    ['path', { d: 'M21 15v6h-6' }],
    ['path', { d: 'm9 3-6 6' }],
    ['path', { d: 'm15 21 6-6' }],
  ],
  code: [
    ['path', { d: 'm8 7-5 5 5 5' }],
    ['path', { d: 'm16 7 5 5-5 5' }],
    ['path', { d: 'm13.5 4-3 16' }],
  ],
  image: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['circle', { cx: 9, cy: 10, r: 1.5 }],
    ['path', { d: 'm5 18 4.5-4.5 3 3 2.5-2.5 4 4' }],
  ],
  binary: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'M8 9h2v6H8' }],
    ['path', { d: 'M14 9h2v6h-2' }],
  ],
  info: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 11v5' }],
    ['path', { d: 'M12 8h.01' }],
  ],
  eye: [
    ['path', { d: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z' }],
    ['circle', { cx: 12, cy: 12, r: 2.5 }],
  ],
};

export function icon(name, { size = 16, className = '' } = {}) {
  const el = svg('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.6,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: className,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  for (const [tag, attrs] of ICONS[name] ?? ICONS.file) el.appendChild(svg(tag, attrs));
  return el;
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']);
const CODE_EXT = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'json', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'xml', 'vue', 'py', 'sh', 'bash', 'zsh', 'rs', 'go', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'cc', 'hpp', 'cs', 'php', 'rb', 'sql', 'yml', 'yaml', 'toml']);
const DATA_EXT = new Set(['json', 'jsonc', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'toml', 'lock']);
const DOC_EXT = new Set(['md', 'markdown', 'mdx', 'txt', 'rst', 'pdf']);
const CONFIG_EXT = new Set(['env', 'ini', 'conf', 'cfg', 'gitignore', 'npmrc', 'editorconfig']);

export function fileCategory(name, kind) {
  if (kind === 'dir') return 'folder';
  const base = String(name ?? '').toLowerCase();
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (DATA_EXT.has(ext)) return 'data';
  if (DOC_EXT.has(ext)) return 'doc';
  if (CONFIG_EXT.has(ext) || base.startsWith('.') || base.endsWith('.lock')) return 'config';
  if (CODE_EXT.has(ext)) return 'code';
  return 'file';
}

export function fileIcon(name, kind, expanded = false) {
  const category = fileCategory(name, kind);
  const name_ = category === 'folder' ? (expanded ? 'folderOpen' : 'folder') : `file${category === 'file' ? '' : category[0].toUpperCase() + category.slice(1)}`;
  return icon(name_, { size: 15, className: `file-icon file-icon-${category}` });
}
