// 图谱行：把服务端计算的泳道 segments 画成 SVG。
import { svg } from './dom.js';

export const GRAPH_ROW_HEIGHT = 46;

export function graphMaxColumns(commits = []) {
  let max = 1;
  for (const commit of commits) {
    const graph = commit?.graph;
    if (!graph) continue;
    max = Math.max(max, (graph.lane ?? 0) + 1);
    for (const segment of graph.segments ?? []) {
      max = Math.max(max, (segment.x1 ?? 0) + 1, (segment.x2 ?? 0) + 1);
    }
  }
  return max;
}

export function graphMetrics(maxColumns) {
  const columns = Math.max(1, maxColumns);
  const laneWidth = Math.min(14, Math.max(5, 72 / columns));
  return { columns, laneWidth, width: Math.ceil(columns * laneWidth) };
}

export function renderGraphRow(commit, metrics, { rowHeight = GRAPH_ROW_HEIGHT, selected = false } = {}) {
  const laneWidth = metrics?.laneWidth ?? 14;
  const width = metrics?.width ?? 14;
  const graph = commit?.graph ?? {};
  const x = (column) => (Number(column) + 0.5) * laneWidth;
  const y = (position) => (position === 0 ? 0 : position === 1 ? rowHeight / 2 : rowHeight);

  const root = svg('svg', {
    class: 'graph-svg',
    width,
    height: rowHeight,
    viewBox: `0 0 ${width} ${rowHeight}`,
    'aria-hidden': 'true',
    focusable: 'false',
  });

  for (const segment of graph.segments ?? []) {
    const x1 = x(segment.x1 ?? 0);
    const y1 = y(segment.y1 ?? 0);
    const x2 = x(segment.x2 ?? 0);
    const y2 = y(segment.y2 ?? 2);
    let d;
    if (Math.abs(y1 - y2) < 0.01) {
      d = `M ${x1} ${y1} L ${x2} ${y2}`;
    } else {
      const mid = (y1 + y2) / 2;
      d = `M ${x1} ${y1} C ${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
    }
    root.appendChild(
      svg('path', {
        d,
        fill: 'none',
        stroke: `var(--gi-lane-${(segment.color ?? 0) % 8})`,
        'stroke-width': 1.8,
        'stroke-linecap': 'round',
      }),
    );
  }

  const lane = graph.lane ?? 0;
  const color = (graph.color ?? 0) % 8;
  const cx = x(lane);
  const cy = rowHeight / 2;
  root.appendChild(
    svg('circle', {
      cx,
      cy,
      r: 4,
      fill: `var(--gi-lane-${color})`,
      stroke: 'var(--mcode-bg)',
      'stroke-width': 1.5,
    }),
  );
  if (selected) {
    root.appendChild(
      svg('circle', {
        cx,
        cy,
        r: 6.5,
        fill: 'none',
        stroke: 'var(--mcode-accent)',
        'stroke-width': 1.5,
      }),
    );
  }
  return root;
}
