import { serveStatic } from '../lib/http.mjs';

export function createDashboardRoute({ clientRoot, clientEntry }) {
  return async function handleDashboard(request, response, url) {
    // 页面入口
    if (request.method === 'GET' && url.pathname === '/dashboard') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(clientEntry);
      return true;
    }
    // 前端静态资源（styles/、js/、icons/ 等）
    return serveStatic(request, response, url, clientRoot);
  };
}
