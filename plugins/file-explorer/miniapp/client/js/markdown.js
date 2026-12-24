// Markdown 渲染：纯函数、无 DOM 访问；所有文本与属性都转义，不直通原始 HTML。
import { escHtml, highlightLine } from './highlight.js';

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd', 'mkdn']);
const MAX_BLOCK_DEPTH = 32;
const MAX_INLINE_DEPTH = 18;
const MAX_PATH_LENGTH = 4096;
const MAX_LABEL_SCAN = 1200;
const ASCII_PUNCT = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_\x60{|}~]$/;
const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function escapeAttr(value) {
  return escHtml(value == null ? '' : value);
}

// 原始 HTML 片段只作为字面文本展示；额外编码等号/冒号，避免输出里出现类似属性的子串。
function escapeRawHtmlChunk(value) {
  return escHtml(value).replace(/=/g, '&#61;').replace(/:/g, '&#58;');
}

function hasControl(value) {
  return CONTROL_RE.test(String(value ?? ''));
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function baseName(value) {
  const text = String(value ?? '');
  const index = text.lastIndexOf('/');
  return index < 0 ? text : text.slice(index + 1);
}

export function isMarkdownPath(path) {
  const text = String(path ?? '').replace(/\\/g, '/');
  const name = text.slice(text.lastIndexOf('/') + 1);
  const index = name.lastIndexOf('.');
  if (index <= 0) return false;
  return MARKDOWN_EXTENSIONS.has(name.slice(index + 1).toLowerCase());
}

function slugifyHeading(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function uniqueSlug(ctx, text) {
  const base = slugifyHeading(text) || 'section';
  let slug = base;
  let suffix = 2;
  while (ctx.slugs.has(slug)) {
    slug = base + '-' + suffix;
    suffix += 1;
  }
  ctx.slugs.set(slug, true);
  return slug;
}

export function resolveMarkdownUrl(sourcePath, rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const raw = rawUrl.trim();
  if (!raw) return null;
  if (hasControl(raw) || raw.includes('\\')) return null;

  if (raw.startsWith('#')) {
    if (raw.length < 2) return null;
    const decoded = safeDecode(raw.slice(1));
    if (decoded == null) return null;
    const anchor = slugifyHeading(decoded);
    return anchor ? { kind: 'anchor', anchor } : null;
  }

  if (raw.startsWith('//')) return null;

  const schemeMatch = SCHEME_RE.exec(raw);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    return { kind: 'external', url: parsed.href };
  }

  let pathPart = raw;
  const cut = pathPart.search(/[?#]/);
  if (cut >= 0) pathPart = pathPart.slice(0, cut);
  if (!pathPart) return null;

  const decoded = safeDecode(pathPart);
  if (decoded == null || hasControl(decoded) || decoded.includes('\\')) return null;

  const stack = [];
  if (!decoded.startsWith('/')) {
    const source = String(sourcePath ?? '').replace(/\\/g, '/');
    const slash = source.lastIndexOf('/');
    const sourceDir = slash > 0 ? source.slice(0, slash) : '';
    if (sourceDir) {
      for (const part of sourceDir.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') return null;
        stack.push(part);
      }
    }
  }

  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (hasControl(segment)) return null;
    stack.push(segment);
  }

  const normalized = stack.join('/');
  if (!normalized || normalized.length > MAX_PATH_LENGTH) return null;
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  if (normalized.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  return { kind: 'file', path: normalized };
}

function normalizeRefLabel(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function unescapeMd(value) {
  return String(value ?? '').replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_\x60{|}~])/g, '$1');
}

function plainInline(text) {
  return String(text ?? '')
    .replace(/\x60+([^\x60]*)\x60+/g, '$1')
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<((?:https?):\/\/[^\s<>]+)>/gi, '$1')
    .replace(/\*\*|__|~~|\*|_/g, '')
    .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_\x60{|}~])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBlank(line) {
  return !String(line ?? '').trim();
}

