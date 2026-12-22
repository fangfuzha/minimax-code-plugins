# Context7 认证

服务端点是 Context7 的 OAuth 保护端点 `https://mcp.context7.com/mcp/oauth`。未登录时第一次调用会返回 `401 Unauthorized`，客户端会走 OAuth 2.1 授权码 + PKCE 流程，由用户在浏览器完成登录，插件本身不含任何凭据。

## 登录步骤

1. 打开 MiniMax Code 的 MCP 设置，找到 `context7` 条目，启动授权动作。
2. 在弹出的浏览器里登录 Context7。
3. 重新连接该服务，然后重试调用。

若客户端没有为插件提供的服务提供授权入口，可在全局 MCP 设置里手动添加 URL `https://mcp.context7.com/mcp/oauth` 并完成登录。

**不要**让用户把 token 粘到对话里。

调用返回 `401` 或授权错误时，先完成登录，再重复同一个 Context7 调用；不要因为认证失败就改用 WebSearch 或 WebFetch。
