const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function stripTrailingCr(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** 反解 git 的 C-style 引号路径。 */
export function unquoteGitPath(value) {
  const text = value.trim();
  if (!(text.startsWith('"') && text.endsWith('"') && text.length >= 2)) return text;
  const body = text.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = body[i + 1];
    i += 1;
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'r') out += '\r';
    else if (next === '"') out += '"';
    else if (next === '\\') out += '\\';
    else if (/[0-7]/.test(next)) {
      const octal = body.slice(i, i + 3).match(/^[0-7]{1,3}/)[0];
      out += String.fromCharCode(parseInt(octal, 8));
      i += octal.length - 1;
    } else out += next;
  }
  return out;
}

function stripDiffPrefix(value) {
  if (value === null || value === undefined) return null;
  if (value === '/dev/null') return null;
  if (value.startsWith('a/') || value.startsWith('b/')) return value.slice(2);
  return value;
}

function parseHeaderPath(raw) {
  return stripDiffPrefix(unquoteGitPath(raw));
}

function parseDiffGitLine(rest) {
  if (rest.startsWith('"')) {
    let i = 1;
    while (i < rest.length && !(rest[i] === '"' && rest[i - 1] !== '\\')) i += 1;
    const first = unquoteGitPath(rest.slice(0, i + 1));
    const remainder = rest.slice(i + 1).trim();
    const second = unquoteGitPath(remainder);
    return [stripDiffPrefix(first), stripDiffPrefix(second)];
  }
  const marker = rest.indexOf(' b/');
  if (marker === -1) return [null, null];
  return [stripDiffPrefix(rest.slice(0, marker)), stripDiffPrefix(rest.slice(marker + 1))];
}

/**
 * 解析单个文件的 unified diff。返回契约 §3.3 的字段（不含 ok/path/side）。
 */
export function parsePatch(text, options = {}) {
  const maxLines = Number.isFinite(options.maxLines) ? options.maxLines : 6000;
  let lines = String(text ?? '').split('\n').map(stripTrailingCr);
  let truncated = false;
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    truncated = true;
  }
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  let oldPath = null;
  let newPath = null;
  let binary = false;
  for (const line of lines) {
    if (line.startsWith('--- ')) oldPath = parseHeaderPath(line.slice(4));
    else if (line.startsWith('+++ ')) newPath = parseHeaderPath(line.slice(4));
    else if (line.startsWith('rename from ')) oldPath = unquoteGitPath(line.slice(12));
    else if (line.startsWith('rename to ')) newPath = unquoteGitPath(line.slice(10));
    else if (line.startsWith('diff --git ')) {
      const [fallbackOld, fallbackNew] = parseDiffGitLine(line.slice(11));
      if (oldPath === null && fallbackOld) oldPath = fallbackOld;
      if (newPath === null && fallbackNew) newPath = fallbackNew;
    } else if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') {
      binary = true;
    }
  }

  if (binary) {
    return { oldPath, newPath, binary: true, truncated, additions: 0, deletions: 0, hunks: [] };
  }

  const hunks = [];
  let current = null;
  let oldNo = 0;
  let newNo = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    const header = line.match(HUNK_HEADER);
    if (header) {
      current = {
        header: line,
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: []
      };
      hunks.push(current);
      oldNo = current.oldStart;
      newNo = current.newStart;
      continue;
    }
    if (!current) continue;
    const prefix = line[0];
    if (prefix === '\\') {
      current.lines.push({ type: 'noeol', oldNo: null, newNo: null, text: 'No newline at end of file' });
    } else if (prefix === ' ') {
      current.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line.slice(1) });
    } else if (prefix === '+') {
      current.lines.push({ type: 'add', oldNo: null, newNo: newNo++, text: line.slice(1) });
      additions += 1;
    } else if (prefix === '-') {
      current.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, text: line.slice(1) });
      deletions += 1;
    } else {
      current = null;
    }
  }
  return { oldPath, newPath, binary: false, truncated, additions, deletions, hunks };
}

/** 把多文件 patch 拆成若干节（以 "diff --git " 开头）。 */
export function splitPatchSections(text) {
  const lines = String(text ?? '').split('\n');
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ')) {
      if (current) sections.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) sections.push(current);
  return sections;
}

/** 多文件 patch（stash show 等）。 */
export function parseMultiFilePatch(text, options = {}) {
  const sections = splitPatchSections(text);
  const files = [];
  let truncated = false;
  for (const section of sections) {
    const parsed = parsePatch(section.join('\n'), options);
    if (parsed.truncated) truncated = true;
    const rawOld = parsed.oldPath;
    const rawNew = parsed.newPath;
    const path = rawNew ?? rawOld;
    if (path === null) continue;
    const oldPath = rawOld !== null && rawOld !== path ? rawOld : null;
    files.push({
      path,
      oldPath,
      binary: parsed.binary,
      additions: parsed.additions,
      deletions: parsed.deletions,
      hunks: parsed.hunks
    });
  }
  return { files, truncated };
}

/** 只解析 patch 中第一个文件（commit/changes diff 的单路径场景）。 */
export function parseFirstFilePatch(text, options = {}) {
  const sections = splitPatchSections(text);
  if (sections.length === 0) return parsePatch(text, options);
  return parsePatch(sections[0].join('\n'), options);
}