function indentOf(line) {
  const m = /^[ \t]*/.exec(String(line ?? ''));
  return m ? m[0].replace(/\t/g, '    ').length : 0;
}

function stripIndent(line, count) {
  const text = String(line ?? '');
  let removed = 0;
  let index = 0;
  while (index < text.length && removed < count) {
    const ch = text[index];
    if (ch === ' ') {
      removed += 1;
      index += 1;
    } else if (ch === '\t') {
      removed += 4;
      index += 1;
    } else {
      break;
    }
  }
  return text.slice(index);
}

function matchFenceOpen(line) {
  const m = /^ {0,3}(\x60{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const fence = m[1];
  const info = m[2].trim();
  if (fence[0] === '\x60' && info.includes('\x60')) return null;
  return { char: fence[0], len: fence.length, info };
}

function isFenceClose(line, fence) {
  const m = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.len);
}

function matchAtx(line) {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!m) return null;
  let text = m[2] ?? '';
  text = text.replace(/[ \t]+#+[ \t]*$/, '');
  return { level: m[1].length, text };
}

function matchSetext(line) {
  const m = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
  if (!m) return null;
  return { level: m[1][0] === '=' ? 1 : 2 };
}

function isHr(line) {
  return /^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line);
}

function matchBlockquote(line) {
  return /^ {0,3}> ?(.*)$/.exec(line);
}

function matchListItem(line) {
  let m = /^( {0,3})([-+*])([ \t]+|$)(.*)$/.exec(line);
  if (m) {
    const spaces = m[3] ? m[3].replace(/\t/g, '    ').length : 1;
    return {
      ordered: false,
      delim: m[2],
      start: 0,
      indent: m[1].length,
      markerLen: m[2].length,
      spaces,
      content: m[4],
    };
  }
  m = /^( {0,3})(\d{1,9})([.)])([ \t]+|$)(.*)$/.exec(line);
  if (m) {
    const spaces = m[4] ? m[4].replace(/\t/g, '    ').length : 1;
    return {
      ordered: true,
      delim: m[3],
      start: Number(m[2]),
      indent: m[1].length,
      markerLen: m[2].length + m[3].length,
      spaces,
      content: m[5],
    };
  }
  return null;
}

function splitTableRow(line) {
  let text = String(line ?? '').trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells = [];
  let current = '';
  let codeTicks = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length && text[i + 1] === '|') {
      current += '\\|';
      i += 1;
      continue;
    }
    if (ch === '\x60') {
      let run = 0;
      while (text[i + run] === '\x60') run += 1;
      current += text.slice(i, i + run);
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      i += run - 1;
      continue;
    }
    if (ch === '|' && !codeTicks) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function matchDelimiterRow(line) {
  if (!String(line ?? '').includes('|')) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns = [];
  for (const cell of cells) {
    const value = cell.trim();
    if (!/^:?-+:?$/.test(value)) return null;
    const left = value.startsWith(':');
    const right = value.endsWith(':');
    aligns.push(left && right ? 'center' : left ? 'left' : right ? 'right' : '');
  }
  return aligns;
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false;
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine.includes('|') || !delimLine.includes('|')) return false;
  const aligns = matchDelimiterRow(delimLine);
  if (!aligns) return false;
  return splitTableRow(headerLine).length === aligns.length;
}

