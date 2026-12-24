// 纯函数、逐行语法高亮：所有输入先做 HTML 转义，再包上 tok-* 片段。

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

function span(type, text) {
  return text ? `<span class="tok-${type}">${escHtml(text)}</span>` : '';
}

const KEYWORDS = new Set([
  // 通用控制流 / 声明
  'if', 'else', 'elif', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return',
  'function', 'func', 'fn', 'def', 'lambda', 'class', 'interface', 'enum', 'struct', 'impl', 'trait', 'type',
  'extends', 'implements', 'new', 'delete', 'typeof', 'instanceof', 'in', 'of', 'is', 'not', 'and', 'or', 'xor',
  'this', 'super', 'self', 'Self', 'static', 'public', 'private', 'protected', 'readonly', 'abstract', 'final',
  'async', 'await', 'yield', 'try', 'catch', 'except', 'finally', 'raise', 'throw', 'throws', 'assert', 'with',
  'import', 'export', 'from', 'as', 'package', 'namespace', 'using', 'use', 'mod', 'pub', 'mut', 'match', 'loop',
  'where', 'let', 'const', 'var', 'val', 'go', 'defer', 'chan', 'select', 'range', 'map', 'object', 'when',
  'void', 'null', 'undefined', 'true', 'false', 'nil', 'none', 'None', 'True', 'False', 'pass', 'global',
  'nonlocal', 'del', 'print', 'begin', 'end', 'rescue', 'ensure', 'module', 'require', 'include', 'then', 'fi',
  'done', 'esac', 'until', 'foreach', 'echo', 'local', 'declare', 'unset', 'shift', 'trap', 'set', 'source',
  'alias', 'export', 'eq', 'ne', 'gt', 'lt', 'ge', 'le', 'cmp',
  // SQL
  'select', 'insert', 'update', 'delete', 'create', 'alter', 'drop', 'table', 'index', 'view', 'join', 'left',
  'right', 'inner', 'outer', 'on', 'group', 'by', 'order', 'having', 'limit', 'offset', 'union', 'distinct',
  'values', 'into', 'set', 'where', 'and', 'or', 'as', 'asc', 'desc', 'primary', 'key', 'foreign', 'references',
]);

const TYPES = new Set([
  'String', 'Number', 'Boolean', 'Array', 'Object', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date',
  'Error', 'RegExp', 'JSON', 'Math', 'Symbol', 'BigInt', 'Infinity', 'NaN',
  'string', 'number', 'boolean', 'any', 'unknown', 'never', 'object', 'symbol', 'bigint',
  'int', 'float', 'double', 'char', 'byte', 'long', 'short', 'bool', 'usize', 'isize', 'u8', 'u16', 'u32', 'u64', 'i8', 'i16', 'i32', 'i64', 'f32', 'f64',
  'vec', 'Vec', 'Option', 'Result', 'Box', 'Rc', 'Arc', 'HashMap', 'List', 'Dict', 'Tuple',
]);

const TYPE_INTRODUCERS = new Set(['class', 'interface', 'new', 'extends', 'implements', 'type', 'struct', 'enum', 'trait', 'namespace', 'record', 'union', 'typedef']);

