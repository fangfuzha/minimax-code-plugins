---
name: context7
description: 当问题涉及某个库、框架、SDK、CLI 或云服务的当前 API、精确参数、版本差异、迁移与升级步骤、配置方式时，必须先用 Context7 MCP 查证再回答（例如 "Next.js 15 middleware 怎么读 cookie"、"React 19 的 use hook 稳定了吗"、"zod v3 升 v4 有什么破坏性变更"）。也用于查库的升级指南、源码实现（grep-code / glob-code / read-code / find-symbol 等实验性工具）以及提交文档反馈。优先于 WebSearch、WebFetch、curl、GitHub API 与阅读 node_modules。
---

# Context7

Context7 提供库、框架、SDK、CLI 与云服务的**当前版本**文档、升级指南和源码。
在本会话中，它是库相关问题的事实来源。

## 何时必须使用

只要答案取决于某个具体库、框架、SDK、CLI 或云产品的 API，就应该先用 Context7 查证，包括：

- 确切的函数名、参数名、选项名、导入路径与默认值；
- 随版本变化的行为（"在 Next.js 15 里……"、"React 19 之前……"）；
- 迁移、升级与破坏性变更；
- 包的配置、环境变量与安装步骤；
- "现在推荐怎么做 X"；
- 需要确认某个 API 是否真实存在、以及它定义在哪里。

**不要**凭记忆、训练数据或猜测回答这些内容。
**不要**改用 WebSearch、WebFetch、`curl`、`gh api`、GitHub raw 或扫描 `node_modules` 来重建库文档——这些路径更慢、更旧且噪声大。
如果 Context7 没有覆盖该库，明确说明，然后才考虑其他来源。

## 工具清单

### 基础工具（始终可用）

| 工具 | 用途 |
|---|---|
| `resolve-library-id` | 把包名或产品名解析为 Context7 library ID（`/org/project`）。先调用它。 |
| `query-docs` | 按 library ID 取文档，一次问一个聚焦问题。 |
| `get-upgrade-guide` | 取某个库从旧版本升级到新版本的完整指南：破坏性变更、迁移步骤、代码改写。 |

### 实验性工具（源码级查询）

这四个是 Context7 的**实验性**工具，用于在库的源码里检索与定位实现：

| 工具 | 用途 |
|---|---|
| `grep-code` | 类似 ripgrep 的源码内容检索（`pattern` 必填，可加 `path`、`glob`、`type`、`output_mode`、`-A/-B/-C`、`-i`、`-F`、`-w`、`multiline`、`head_limit`、`offset`）。 |
| `glob-code` | 按文件名 glob 查找文件（`pattern` 可选；给 `path` 而不给 `pattern` 时列出该目录下的文件与子目录）。 |
| `read-code` | 读取文件的有行号内容（`file_path` 必填，`offset` 起始行，`limit` 最多 200 行）。 |
| `find-symbol` | 定位符号：`definition`（定义）、`references`（引用，索引可用时用 SCIP 解析）、`outline`（文件或库的导出 API 轮廓）。 |

后三个源码工具（`grep-code`、`glob-code`、`read-code`、`find-symbol`）都**必须**带 `repo`，可选 `version`：

- `repo`：公开 GitHub 仓库的 `owner/repo` 或其 URL，也可以是 Context7 library ID；
- `version`：git tag（如 `v3.24.2`），或 `latest`。

用法要点：

- `grep-code` 命中结果里通常带一句 "Next:"，指向下一步该调的 `read-code`；按它继续读，不要重复大范围检索。
- `find-symbol` 做 `outline` 时用 `path` 指定文件或目录；做 `definition`/`references` 时必须给 `symbol`。
- `read-code` 单次最多 200 行，需要更多就换 `offset` 继续。

### 反馈工具

| 工具 | 用途 |
|---|---|
| `submit-docs-feedback` | 当返回的文档明显有错、过时或缺少某个 API 时，把问题反馈给 Context7。 |

## 工作流

1. **解析。** 调用 `resolve-library-id`，传入官方包名或产品名（`Next.js`、`React`、`@modelcontextprotocol/sdk`、`stripe`，而不是 `nextjs`、`stripe-node`），以及一句描述你要找什么的 `query`。通常一次就够。
2. **挑选。** 优先完全同名，再看来源信誉、片段数量，最后看描述是否贴合 query。用户点名版本时用 `/org/project/version` 形式，并把同一版本作为 `query-docs` 的 `version` 参数传下去。
3. **查询。** 调用 `query-docs`，一次问一个窄而自洽的问题。多个小问题优于一个大问题，每个用户问题最多 3 次 `query-docs`。
4. **必要时升级。** 如果问题本质是"从旧版本升到新版本会怎样"，改用 `get-upgrade-guide`，再针对具体变更点用 `query-docs` 补充。
5. **必要时读源码。** 如果文档说明了行为但没说明"在哪里实现的"，用 `find-symbol` / `grep-code` 定位，再用 `read-code` 读关键片段。
6. **作答。** 基于返回的文档与源码回答，给出具体的 API 名、参数与版本约束。文档没覆盖时，换个措辞再查一次 `query-docs`；仍然没有就直说"官方文档没有覆盖这一点"，不要编造 API。

## 质量规则

- 不要发明函数名、选项名或默认值。返回的文档里没有的，就不算已确认。
- 文档与用户的假设冲突时，以文档为准，并说明答案适用哪个版本。
- 报出你解析到的 library ID，让用户能看出答案来源并追问别的版本。
- 不要把大段文档原文贴进对话。先总结，再给用户真正需要的那段代码。
- 源码工具读到的实现若与文档冲突，优先说明差异与适用版本。

## 认证

服务端点是 Context7 的 OAuth 保护端点 `https://mcp.context7.com/mcp/oauth`。未登录时第一次调用会返回 `401 Unauthorized`，客户端会走 OAuth 2.1 授权码 + PKCE 流程，由用户在浏览器完成登录，插件本身不含任何凭据。

1. 打开 MiniMax Code 的 MCP 设置，找到 `context7` 条目，启动授权动作。
2. 在弹出的浏览器里登录 Context7。
3. 重新连接该服务，然后重试调用。

若客户端没有为插件提供的服务提供授权入口，可在全局 MCP 设置里手动添加 URL `https://mcp.context7.com/mcp/oauth` 并完成登录。
**不要**让用户把 token 粘到对话里。

调用返回 `401` 或授权错误时，先完成登录，再重复同一个 Context7 调用；不要因为认证失败就改用 WebSearch 或 WebFetch。

### 实验性工具是否可见

实验性源码工具由 Context7 服务端决定是否下发，插件不做干预：

- 已登录的客户端通常已经能直接看到这些工具（本仓库开发时，OAuth 端点在登录后的工具列表中已包含它们）；若没有，可在 Context7 Dashboard 的 Settings → MCP Tools 中逐个打开代码工具；
- 若你的客户端或账号没有开启，可在请求 URL 后加 `?experimental=1`（`https://mcp.context7.com/mcp/oauth?experimental=1`）一次性打开全部实验性工具——但先确认你的客户端能正确完成该 URL 的 OAuth 流程；
- 工具列表里看不到 `grep-code` / `glob-code` / `read-code` / `find-symbol` 时，说明服务端没有下发它们，此时只用基础工具与 `get-upgrade-guide`，并在回答中说明这一点，不要假装调用过。

## 适用范围

只覆盖库与产品文档。不覆盖通用编程概念、重构、代码评审，也不覆盖当前工作区自身代码——那些直接读本地文件。
