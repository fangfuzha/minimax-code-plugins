// 内联 SVG 图标：统一 24 网格、1.5 描边、currentColor，由 DOM API 构建。
import { SVG_NS } from './dom.js';

const ICONS = {
  branch: [
    ['path', { d: 'M6 4v10' }],
    ['circle', { cx: 6, cy: 18, r: 2.5 }],
    ['circle', { cx: 18, cy: 6, r: 2.5 }],
    ['path', { d: 'M18 8.5v2a4 4 0 0 1-4 4h-4' }],
  ],
  commit: [
    ['circle', { cx: 12, cy: 12, r: 3.2 }],
    ['path', { d: 'M12 2v6.8' }],
    ['path', { d: 'M12 15.2V22' }],
  ],
  head: [
    ['circle', { cx: 12, cy: 12, r: 4, fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: 12, cy: 12, r: 8 }],
  ],
  tag: [
    ['path', { d: 'M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z' }],
    ['circle', { cx: 7.5, cy: 7.5, r: 1.5 }],
  ],
  stash: [
    ['path', { d: 'M4 3h16v4H4z' }],
    ['path', { d: 'M5 7v11a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3V7' }],
    ['path', { d: 'M9 11h6' }],
  ],
  file: [
    ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 3v5h5' }],
  ],
  refresh: [
    ['path', { d: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.7' }],
    ['path', { d: 'M20 4v4.7h-4.7' }],
    ['path', { d: 'M20 12a8 8 0 0 1-13.7 5.6L4 15.3' }],
    ['path', { d: 'M4 20v-4.7h4.7' }],
  ],
  search: [
    ['circle', { cx: 11, cy: 11, r: 6 }],
    ['path', { d: 'm20 20-4.5-4.5' }],
  ],
  chevron: [['path', { d: 'm9 6 6 6-6 6' }]],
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
  clock: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 7v5l3 2' }],
  ],
  copy: [
    ['rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }],
    ['path', { d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }],
  ],
  close: [
    ['path', { d: 'M6 6l12 12' }],
    ['path', { d: 'M18 6 6 18' }],
  ],
  remote: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M3 12h18' }],
    ['path', { d: 'M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z' }],
  ],
  plus: [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'M5 12h14' }],
  ],
  minus: [['path', { d: 'M5 12h14' }]],
  merge: [
    ['circle', { cx: 6, cy: 6, r: 2.5 }],
    ['circle', { cx: 6, cy: 18, r: 2.5 }],
    ['circle', { cx: 18, cy: 10, r: 2.5 }],
    ['path', { d: 'M6 8.5v7' }],
    ['path', { d: 'M8.5 6H13a3 3 0 0 1 3 3' }],
  ],
  detached: [
    ['circle', { cx: 12, cy: 12, r: 4 }],
    ['path', { d: 'M4 12h4' }],
    ['path', { d: 'M16 12h4' }],
  ],
  info: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 11v5' }],
    ['path', { d: 'M12 8h.01' }],
  ],
  arrowUp: [
    ['path', { d: 'M12 19V5' }],
    ['path', { d: 'm6 11 6-6 6 6' }],
  ],
  arrowDown: [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'm6 13 6 6 6-6' }],
  ],
  lock: [
    ['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }],
    ['path', { d: 'M8 11V7a4 4 0 1 1 8 0v4' }],
    ['circle', { cx: 12, cy: 16, r: 1, fill: 'currentColor', stroke: 'none' }],
  ],
  github: [
    ['path', {
      d: 'M12 2C6.477 2 2 6.59 2 12.253c0 4.515 2.865 8.342 6.839 9.693.5.095.682-.221.682-.492 0-.242-.009-.885-.014-1.737-2.782.62-3.369-1.37-3.369-1.37-.455-1.185-1.11-1.5-1.11-1.5-.908-.637.069-.624.069-.624 1.003.073 1.531 1.056 1.531 1.056.892 1.565 2.341 1.113 2.91.851.091-.662.35-1.113.636-1.369-2.22-.259-4.555-1.139-4.555-5.07 0-1.12.39-2.036 1.029-2.754-.103-.26-.446-1.303.098-2.716 0 0 .84-.275 2.75 1.052A9.38 9.38 0 0 1 12 7.96a9.39 9.39 0 0 1 2.504.345c1.909-1.327 2.748-1.052 2.748-1.052.546 1.413.203 2.456.1 2.716.64.718 1.028 1.634 1.028 2.754 0 3.941-2.339 4.809-4.566 5.062.359.318.678.944.678 1.903 0 1.374-.012 2.482-.012 2.82 0 .274.18.592.688.492C19.138 20.592 22 16.766 22 12.253 22 6.59 17.523 2 12 2Z',
      fill: 'currentColor',
      stroke: 'none',
    }],
  ],
  folder: [
    ['path', { d: 'M3 7.5A2.5 2.5 0 0 1 5.5 5h3.4a1 1 0 0 1 .7.3l1.5 1.5a1 1 0 0 0 .7.3h6.7A2.5 2.5 0 0 1 21 9.6v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z' }],
  ],
  list: [
    ['path', { d: 'M8 6h12' }],
    ['path', { d: 'M8 12h12' }],
    ['path', { d: 'M8 18h12' }],
    ['path', { d: 'M4 6h.01' }],
    ['path', { d: 'M4 12h.01' }],
    ['path', { d: 'M4 18h.01' }],
  ],
  tree: [
    ['path', { d: 'M5 4v16' }],
    ['path', { d: 'M5 8h4' }],
    ['path', { d: 'M5 15h4' }],
    ['rect', { x: 9, y: 5.5, width: 10, height: 5, rx: 1 }],
    ['rect', { x: 9, y: 12.5, width: 10, height: 5, rx: 1 }],
  ],
  rows: [
    ['path', { d: 'M4 6h16' }],
    ['path', { d: 'M4 12h16' }],
    ['path', { d: 'M4 18h16' }],
  ],
  columns: [
    ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }],
    ['path', { d: 'M12 5v14' }],
  ],
};

export function icon(name, { size = 16, className = '' } = {}) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('width', String(size));
  el.setAttribute('height', String(size));
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', 'currentColor');
  el.setAttribute('stroke-width', '1.5');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('focusable', 'false');
  if (className) el.setAttribute('class', className);
  for (const [tag, attrs] of ICONS[name] ?? []) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, String(value));
    el.appendChild(child);
  }
  return el;
}
