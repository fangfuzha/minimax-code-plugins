export const FIELD = '\u001f';
export const RECORD = '\u001e';

/** 按记录分隔符切分 git 自定义格式输出，去掉记录前导换行。 */
export function splitRecords(stdout) {
  return String(stdout ?? '')
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => record.split(FIELD));
}

export function shortHash(hash) {
  return typeof hash === 'string' && hash !== '' ? hash.slice(0, 7) : null;
}

function stripRef(ref) {
  if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
  if (ref.startsWith('refs/remotes/')) return ref.slice('refs/remotes/'.length);
  if (ref.startsWith('refs/tags/')) return ref.slice('refs/tags/'.length);
  return ref;
}

/** 解析 log %D（配合 --decorate=full）。 */
export function parseDecorations(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return [];
  const decorations = [];
  for (const part of text.split(', ')) {
    const item = part.trim();
    if (item === '') continue;
    if (item.startsWith('HEAD -> ')) {
      decorations.push({ type: 'head', name: stripRef(item.slice('HEAD -> '.length)) });
    } else if (item === 'HEAD') {
      decorations.push({ type: 'head', name: null });
    } else if (item.startsWith('tag: ')) {
      decorations.push({ type: 'tag', name: stripRef(item.slice('tag: '.length)) });
    } else if (item.startsWith('refs/heads/')) {
      decorations.push({ type: 'branch', name: stripRef(item) });
    } else if (item.startsWith('refs/remotes/')) {
      decorations.push({ type: 'remote', name: stripRef(item) });
    } else if (item.startsWith('refs/tags/')) {
      decorations.push({ type: 'tag', name: stripRef(item) });
    } else {
      decorations.push({ type: 'other', name: stripRef(item) });
    }
  }
  return decorations;
}
