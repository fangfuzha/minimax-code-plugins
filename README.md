# minimax-code-plugins

三个可以直接导入 MiniMax Code 的插件包：**Context7**、**DeepWiki** 与 **AI 额度看板**。
其中 Context7 与 DeepWiki 各包含一个 MCP 服务和一个引导 Agent 使用该 MCP 的 Skill；AI 额度看板是 Mini App 形式（无 MCP、无 Skill）。

| 插件 | MCP | Skill | 作用 |
|---|---|---|---|
| [Context7](plugins/context7) | `https://mcp.context7.com/mcp/oauth`（streamable-http，需 OAuth 登录） | `context7` | 查库/框架的当前版本文档、升级指南与源码 |
| [DeepWiki](plugins/deepwiki) | `https://mcp.deepwiki.com/mcp`（streamable-http，无需凭据） | `deepwiki` | 读公开 GitHub 仓库的 Wiki 结构与内容，并对其提问 |
| [AI 额度看板](plugins/ai-quota-dashboard) | —（Mini App） | —（Mini App） | 集中展示 8 家 AI 服务商的额度与用量，可在页面内配置 API Key |

## 从仓库导入（推荐）

MiniMax Code 支持从公开 Git 仓库导入插件包（插件市场 →「创建」→「插件」→「从 Git 仓库导入」，可识别 Agent Plugins 1.0、MiniMax Plugin 与其他兼容格式）。

1. 打开插件市场 →「创建」→「插件」→「从 Git 仓库导入」。
2. 粘贴下面任意一条**插件子目录**地址（不要粘贴整个仓库根目录）：

   - Context7：`https://github.com/fangfuzha/minimax-code-plugins/tree/main/plugins/context7`
   - DeepWiki：`https://github.com/fangfuzha/minimax-code-plugins/tree/main/plugins/deepwiki`
   - AI 额度看板：`https://github.com/fangfuzha/minimax-code-plugins/tree/main/plugins/ai-quota-dashboard`

3. 点「预览」，核对包名、版本与来源目录，点「导入」。

导入不需要构建步骤、不安装依赖，导入完成后在插件管理里确认已启用即可，无需重启 MiniMax Code。

一次导入只能装一个插件包，所以三个插件各导一次。

## 手动安装

把整个插件目录（含隐藏的 `.minimax-plugin`）复制到数据目录的 `plugins/` 下，目录名就是插件名：

```text
~/.minimax/plugins/context7/               # macOS / Linux
%USERPROFILE%\.minimax\plugins\context7\   # Windows
```

复制后重启 MiniMax Code，插件会被识别并默认启用。

## Context7 的 OAuth 登录

Context7 端点走 OAuth 2.1 授权码 + PKCE，插件包里没有任何凭据。

1. 打开 MCP 设置，找到 `context7` 条目，启动授权动作；
2. 在浏览器中登录 Context7；
3. 重新连接该服务后重试调用。

若客户端没有为插件提供的服务提供授权入口，可在全局 MCP 设置中手动添加 URL `https://mcp.context7.com/mcp/oauth` 完成登录。

Context7 的实验性工具（`get-upgrade-guide`、`submit-docs-feedback`、`grep-code`、`glob-code`、`read-code`、`find-symbol`）由服务端决定是否下发，插件不做干预；登录后一般直接可见，不可见时可在 Dashboard 的 Settings → MCP Tools 中逐个打开。

## 仓库结构

```text
plugins/
  context7/
    .minimax-plugin/plugin.json   # 插件清单
    context7.mcp.json             # MCP 连接
    skills/context7/SKILL.md      # 使用流程
    icon.png, icon-dark.png, README.md, LICENSE
  deepwiki/
    .minimax-plugin/plugin.json
    deepwiki.mcp.json
    skills/deepwiki/SKILL.md
    icon.png, icon-dark.png, README.md, LICENSE
  ai-quota-dashboard/
    .minimax-plugin/plugin.json
    package.json                  # mcode 包声明（mcode.miniApp）
    miniapp/miniapp.json          # Mini App 运行时配置
    miniapp/client/index.html     # 看板页面
    miniapp/node/server.mjs       # Node 服务
    icon.png, icon-dark.png, README.md, LICENSE
scripts/
  validate.mjs                    # 校验全部插件包
```

## 本地校验

```bash
node scripts/validate.mjs
```

临时文件（如 `.shots/`、`.tmp*/`、`tmp/`、`.split-check/`、`.verify-tmp/`、`*.tmp`、`*.bak`）已在 `.gitignore` 中忽略，不要提交到仓库。

## 许可

MIT，见 [LICENSE](LICENSE)。