function startsBlock(lines, index) {
  const line = lines[index];
  if (line == null) return false;
  if (isBlank(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (matchAtx(line)) return true;
  if (isHr(line)) return true;
  if (matchBlockquote(line)) return true;
  if (matchListItem(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function extractReferences(lines) {
  const refs = new Map();
  const cleaned = lines.slice();
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fm = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fm) {
      const char = fm[1][0];
      if (!fence) fence = { char, len: fm[1].length };
      else if (fence.char === char && fm[1].length >= fence.len && fm[2].trim() === '') fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?[ \t]*$/.exec(line);
    if (!m) continue;
    const key = normalizeRefLabel(m[1]);
    if (!key || refs.has(key)) continue;
    const url = unescapeMd(m[2] != null ? m[2] : (m[3] ?? ''));
    const title = unescapeMd(m[4] != null ? m[4] : (m[5] != null ? m[5] : (m[6] ?? '')));
    refs.set(key, { url, title });
    cleaned[i] = '';
  }
  return { refs, lines: cleaned };
}

function labelOr(ctx, key, fallback) {
  const value = ctx.labels ? ctx.labels[key] : undefined;
  return typeof value === 'string' && value ? value : fallback;
}

function renderHeading(level, rawText, ctx) {
  const inlineHtml = renderInline(rawText, ctx, false, 0);
  const slug = uniqueSlug(ctx, plainInline(rawText));
  return '<h' + level + ' id="' + escapeAttr(slug) + '" tabindex="-1">' + inlineHtml + '</h' + level + '>';
}

function renderCodeBlock(codeLines, languageLabel, ctx) {
  const language = languageLabel ? languageLabel.toLowerCase() : 'plain';
  const body = codeLines.map((line) => highlightLine(line, language)).join('\n');
  const head = languageLabel
    ? '<div class="md-code-lang">' + escHtml(languageLabel) + '</div>'
    : '';
  return '<div class="md-code-block">' + head +
    '<pre class="md-code" data-scrollbar tabindex="0"><code>' + body + (codeLines.length ? '\n' : '') + '</code></pre></div>';
}

function parseList(lines, start, ctx, depth) {
  const first = matchListItem(lines[start]);
  if (!first) return null;
  const ordered = first.ordered;
  const delim = first.delim;
  const items = [];
  const n = lines.length;
  let i = start;

  while (i < n) {
    const marker = matchListItem(lines[i]);
    if (!marker || marker.ordered !== ordered || (ordered && marker.delim !== delim)) break;
    const contentIndent = marker.indent + marker.markerLen + marker.spaces;
    const itemLines = [marker.content];
    let j = i + 1;
    let lastNonBlank = marker.content.trim() !== '';
    while (j < n) {
      const current = lines[j];
      if (isBlank(current)) {
        let k = j;
        while (k < n && isBlank(lines[k])) k += 1;
        if (k < n && indentOf(lines[k]) >= contentIndent) {
          for (let b = j; b < k; b += 1) itemLines.push('');
          j = k;
          lastNonBlank = false;
          continue;
        }
        break;
      }
      const ind = indentOf(current);
      if (ind >= contentIndent) {
        itemLines.push(stripIndent(current, contentIndent));
        j += 1;
        lastNonBlank = true;
        continue;
      }
      if (lastNonBlank && !matchListItem(current) && !startsBlock(lines, j)) {
        itemLines.push(current);
        j += 1;
        continue;
      }
      break;
    }
    while (itemLines.length > 1 && isBlank(itemLines[itemLines.length - 1])) itemLines.pop();
    items.push({ marker, lines: itemLines });
    i = j;

    let k = i;
    while (k < n && isBlank(lines[k])) k += 1;
    if (k < n) {
      const nextMarker = matchListItem(lines[k]);
      if (nextMarker && nextMarker.ordered === ordered && (!ordered || nextMarker.delim === delim)) {
        i = k;
        continue;
      }
    }
    break;
  }

  const taskRe = /^\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/;
  const parts = [];
  let hasTask = false;
  for (const item of items) {
    const itemLines = item.lines.slice();
    let task = null;
    const tm = taskRe.exec(itemLines[0] ?? '');
    if (tm) {
      task = tm[1] !== ' ';
      itemLines[0] = tm[2] ?? '';
      hasTask = true;
    }
    let inner = renderBlocks(itemLines, ctx, depth + 1);
    if (inner.startsWith('<p>') && inner.endsWith('</p>') && inner.indexOf('</p>') === inner.length - 4) {
      inner = inner.slice(3, -4);
    }
    if (task !== null) {
      const label = task ? labelOr(ctx, 'taskDone', 'Done') : labelOr(ctx, 'taskTodo', 'Not done');
      const mark = '<span class="md-task ' + (task ? 'is-done' : 'is-todo') + '" role="img" aria-label="' +
        escapeAttr(label) + '"><span class="md-task-box" aria-hidden="true"></span></span>';
      if (inner.startsWith('<p>')) inner = '<p>' + mark + inner.slice(3);
      else inner = mark + inner;
    }
    parts.push('<li' + (task !== null ? ' class="md-task-item"' : '') + '>' + inner + '</li>');
  }

  const tag = ordered ? 'ol' : 'ul';
  let attrs = '';
  if (ordered) {
    const startNumber = items[0].marker.start;
    if (startNumber !== 1) attrs += ' start="' + startNumber + '"';
  }
  if (hasTask) attrs += ' class="md-task-list"';
  return { html: '<' + tag + attrs + '>' + parts.join('') + '</' + tag + '>', next: i };
}

function renderBlocks(lines, ctx, depth) {
  if (depth > MAX_BLOCK_DEPTH) {
    return '<p>' + escHtml(lines.join('\n')) + '</p>';
  }
  let out = '';
  const n = lines.length;
  let i = 0;

  while (i < n) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const info = fence.info;
      const languageLabel = info ? info.split(/[ \t]+/)[0] : '';
      const codeLines = [];
      i += 1;
      while (i < n && !isFenceClose(lines[i], fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < n) i += 1;
      out += renderCodeBlock(codeLines, languageLabel);
      continue;
    }

    const atx = matchAtx(line);
    if (atx) {
      out += renderHeading(atx.level, atx.text, ctx);
      i += 1;
      continue;
    }

    if (isHr(line)) {
      out += '<hr />';
      i += 1;
      continue;
    }

    if (matchBlockquote(line)) {
      const quoteLines = [];
      while (i < n) {
        const qm = matchBlockquote(lines[i]);
        if (qm) {
          quoteLines.push(qm[1]);
          i += 1;
          continue;
        }
        if (isBlank(lines[i])) break;
        const prev = quoteLines[quoteLines.length - 1] ?? '';
        if (!isBlank(prev) && !startsBlock(lines, i)) {
          quoteLines.push(lines[i]);
          i += 1;
          continue;
        }
        break;
      }
      out += '<blockquote>' + renderBlocks(quoteLines, ctx, depth + 1) + '</blockquote>';
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const aligns = matchDelimiterRow(lines[i + 1]) ?? [];
      const rows = [];
      i += 2;
      while (i < n) {
        const rowLine = lines[i];
        if (isBlank(rowLine) || !rowLine.includes('|')) break;
        if (matchFenceOpen(rowLine) || matchAtx(rowLine) || isHr(rowLine) || matchBlockquote(rowLine)) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      let table = '<div class="md-table-wrap" data-scrollbar tabindex="0"><table class="md-table"><thead><tr>';
      headers.forEach((cell, index) => {
        const align = aligns[index];
        table += '<th' + (align ? ' class="md-align-' + align + '"' : '') + '>' + renderInline(cell, ctx, false, 0) + '</th>';
      });
      table += '</tr></thead>';
      if (rows.length) {
        table += '<tbody>';
        for (const row of rows) {
          table += '<tr>';
          headers.forEach((_, index) => {
            const align = aligns[index];
            const cell = row[index] ?? '';
            table += '<td' + (align ? ' class="md-align-' + align + '"' : '') + '>' + renderInline(cell, ctx, false, 0) + '</td>';
          });
          table += '</tr>';
        }
        table += '</tbody>';
      }
      table += '</table></div>';
      out += table;
      continue;
    }

    if (matchListItem(line)) {
      const list = parseList(lines, i, ctx, depth);
      if (list) {
        out += list.html;
        i = list.next;
        continue;
      }
    }

    if (indentOf(line) >= 4) {
      const codeLines = [];
      while (i < n) {
        if (isBlank(lines[i])) {
          let k = i + 1;
          while (k < n && isBlank(lines[k])) k += 1;
          if (k < n && indentOf(lines[k]) >= 4) {
            codeLines.push('');
            i += 1;
            continue;
          }
          break;
        }
        if (indentOf(lines[i]) < 4) break;
        codeLines.push(stripIndent(lines[i], 4));
        i += 1;
      }
      while (codeLines.length && codeLines[codeLines.length - 1] === '') codeLines.pop();
      out += renderCodeBlock(codeLines, '', ctx);
      continue;
    }

    const buffer = [];
    let setextLevel = 0;
    while (i < n) {
      const current = lines[i];
      if (isBlank(current)) break;
      if (buffer.length > 0) {
        const setext = matchSetext(current);
        if (setext) {
          setextLevel = setext.level;
          i += 1;
          break;
        }
        if (startsBlock(lines, i)) break;
      }
      buffer.push(current);
      i += 1;
    }
    if (buffer.length > 0) {
      if (setextLevel) out += renderHeading(setextLevel, buffer.join(' '), ctx);
      else out += '<p>' + renderInline(buffer.join('\n'), ctx, false, 0) + '</p>';
    }
  }

  return out;
}

function findClosingDelimiter(src, token, from, isUnderscore) {
  const len = token.length;
  const ch = token[0];
  for (let j = from; j < src.length; j += 1) {
    if (src[j] === '\\') {
      j += 1;
      continue;
    }
    if (src[j] !== ch) continue;
    let run = 1;
    while (src[j + run] === ch) run += 1;
    if (run === len) {
      const before = src[j - 1] ?? '';
      if (before && /\s/.test(before)) {
        j += run - 1;
        continue;
      }
      if (isUnderscore) {
        const after = src[j + run] ?? '';
        if (/[\p{L}\p{N}]/u.test(after)) {
          j += run - 1;
          continue;
        }
      }
      return j;
    }
    j += run - 1;
  }
  return -1;
}

function tryEmphasis(src, index, ch, ctx, inLink, depth) {
  let run = 0;
  while (src[index + run] === ch) run += 1;
  const isUnderscore = ch === '_';
  const nextChar = src[index + 1] ?? '';
  if (isUnderscore) {
    const prevChar = index > 0 ? src[index - 1] : '';
    if (/[\p{L}\p{N}]/u.test(prevChar) || /\s/.test(nextChar)) return null;
  } else if (/\s/.test(nextChar)) {
    return null;
  }
  const lengths = [];
  if (ch === '~') {
    if (run < 2) return null;
    lengths.push(2);
  } else {
    if (run >= 3) lengths.push(3);
    if (run >= 2) lengths.push(2);
    lengths.push(1);
  }
  for (const len of lengths) {
    const token = ch.repeat(len);
    const start = index + len;
    if (start >= src.length) continue;
    if (/\s/.test(src[start])) continue;
    const close = findClosingDelimiter(src, token, start, isUnderscore);
    if (close < 0) continue;
    const innerRaw = src.slice(start, close);
    if (!innerRaw) continue;
    const innerHtml = renderInline(innerRaw, ctx, inLink, depth + 1);
    let html;
    if (ch === '~') html = '<del>' + innerHtml + '</del>';
    else if (len === 3) html = '<strong><em>' + innerHtml + '</em></strong>';
    else if (len === 2) html = '<strong>' + innerHtml + '</strong>';
    else html = '<em>' + innerHtml + '</em>';
    return { html, next: close + len, run };
  }
  return null;
}

function parseInlineDestination(src, openIndex) {
  const n = src.length;
  let k = openIndex + 1;
  while (k < n && (src[k] === ' ' || src[k] === '\t' || src[k] === '\n')) k += 1;
  if (src[k] === ')') return { dest: '', title: '', end: k + 1 };
  let dest = '';
  if (src[k] === '<') {
    k += 1;
    const start = k;
    while (k < n && src[k] !== '>' && src[k] !== '\n') {
      if (src[k] === '\\' && k + 1 < n) k += 2;
      else k += 1;
    }
    if (src[k] !== '>') return null;
    dest = unescapeMd(src.slice(start, k));
    k += 1;
  } else {
    const start = k;
    let parenDepth = 0;
    while (k < n) {
      const ch = src[k];
      if (ch === '\\' && k + 1 < n) {
        k += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
        k += 1;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
        k += 1;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\n') break;
      k += 1;
    }
    if (k === start) return null;
    dest = unescapeMd(src.slice(start, k));
  }
  const wsStart = k;
  while (k < n && (src[k] === ' ' || src[k] === '\t' || src[k] === '\n')) k += 1;
  let title = '';
  if (k > wsStart && (src[k] === '"' || src[k] === "'" || src[k] === '(')) {
    const open = src[k];
    const closeChar = open === '(' ? ')' : open;
    k += 1;
    const tStart = k;
    while (k < n) {
      if (src[k] === '\\' && k + 1 < n) {
        k += 2;
        continue;
      }
      if (src[k] === closeChar) break;
      k += 1;
    }
    if (src[k] !== closeChar) return null;
    title = unescapeMd(src.slice(tStart, k));
    k += 1;
    while (k < n && (src[k] === ' ' || src[k] === '\t' || src[k] === '\n')) k += 1;
  }
  if (src[k] !== ')') return null;
  return { dest, title, end: k + 1 };
}

function parseLinkOrImage(src, bracketIndex, ctx) {
  let depthBrackets = 0;
  let j = bracketIndex + 1;
  let labelEnd = -1;
  while (j < src.length && j - bracketIndex <= MAX_LABEL_SCAN) {
    const ch = src[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '[') {
      depthBrackets += 1;
      j += 1;
      continue;
    }
    if (ch === ']') {
      if (depthBrackets === 0) {
        labelEnd = j;
        break;
      }
      depthBrackets -= 1;
      j += 1;
      continue;
    }
    j += 1;
  }
  if (labelEnd < 0) return null;
  const label = src.slice(bracketIndex + 1, labelEnd);
  const next = labelEnd + 1;

  if (src[next] === '(') {
    const parsed = parseInlineDestination(src, next);
    if (!parsed) return null;
    return { label, dest: parsed.dest, title: parsed.title, end: parsed.end };
  }

  if (src[next] === '[') {
    let close = next + 1;
    while (close < src.length && close - next <= MAX_LABEL_SCAN) {
      if (src[close] === '\\') {
        close += 2;
        continue;
      }
      if (src[close] === ']') break;
      close += 1;
    }
    if (close >= src.length || src[close] !== ']') return null;
    const rawRef = src.slice(next + 1, close);
    const key = normalizeRefLabel(rawRef.trim() === '' ? unescapeMd(label) : rawRef);
    const ref = ctx.refs.get(key);
    if (!ref) return null;
    return { label, dest: ref.url, title: ref.title, end: close + 1 };
  }

  const shortcut = ctx.refs.get(normalizeRefLabel(unescapeMd(label)));
  if (!shortcut) return null;
  return { label, dest: shortcut.url, title: shortcut.title, end: next };
}

function externalAnchor(url, display, title) {
  const titleAttr = title ? ' title="' + escapeAttr(title) + '"' : '';
  return '<a class="md-link" href="' + escapeAttr(url) + '" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"' +
    titleAttr + '>' + escHtml(display) + '</a>';
}

function renderLink(label, dest, title, ctx, inLink, depth) {
  const inner = renderInline(label, ctx, true, depth + 1);
  if (inLink) return inner;
  const resolved = resolveMarkdownUrl(ctx.sourcePath, dest);
  if (!resolved) return escHtml(label);
  const titleAttr = title ? ' title="' + escapeAttr(title) + '"' : '';
  if (resolved.kind === 'external') {
    return '<a class="md-link" href="' + escapeAttr(resolved.url) + '" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"' +
      titleAttr + '>' + inner + '</a>';
  }
  if (resolved.kind === 'file') {
    return '<button type="button" class="md-link" data-md-file="' + escapeAttr(resolved.path) + '"' + titleAttr + '>' + inner + '</button>';
  }
  return '<button type="button" class="md-link" data-md-anchor="' + escapeAttr(resolved.anchor) + '"' + titleAttr + '>' + inner + '</button>';
}

function renderImage(alt, dest, title, ctx, inLink) {
  const altText = plainInline(alt);
  const resolved = resolveMarkdownUrl(ctx.sourcePath, dest);
  if (!resolved) return escHtml(altText);
  if (resolved.kind === 'file') {
    const inner = altText || baseName(resolved.path);
    const titleText = title || altText || resolved.path;
    return '<span class="md-image" data-md-image="' + escapeAttr(resolved.path) + '" data-md-alt="' +
      escapeAttr(altText) + '" title="' + escapeAttr(titleText) + '">' + escHtml(inner) + '</span>';
  }
  if (resolved.kind === 'external') {
    const label = altText || resolved.url;
    const externalLabel = labelOr(ctx, 'externalImage', '');
    const titleText = [title || altText, externalLabel].filter(Boolean).join(' · ') || resolved.url;
    const attrs = 'class="md-image md-image-external" data-md-image-external="' + escapeAttr(resolved.url) +
      '" title="' + escapeAttr(titleText) + '"';
    if (inLink) return '<span ' + attrs + '>' + escHtml(label) + '</span>';
    return '<a ' + attrs + ' href="' + escapeAttr(resolved.url) +
      '" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">' + escHtml(label) + '</a>';
  }
  return escHtml(altText);
}

function trimTrailingUrlPunctuation(value) {
  let text = value;
  while (text.length) {
    const last = text[text.length - 1];
    if ('.,;:!?\'"'.includes(last)) {
      text = text.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (text.match(/\(/g) || []).length;
      const closes = (text.match(/\)/g) || []).length;
      if (closes > opens) {
        text = text.slice(0, -1);
        continue;
      }
      break;
    }
    if (last === ']') {
      const opens = (text.match(/\[/g) || []).length;
      const closes = (text.match(/\]/g) || []).length;
      if (closes > opens) {
        text = text.slice(0, -1);
        continue;
      }
      break;
    }
    if (last === '}') {
      const opens = (text.match(/\{/g) || []).length;
      const closes = (text.match(/\}/g) || []).length;
      if (closes > opens) {
        text = text.slice(0, -1);
        continue;
      }
      break;
    }
    break;
  }
  return text;
}

function parseCodeSpan(src, index) {
  let ticks = 0;
  while (src[index + ticks] === '\x60') ticks += 1;
  let j = index + ticks;
  while (j < src.length) {
    if (src[j] !== '\x60') {
      j += 1;
      continue;
    }
    let run = 0;
    while (src[j + run] === '\x60') run += 1;
    if (run === ticks) {
      let content = src.slice(index + ticks, j).replace(/\n/g, ' ');
      if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
        content = content.slice(1, -1);
      }
      return { html: '<code>' + escHtml(content) + '</code>', next: j + run };
    }
    j += run;
  }
  return null;
}

function renderInline(text, ctx, inLink, depth) {
  const src = String(text ?? '');
  if (depth > MAX_INLINE_DEPTH) return escHtml(src);
  let out = '';
  let buf = '';
  const flush = () => {
    if (buf) {
      out += escHtml(buf);
      buf = '';
    }
  };
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];

    if (ch === '\n') {
      flush();
      out += '\n';
      i += 1;
      continue;
    }

    if (ch === ' ') {
      let j = i;
      while (src[j] === ' ') j += 1;
      if (src[j] === '\n' && j - i >= 2) {
        flush();
        out += '<br />\n';
        i = j + 1;
        continue;
      }
      buf += src.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '\n') {
        flush();
        out += '<br />\n';
        i += 2;
        continue;
      }
      if (next && ASCII_PUNCT.test(next)) {
        buf += next;
        i += 2;
        continue;
      }
      buf += '\\';
      i += 1;
      continue;
    }

    if (ch === '\x60') {
      const span = parseCodeSpan(src, i);
      flush();
      if (span) {
        out += span.html;
        i = span.next;
      } else {
        let run = 0;
        while (src[i + run] === '\x60') run += 1;
        out += escHtml(src.slice(i, i + run));
        i += run;
      }
      continue;
    }

    if (ch === '!' && src[i + 1] === '[') {
      const parsed = parseLinkOrImage(src, i + 1, ctx);
      if (parsed) {
        flush();
        out += renderImage(parsed.label, parsed.dest, parsed.title, ctx, inLink);
        i = parsed.end;
        continue;
      }
      buf += '!';
      i += 1;
      continue;
    }

    if (ch === '[') {
      const parsed = parseLinkOrImage(src, i, ctx);
      if (parsed) {
        flush();
        out += renderLink(parsed.label, parsed.dest, parsed.title, ctx, inLink, depth);
        i = parsed.end;
        continue;
      }
      buf += '[';
      i += 1;
      continue;
    }

    if (ch === '<') {
      const auto = /^<((?:https?):\/\/[^\s<>]+)>/i.exec(src.slice(i));
      if (auto) {
        flush();
        const resolved = resolveMarkdownUrl(ctx.sourcePath, auto[1]);
        if (resolved && resolved.kind === 'external') out += externalAnchor(resolved.url, auto[1], '');
        else out += escapeRawHtmlChunk(auto[0]);
        i += auto[0].length;
        continue;
      }
      let close = -1;
      let quote = '';
      for (let j = i + 1; j < n && j - i < 4000; j += 1) {
        const c = src[j];
        if (c === '\n') break;
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          close = j;
          break;
        }
      }
      if (close > i + 1) {
        flush();
        out += escapeRawHtmlChunk(src.slice(i, close + 1));
        i = close + 1;
        continue;
      }
      buf += '<';
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      const result = tryEmphasis(src, i, ch, ctx, inLink, depth);
      flush();
      if (result) {
        out += result.html;
        i = result.next;
      } else {
        let run = 0;
        while (src[i + run] === ch) run += 1;
        out += escHtml(src.slice(i, i + run));
        i += run;
      }
      continue;
    }

    if ((ch === 'h' || ch === 'H') && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      const match = /^(?:https?):\/\/[^\s<>]+/i.exec(src.slice(i));
      if (match) {
        const rawUrl = trimTrailingUrlPunctuation(match[0]);
        const resolved = rawUrl ? resolveMarkdownUrl(ctx.sourcePath, rawUrl) : null;
        if (resolved && resolved.kind === 'external') {
          flush();
          out += externalAnchor(resolved.url, rawUrl, '');
          i += rawUrl.length;
          continue;
        }
      }
      buf += ch;
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }

  flush();
  return out;
}

export function renderMarkdown(source, { sourcePath = '', labels = {} } = {}) {
  const normalized = String(source ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const { refs, lines } = extractReferences(rawLines);
  const ctx = {
    sourcePath: typeof sourcePath === 'string' ? sourcePath : '',
    labels: labels && typeof labels === 'object' ? labels : {},
    refs,
    slugs: new Map(),
  };
  const body = renderBlocks(lines, ctx, 0);
  return '<article class="markdown-body">' + body + '</article>';
}