function genericLine(line, lang) {
  const py = lang === 'py';
  const shell = lang === 'sh';
  const ruby = lang === 'ruby';
  const php = lang === 'php';
  const sql = lang === 'sql';
  let out = '';
  let i = 0;
  let expectType = false;
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if ((m = /^\s+/.exec(rest))) {
      out += escHtml(m[0]);
      i += m[0].length;
      continue;
    }
    if (sql && rest.startsWith('--')) {
      out += span('comment', rest);
      break;
    }
    if ((py || shell || ruby) && rest.startsWith('#')) {
      out += span('comment', rest);
      break;
    }
    if (php && rest.startsWith('#')) {
      out += span('comment', rest);
      break;
    }
    if (!py && !shell && !ruby && rest.startsWith('//')) {
      out += span('comment', rest);
      break;
    }
    if (!py && !shell && !ruby && rest.startsWith('/*')) {
      const end = line.indexOf('*/', i + 2);
      const chunk = end < 0 ? rest : line.slice(i, end + 2);
      out += span('comment', chunk);
      i += chunk.length;
      continue;
    }
    if (!py && !shell && !ruby && rest.startsWith('*/')) {
      out += span('comment', '*/');
      i += 2;
      continue;
    }
    if (py && (rest.startsWith('"""') || rest.startsWith("'''"))) {
      const quote = rest.slice(0, 3);
      const end = line.indexOf(quote, i + 3);
      const chunk = end < 0 ? rest : line.slice(i, end + 3);
      out += span('string', chunk);
      i += chunk.length;
      continue;
    }
    const ch = rest[0];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = 1;
      while (j < rest.length) {
        if (rest[j] === '\\') j += 2;
        else if (rest[j] === ch) {
          j += 1;
          break;
        } else j += 1;
      }
      out += span('string', rest.slice(0, j));
      i += j;
      continue;
    }
    if ((m = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest))) {
      out += span('number', m[0]);
      i += m[0].length;
      continue;
    }
    if (shell && ch === '$' && (m = /^\$\{[^}]*\}|^\$[A-Za-z_]\w*|^\$[0-9@#?*!$-]/.exec(rest))) {
      out += span('variable', m[0]);
      i += m[0].length;
      continue;
    }
    if (php && ch === '$' && (m = /^\$[A-Za-z_]\w*/.exec(rest))) {
      out += span('variable', m[0]);
      i += m[0].length;
      continue;
    }
    if (ch === '@' && (m = /^@[\w.$-]+/.exec(rest))) {
      out += span('type', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
      const word = m[0];
      const after = rest.slice(word.length);
      const prev = i > 0 ? line[i - 1] : '';
      const lookup = sql ? word.toLowerCase() : word;
      let type = null;
      if (expectType) {
        type = 'type';
        expectType = false;
      } else if (prev === '.') type = 'property';
      else if (KEYWORDS.has(lookup)) {
        type = 'keyword';
        if (TYPE_INTRODUCERS.has(lookup)) expectType = true;
      } else if (TYPES.has(lookup)) type = 'type';
      else if (/^\s*\(/.test(after)) type = 'function';
      out += type ? span(type, word) : escHtml(word);
      i += word.length;
      continue;
    }
    if ((m = /^[{}()\[\];,.:?!=+\-*/%&|^~<>]+/.exec(rest))) {
      out += span('punctuation', m[0]);
      i += m[0].length;
      continue;
    }
    out += escHtml(rest[0]);
    i += 1;
  }
  return out;
}

function cssLine(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if (rest.startsWith('/*')) {
      const end = line.indexOf('*/', i + 2);
      const chunk = end < 0 ? rest : line.slice(i, end + 2);
      out += span('comment', chunk);
      i += chunk.length;
      continue;
    }
    if (rest.startsWith('*/')) {
      out += span('comment', '*/');
      i += 2;
      continue;
    }
    if ((m = /^\s+/.exec(rest))) {
      out += escHtml(m[0]);
      i += m[0].length;
      continue;
    }
    const ch = rest[0];
    if (ch === '"' || ch === "'") {
      let j = 1;
      while (j < rest.length) {
        if (rest[j] === '\\') j += 2;
        else if (rest[j] === ch) {
          j += 1;
          break;
        } else j += 1;
      }
      out += span('string', rest.slice(0, j));
      i += j;
      continue;
    }
    if ((m = /^#[0-9a-fA-F]{3,8}\b/.exec(rest))) {
      out += span('number', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^-?\d+(?:\.\d+)?(?:[a-z%]+)?/.exec(rest))) {
      out += span('number', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^@[A-Za-z-]+/.exec(rest))) {
      out += span('keyword', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^[A-Za-z_-][\w-]*/.exec(rest))) {
      const word = m[0];
      const after = rest.slice(word.length);
      const before = line.slice(0, i).trimEnd();
      let type = null;
      if (before.endsWith('.') || before.endsWith('#')) type = 'type';
      else if (/^\s*:/.test(after) && !before.endsWith(':')) type = 'property';
      else if (before.endsWith(':')) type = 'keyword';
      else if (/^\s*\(/.test(after)) type = 'function';
      else if (before === '' || /[>+~,]\s*$/.test(before) || /^\s*[>+~,]/.test(after)) type = 'tag';
      out += type ? span(type, word) : escHtml(word);
      i += word.length;
      continue;
    }
    if ((m = /^[{}()\[\];:,>+~.*#%!=|&^$]+/.exec(rest))) {
      out += span('punctuation', m[0]);
      i += m[0].length;
      continue;
    }
    out += escHtml(rest[0]);
    i += 1;
  }
  return out;
}

function tagHtml(text) {
  const m = /^(<\/?)([A-Za-z][\w:-]*)([\s\S]*?)(\/?>)$/.exec(text);
  if (!m) return escHtml(text);
  let out = span('punctuation', m[1]) + span('tag', m[2]);
  const rest = m[3];
  const re = /([A-Za-z_:][\w:.-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)?|(\s+)/g;
  let last = 0;
  let mm;
  while ((mm = re.exec(rest))) {
    if (mm.index > last) out += escHtml(rest.slice(last, mm.index));
    if (mm[4]) out += escHtml(mm[4]);
    else {
      out += span('attr', mm[1]);
      if (mm[2]) out += span('punctuation', mm[2]);
      if (mm[3]) out += span('string', mm[3]);
    }
    last = re.lastIndex;
  }
  out += escHtml(rest.slice(last));
  out += span('punctuation', m[4]);
  return out;
}

function markupLine(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      const chunk = end < 0 ? line.slice(i) : line.slice(i, end + 3);
      out += span('comment', chunk);
      i += chunk.length;
      continue;
    }
    if (line[i] === '<') {
      let j = i + 1;
      let quote = null;
      while (j < line.length) {
        const ch = line[j];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') {
          j += 1;
          break;
        }
        j += 1;
      }
      out += tagHtml(line.slice(i, j));
      i = j;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] !== '<') j += 1;
    out += escHtml(line.slice(i, j));
    i = j;
  }
  return out;
}

function jsonLine(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if ((m = /^\s+/.exec(rest))) {
      out += escHtml(m[0]);
      i += m[0].length;
      continue;
    }
    if (rest[0] === '"') {
      let j = 1;
      while (j < rest.length) {
        if (rest[j] === '\\') j += 2;
        else if (rest[j] === '"') {
          j += 1;
          break;
        } else j += 1;
      }
      const str = rest.slice(0, j);
      const after = rest.slice(j);
      out += span(/^\s*:/.test(after) ? 'property' : 'string', str);
      i += j;
      continue;
    }
    if ((m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest))) {
      out += span('number', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^(?:true|false|null)\b/.exec(rest))) {
      out += span('literal', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^[{}[\],:]+/.exec(rest))) {
      out += span('punctuation', m[0]);
      i += m[0].length;
      continue;
    }
    out += escHtml(rest[0]);
    i += 1;
  }
  return out;
}

