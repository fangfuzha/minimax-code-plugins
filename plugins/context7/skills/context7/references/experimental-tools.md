# Context7 实验性工具

Context7 的实验性工具默认不一定下发，是否可见由服务端决定。

## 升级与反馈工具

| 工具 | 用途 |
|---|---|
| `get-upgrade-guide` | 取某个库从旧版本升级到新版本的完整指南：破坏性变更、迁移步骤、代码改写。 |
| `submit-docs-feedback` | 当返回的文档明显有错、过时或缺少某个 API 时，把问题反馈给 Context7。 |

## 源码级查询

这四个实验性工具用于在库的源码里检索与定位实现：

| 工具 | 用途 |
|---|---|
| `grep-code` | 类似 ripgrep 的源码内容检索（`pattern` 必填，可加 `path`、`glob`、`type`、`output_mode`、`-A/-B/-C`、`-i`、`-F`、`-w`、`multiline`、`head_limit`、`offset`）。 |
| `glob-code` | 按文件名 glob 查找文件（`pattern` 可选；给 `path` 而不给 `pattern` 时列出该目录下的文件与子目录）。 |
| `read-code` | 读取文件的有行号内容（`file_path` 必填，`offset` 起始行，`limit` 最多 200 行）。 |
| `find-symbol` | 定位符号：`definition`（定义）、`references`（引用，索引可用时用 SCIP 解析）、`outline`（文件或库的导出 API 轮廓）。 |

这四个源码工具（`grep-code`、`glob-code`、`read-code`、`find-symbol`）都**必须**带 `repo`，可选 `version`：

- `repo`：公开 GitHub 仓库的 `owner/repo` 或其 URL，也可以是 Context7 library ID；
- `version`：git tag（如 `v3.24.2`），或 `latest`。

用法要点：

- `grep-code` 命中结果里通常带一句 "Next:"，指向下一步该调的 `read-code`；按它继续读，不要重复大范围检索。
- `find-symbol` 做 `outline` 时用 `path` 指定文件或目录；做 `definition`/`references` 时必须给 `symbol`。
- `read-code` 单次最多 200 行，需要更多就换 `offset` 继续。

## 何时使用

- 问题本质是"从旧版本升到新版本会怎样"时，改用 `get-upgrade-guide`，再针对具体变更点用 `query-docs` 补充。
- 文档说明了行为但没说明"在哪里实现的"时，用 `find-symbol` / `grep-code` 定位，再用 `read-code` 读关键片段。
- 源码工具读到的实现若与文档冲突，优先说明差异与适用版本。

## 可见性配置

实验性源码工具由 Context7 服务端决定是否下发，插件不做干预：

- 已登录的客户端通常能直接看到这些工具；若没有，可在 Context7 Dashboard 的 Settings → MCP Tools 中逐个打开；
- 若你的客户端或账号没有开启，可在请求 URL 后加 `?experimental=1`（`https://mcp.context7.com/mcp/oauth?experimental=1`）一次性打开全部实验性工具——但先确认你的客户端能正确完成该 URL 的 OAuth 流程；
- 工具列表里看不到这些实验性工具时，说明服务端没有下发它们，此时只用 `resolve-library-id` 与 `query-docs`，并在回答中说明这一点，不要假装调用过。
