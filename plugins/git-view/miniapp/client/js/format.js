// 时间、状态、路径与错误码的中文文案。
const relativeFormatter = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
const absoluteFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

const TIME_UNITS = [
  ['year', 31536000],
  ['month', 2592000],
  ['week', 604800],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
];

export function relativeTime(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) return '';
  const seconds = (ms - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 60) return '刚刚';
  for (const [unit, size] of TIME_UNITS) {
    if (abs >= size) return relativeFormatter.format(Math.round(seconds / size), unit);
  }
  return '刚刚';
}

export function absoluteTime(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : absoluteFormatter.format(date);
}

export function timeWithRelative(value) {
  const absolute = absoluteTime(value);
  const relative = relativeTime(value);
  if (!absolute) return relative;
  return relative ? `${absolute}（${relative}）` : absolute;
}

export const STATUS_LABELS = {
  M: '已修改',
  A: '新增',
  D: '已删除',
  R: '已重命名',
  C: '已复制',
  T: '类型变更',
  U: '冲突',
  '?': '未跟踪',
  X: '未知',
};

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? String(status ?? '');
}

export function splitPath(path) {
  const value = String(path ?? '');
  const index = value.lastIndexOf('/');
  return index < 0
    ? { dir: '', name: value }
    : { dir: value.slice(0, index), name: value.slice(index + 1) };
}

export function shortHash(hash) {
  return String(hash ?? '').slice(0, 7);
}

export function shortRefName(ref) {
  return String(ref ?? '').replace(/^refs\/(heads|remotes|tags)\//, '');
}

export const OPERATION_LABELS = {
  merge: '合并中',
  rebase: '变基中',
  'cherry-pick': '拣选中',
  revert: '回退中',
  bisect: '二分中',
};

export function operationLabel(operation) {
  return OPERATION_LABELS[operation] ?? '';
}

export const SIDE_LABELS = {
  staged: '暂存',
  unstaged: '未暂存',
  untracked: '未跟踪',
  conflicted: '冲突',
};

export function sideLabel(side) {
  return SIDE_LABELS[side] ?? String(side ?? '');
}

export function syncLabel(head) {
  if (!head || !head.upstream || head.ahead == null || head.behind == null) return null;
  const parts = [];
  if (head.ahead > 0) parts.push(`领先 ${head.ahead}`);
  if (head.behind > 0) parts.push(`落后 ${head.behind}`);
  return parts.length ? parts.join('，') : '已同步';
}

const ERROR_TEXT = {
  bad_request: ['请求参数有误', '请重试；若持续出现，可能是前端与插件版本不一致。'],
  session_unavailable: ['无法读取当前会话', '请在插件详情中确认已开启“会话读取”权限，然后重试。'],
  no_workspace: ['当前会话没有工作区', '请在一个带工作区目录的会话中打开 git 视图。'],
  not_a_repo: ['工作区不是 Git 仓库', '当前工作区没有 .git 目录，请在 Git 仓库中打开此插件。'],
  git_unavailable: ['找不到 Git', '请确认已安装 Git 并加入 PATH，然后重试。'],
  git_timeout: ['Git 操作超时', '仓库可能较大或磁盘繁忙，请稍后重试。'],
  git_failed: ['Git 执行失败', '请稍后重试；若持续出现，请检查仓库是否完好。'],
  commit_not_found: ['提交不存在', '它可能已被变基或清理。'],
  bad_ref: ['引用无效', '该分支或标签可能已被删除。'],
  path_invalid: ['路径无效', '该文件路径不在仓库内或包含非法字符。'],
  index_invalid: ['储藏不存在', '它可能已被应用或删除。'],
  read_failed: ['读取文件失败', '文件可能已被删除或无法访问。'],
  no_remote_url: ['没有可打开的远程仓库', '当前仓库没有可解析为 https 的远程地址。'],
  open_failed: ['无法打开系统默认浏览器', '系统未能打开浏览器，可复制仓库地址手动打开。'],
  network: ['无法连接插件服务', '请确认插件正在运行，然后重试。'],
  no_session_api: ['不在会话页面', '请从会话的右侧栏打开 git 视图。'],
  no_session: ['未获取到当前会话', '请从会话的右侧栏打开 git 视图，或刷新后重试。'],
  unknown: ['发生未知错误', '请重试。'],
};

const SESSION_REASONS = {
  NOT_PERMITTED: '宿主未授予会话读取权限。',
  PERMISSION_DENIED: '会话读取被拒绝。',
  APPROVAL_REQUIRED: '需要先在宿主中授权会话读取。',
  session_not_found: '会话不存在或已结束。',
  unknown: '会话读取失败。',
};

export function describeError(error) {
  const code = typeof error === 'string' ? error : error?.code ?? 'unknown';
  const [title, fallback] = ERROR_TEXT[code] ?? ERROR_TEXT.unknown;
  let message = fallback;
  if (code === 'session_unavailable') message = SESSION_REASONS[error?.reason] ?? fallback;
  return { title, message };
}

export function errorTitle(error) {
  return describeError(error).title;
}