function valueLine(value) {
  let out = '';
  let i = 0;
  while (i < value.length) {
    const rest = value.slice(i);
    let m;
    if (rest.startsWith('#')) {
      out += span('comment', rest);
      break;
    }
    if ((m = /^\s+/.exec(rest))) {
      out += escHtml(m[0]);
      i += m[0].length;
      continue;
    }
    if (rest[0] === '"' || rest[0] === "'") {
      let j = 1;
      while (j < rest.length) {
        if (rest[j] === '\\') j += 2;
        else if (rest[j] === rest[0]) {
          j += 1;
          break;
        } else j += 1;
      }
      out += span('string', rest.slice(0, j));
      i += j;
      continue;
    }
    if ((m = /^(?:true|false|null|yes|no|on|off)\b/i.exec(rest))) {
      out += span('literal', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^-?\d+(?:\.\d+)?/.exec(rest))) {
      out += span('number', m[0]);
      i += m[0].length;
      continue;
    }
    if ((m = /^[{}[\],:&*!|>-]+/.exec(rest))) {
      out += span('punctuation', m[0]);
      i += m[0].length;
      continue;
    }
    out += escHtml(rest[0]);
    i += 1;
  }
  return out;
}

function yamlLine(line) {
  const m = /^(\s*(?:-\s+)?)([A-Za-z0-9_.$/\-]+)(\s*:)(\s*)(.*)$/.exec(line);
  if (m) return escHtml(m[1]) + span('property', m[2]) + span('punctuation', m[3]) + escHtml(m[4]) + valueLine(m[5]);
  return valueLine(line);
}

function tomlLine(line) {
  const section = /^(\s*)(\[\[?)([^\]]+)(\]\]?)(.*)$/.exec(line);
  if (section) {
    return escHtml(section[1]) + span('punctuation', section[2]) + span('type', section[3]) + span('punctuation', section[4]) + valueLine(section[5]);
  }
  const pair = /^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/.exec(line);
  if (pair) return escHtml(pair[1]) + span('property', pair[2]) + span('punctuation', pair[3]) + valueLine(pair[4]);
  return valueLine(line);
}

