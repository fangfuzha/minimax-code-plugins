// 远程仓库地址归一化：只产出可安全打开的 https URL，不泄露凭据。
const SCHEME_RE = /^(https?|ssh|git):\/\//i;
const SCP_RE = /^(?:[^@\/\s]+@)?([^:\/\s]+):(.+)$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

function stripGitSuffix(path) {
  let p = String(path || '').replace(/\/+$/, '');
  if (p.toLowerCase().endsWith('.git')) p = p.slice(0, -4);
  return p.replace(/\/+$/, '');
}

function cleanPath(rawPath) {
  const stripped = stripGitSuffix(rawPath);
  const segments = stripped.split('/').filter((s) => s && s !== '.' && s !== '..');
  return segments.length ? '/' + segments.join('/') : '';
}

function isValidHost(host) {
  if (!host) return false;
  const lower = host.toLowerCase();
  if (lower === 'localhost') return true;
  // Must contain a dot (domain) or be localhost; reject single-letter drive-like tokens.
  if (!lower.includes('.')) return false;
  // basic sanity: letters/digits/hyphen/dots
  return /^[a-z0-9.-]+$/.test(lower);
}

function isDefaultPort(protocol, port) {
  if (!port) return true;
  const p = String(port);
  if (protocol === 'https:' && p === '443') return true;
  if (protocol === 'http:' && p === '80') return true;
  return false;
}

export function normalizeRemoteUrl(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  if (WINDOWS_DRIVE_RE.test(value)) return null;
  if (/^[a-zA-Z]+:/.test(value) && !SCHEME_RE.test(value) && !SCP_RE.test(value)) {
    // file:, ext::, etc.
    return null;
  }
  // Reject obvious local paths
  if (value.startsWith('/') || value.startsWith('\\') || value.startsWith('.')) return null;

  let host = '';
  let port = '';
  let path = '';
  let protocol = '';

  if (SCHEME_RE.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    protocol = url.protocol.toLowerCase();
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(protocol)) return null;
    host = (url.hostname || '').toLowerCase();
    port = url.port || '';
    // Reject if username/password present? we just ignore them (never carry into output)
    path = url.pathname || '';
  } else if (SCP_RE.test(value)) {
    const m = value.match(SCP_RE);
    if (!m) return null;
    host = (m[1] || '').toLowerCase();
    // SCP syntax: host:path (no port). Reject if host looks like a drive letter.
    if (/^[a-zA-Z]$/.test(host)) return null;
    path = '/' + m[2].replace(/^\/+/, '');
    protocol = 'scp:';
  } else {
    return null;
  }

  if (!isValidHost(host)) return null;
  const clean = cleanPath(path);
  if (!clean) return null;

  let portPart = '';
  if (protocol === 'http:' || protocol === 'https:') {
    if (port && !isDefaultPort(protocol, port)) portPart = ':' + port;
  }
  // ssh/git/scp: never keep port

  const out = 'https://' + host + portPart + clean;
  if (!out.startsWith('https://')) return null;
  // Final sanity: no credentials sneaking in
  try {
    const u = new URL(out);
    if (u.username || u.password) return null;
  } catch {
    return null;
  }
  return out;
}

export function remoteWebUrl(remotes) {
  const list = Array.isArray(remotes) ? remotes : [];
  const origin = list.find((r) => r && r.name === 'origin');
  const ordered = origin ? [origin, ...list.filter((r) => r !== origin)] : list;
  for (const item of ordered) {
    if (!item || typeof item !== 'object') continue;
    const raw = item.fetchUrl || item.pushUrl || '';
    const url = normalizeRemoteUrl(raw);
    if (url) return url;
  }
  return null;
}
