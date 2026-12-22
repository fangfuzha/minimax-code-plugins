# Context7

通过 Context7 查询库与框架的**当前版本**文档、升级指南和源码，让回答基于官方文档而不是记忆或搜索结果。

## 包含的能力

- `context7` MCP 服务（`https://mcp.context7.com/mcp/oauth`，HTTP / streamable-http，需 OAuth 登录）
  - 基础工具：`resolve-library-id`、`query-docs`
  - 升级工具：`get-upgrade-guide`
  - 实验性源码工具：`grep-code`、`glob-code`、`read-code`、`find-symbol`
  - 反馈工具：`submit-docs-feedback`
- `context7` Skill：解析 → 查询 → 升级指南 → 源码定位 → 作答的完整流程；主文件保持精简，实验性工具与认证的详细说明拆到 `skills/context7/references/experimental-tools.md` 与 `skills/context7/references/authentication.md`。

## 典型提问

```text
Next.js 15 的 middleware 里怎么读 cookie？
React 19 的 use hook 现在稳定了吗？官方迁移说明是什么？
从 zod v3 升到 v4 有哪些破坏性变更？
```

预期结果：Agent 先通过 Context7 解析库、查询聚焦问题，再用返回的文档作答，并说明文档未覆盖的部分。

## 认证

端点 `https://mcp.context7.com/mcp/oauth` 走 OAuth 2.1 授权码 + PKCE 流程，插件不含任何凭据，也不会要求用户在对话里粘贴 token。

1. 打开 MiniMax Code 的 MCP 设置，找到 `context7` 条目并启动授权动作；
2. 在浏览器中登录 Context7；
3. 重新连接服务后重试调用。

若客户端没有为插件服务提供授权入口，可在全局 MCP 设置里手动添加 URL `https://mcp.context7.com/mcp/oauth` 完成登录。

## 实验性工具

源码类实验性工具（`grep-code`、`glob-code`、`read-code`、`find-symbol`）是否下发由 Context7 服务端决定：已登录的客户端可在 Dashboard 的 Settings → MCP Tools 中逐个开启；也可以在 URL 后加 `?experimental=1` 一次性开启。工具不可见时，插件仍可用基础工具与 `get-upgrade-guide`，Skill 会如实说明。

## 数据与网络

- `mcp.context7.com` — Context7 MCP 服务端，查询只发送库标识与问题文本；
- `clerk.context7.com` — Context7 授权服务器，用于 OAuth 登录与令牌刷新；
- 本插件无遥测、无分析、不携带凭据。

## 许可

MIT，见 [LICENSE](LICENSE)。
