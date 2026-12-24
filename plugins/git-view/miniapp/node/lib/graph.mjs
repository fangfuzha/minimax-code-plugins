export const LANE_COLORS = 8;
export const MAX_GRAPH_WINDOW = 4000;

/**
 * 确定性泳道布局：输入按提交顺序（新→旧）的 [{ hash, parents }]，
 * 输出每行的 { lane, color, segments }。纯函数，便于单测。
 */
export function layoutLanes(commits) {
  let lanes = [];
  let colorCursor = 0;
  const nextColor = () => {
    const color = colorCursor % LANE_COLORS;
    colorCursor += 1;
    return color;
  };
  const results = [];

  for (const commit of commits) {
    const parents = Array.isArray(commit.parents) ? commit.parents : [];
    const matched = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (lanes[i].tip === commit.hash) matched.push(i);
    }

    let lane;
    let laneColor;
    if (matched.length === 0) {
      lane = lanes.length;
      laneColor = nextColor();
      lanes.push({ tip: commit.hash, color: laneColor });
    } else {
      lane = matched[0];
      laneColor = lanes[lane].color;
    }

    const after = [];
    const origins = [];
    let mainIndex = -1;
    for (let i = 0; i < lanes.length; i += 1) {
      if (i === lane) {
        if (parents.length > 0) {
          after.push({ tip: parents[0], color: lanes[i].color });
          origins.push({ kind: 'down' });
          mainIndex = after.length - 1;
        }
      } else if (matched.includes(i)) {
        // 匹配到同一提交的其他泳道，在节点处汇入后删除。
      } else {
        after.push({ tip: lanes[i].tip, color: lanes[i].color });
        origins.push({ kind: 'keep', from: i });
      }
    }

    if (parents.length > 1 && mainIndex >= 0) {
      let insertAt = mainIndex + 1;
      for (const parent of parents.slice(1)) {
        if (after.some((entry) => entry.tip === parent)) continue;
        after.splice(insertAt, 0, { tip: parent, color: nextColor() });
        origins.splice(insertAt, 0, { kind: 'down' });
        insertAt += 1;
      }
    }

    const segments = [];
    for (let k = 0; k < after.length; k += 1) {
      const origin = origins[k];
      if (origin.kind !== 'keep') continue;
      const from = origin.from;
      segments.push(from === k
        ? { x1: k, y1: 0, x2: k, y2: 2, color: after[k].color }
        : { x1: from, y1: 0, x2: k, y2: 2, color: after[k].color });
    }
    for (const i of matched) {
      segments.push({ x1: i, y1: 0, x2: lane, y2: 1, color: lanes[i].color });
    }
    for (let k = 0; k < after.length; k += 1) {
      if (origins[k].kind === 'down') {
        segments.push({ x1: lane, y1: 1, x2: k, y2: 2, color: after[k].color });
      }
    }

    results.push({ lane, color: laneColor, segments });
    lanes = after;
  }
  return results;
}

/** 分页切片：先对 [0, skip+limit) 全量布局，再取窗口，保证泳道连续。 */
export function sliceLayout(commits, skip, limit) {
  const end = Math.min(commits.length, skip + limit);
  if (end <= skip) return [];
  return layoutLanes(commits.slice(0, end)).slice(skip, end);
}
