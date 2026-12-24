// 变更列表的目录树：纯函数构建与扁平化，无 import、无 DOM。

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function normalizePath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function itemPath(item) {
  if (typeof item === 'string') return item;
  return item?.path ?? item?.change?.path ?? '';
}

function compareNodes(a, b) {
  return collator.compare(a.name, b.name);
}

// 将条目列表构建为根节点 { dirs, files, count }。
// 目录节点：{ kind:'dir', name, path, depth, dirs, files, count }，count 为后代文件数。
// 文件节点：{ kind:'file', name, path, depth, item }。
export function buildChangeTree(items = []) {
  const root = { dirs: [], files: [], count: 0 };
  if (!Array.isArray(items)) return root;
  const dirMap = new Map();
  for (const item of items) {
    const path = normalizePath(itemPath(item));
    if (!path) continue;
    const segments = path.split('/').filter(Boolean);
    if (!segments.length) continue;
    const fileName = segments.pop();
    let parent = root;
    let prefix = '';
    let depth = 0;
    for (const segment of segments) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      let dir = dirMap.get(prefix);
      if (!dir) {
        dir = { kind: 'dir', name: segment, path: prefix, depth, dirs: [], files: [], count: 0 };
        dirMap.set(prefix, dir);
        parent.dirs.push(dir);
      }
      parent = dir;
      depth += 1;
    }
    parent.files.push({ kind: 'file', name: fileName, path, depth, item });
  }
  const finish = (node) => {
    node.dirs.sort(compareNodes);
    node.files.sort(compareNodes);
    let count = node.files.length;
    for (const dir of node.dirs) {
      finish(dir);
      count += dir.count;
    }
    node.count = count;
    return node;
  };
  finish(root);
  return root;
}

// 扁平化为可见行：目录在前、文件在后；折叠目录隐藏其子树，revealPaths 中的目录强制展开。
export function flattenChangeTree(root, { isCollapsed = () => false, revealPaths = null } = {}) {
  if (!root) return [];
  const reveal = revealPaths instanceof Set ? revealPaths : new Set(revealPaths ?? []);
  const rows = [];
  const walk = (node) => {
    for (const dir of node.dirs ?? []) {
      const collapsed = Boolean(isCollapsed(dir.path)) && !reveal.has(dir.path);
      rows.push({
        kind: 'dir',
        name: dir.name,
        path: dir.path,
        depth: dir.depth,
        collapsed,
        count: dir.count,
      });
      if (!collapsed) walk(dir);
    }
    for (const file of node.files ?? []) {
      rows.push({
        kind: 'file',
        name: file.name,
        path: file.path,
        depth: file.depth,
        item: file.item,
      });
    }
  };
  walk(root);
  return rows;
}

// 文件路径的所有祖先目录路径（由浅到深）。
export function ancestorDirPaths(filePath) {
  const segments = normalizePath(filePath).split('/').filter(Boolean);
  segments.pop();
  const out = [];
  let prefix = '';
  for (const segment of segments) {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    out.push(prefix);
  }
  return out;
}