function markdownInline(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        out += span('string', text.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    if (text[i] === '[') {
      const m = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (m) {
        out += span('punctuation', '[') + span('link', m[1]) + span('punctuation', '](') + span('string', m[2]) + span('punctuation', ')');
        i += m[0].length;
        continue;
      }
    }
    let j = i + 1;
    while (j < text.length && text[j] !== '`' && text[j] !== '[') j += 1;
    out += escHtml(text.slice(i, j));
    i = j;
  }
  return out;
}

function markdownLine(line) {
  const heading = /^(#{1,6})(\s+)(.*)$/.exec(line);
  if (heading) return span('punctuation', heading[1]) + escHtml(heading[2]) + span('heading', heading[3]);
  const fence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
  if (fence) return escHtml(fence[1]) + span('punctuation', fence[2]) + span('string', fence[3]);
  const quote = /^(\s*)(>+)(\s?)(.*)$/.exec(line);
  if (quote) return escHtml(quote[1]) + span('punctuation', quote[2]) + escHtml(quote[3]) + markdownInline(quote[4]);
  const list = /^(\s*)([-*+]|\d+\.)(\s+)(.*)$/.exec(line);
  if (list) return escHtml(list[1]) + span('punctuation', list[2]) + escHtml(list[3]) + markdownInline(list[4]);
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return span('punctuation', line);
  return markdownInline(line);
}

const EXTENSIONS = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx', mts: 'ts', cts: 'ts',
  json: 'json', jsonc: 'json', json5: 'json',
  css: 'css', scss: 'scss', sass: 'scss', less: 'css',
  html: 'html', htm: 'html', xhtml: 'html', xml: 'xml', svg: 'svg', vue: 'vue',
  md: 'md', markdown: 'md', mdx: 'md', rst: 'plain',
  py: 'py', pyw: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'plain', conf: 'plain', cfg: 'plain',
  rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', php: 'php', rb: 'ruby', sql: 'sql',
  txt: 'plain', log: 'plain', csv: 'plain', tsv: 'plain', env: 'plain',
};

const BASENAMES = {
  dockerfile: 'sh', makefile: 'sh', gnumakefile: 'sh', procfile: 'sh', '.bashrc': 'sh', '.zshrc': 'sh',
  'package.json': 'json', 'package-lock.json': 'json', 'tsconfig.json': 'json', 'jsconfig.json': 'json',
  'composer.json': 'json', 'manifest.json': 'json', 'cargo.toml': 'toml', 'go.mod': 'plain',
  '.gitignore': 'plain', '.gitattributes': 'plain', '.npmrc': 'plain', '.editorconfig': 'plain', '.env': 'plain',
  gemfile: 'ruby', rakefile: 'ruby', license: 'plain', readme: 'md', notice: 'plain', 'cmakelists.txt': 'plain',
};

const LANG_ALIASES = {
  javascript: 'js', typescript: 'ts', python: 'py', bash: 'sh', shell: 'sh', markdown: 'md',
  jsonc: 'json', html: 'html', xml: 'xml', plaintext: 'plain', text: 'plain',
};

export function detectLanguage(pathOrName) {
  const value = String(pathOrName ?? '').replace(/\\/g, '/');
  const base = value.split('/').pop() ?? '';
  const lower = base.toLowerCase();
  if (BASENAMES[lower]) return BASENAMES[lower];
  const index = lower.lastIndexOf('.');
  if (index <= 0) return 'plain';
  return EXTENSIONS[lower.slice(index + 1)] ?? 'plain';
}

export function highlightLine(line, language = 'plain') {
  const text = String(line ?? '');
  if (!text) return '';
  const lang = LANG_ALIASES[language] ?? language;
  switch (lang) {
    case 'md': return markdownLine(text);
    case 'html': case 'xml': case 'svg': case 'vue': return markupLine(text);
    case 'json': return jsonLine(text);
    case 'css': case 'scss': return cssLine(text);
    case 'yaml': return yamlLine(text);
    case 'toml': return tomlLine(text);
    case 'plain': return escHtml(text);
    default: return genericLine(text, lang);
  }
}
