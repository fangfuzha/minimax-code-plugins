import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

export function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

// 读取请求体并解析 JSON（空 body 视为 {}）；解析失败抛出 SyntaxError，由路由决定错误码
export async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// 把 URL 路径映射到静态根目录内的文件；非法路径返回 null
function resolveStaticPath(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return null;
  const segments = decoded.split('/').filter((segment) => segment && segment !== '.');
  if (!segments.length || segments.includes('..')) return null;
  const filePath = resolve(root, ...segments);
  if (filePath !== root && !filePath.startsWith(root + sep)) return null;
  return filePath;
}

// 静态资源：只允许 GET/HEAD，只服务 root 内白名单扩展名的普通文件
export async function serveStatic(request, response, url, root) {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD') return false;
  const filePath = resolveStaticPath(root, url.pathname);
  if (!filePath) return false;
  const contentType = MIME_TYPES[extname(filePath).toLowerCase()];
  if (!contentType) return false;
  let content;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    content = await readFile(filePath);
  } catch {
    return false;
  }
  response.writeHead(200, { 'content-type': contentType });
  response.end(method === 'HEAD' ? undefined : content);
  return true;
}
