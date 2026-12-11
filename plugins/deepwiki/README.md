# DeepWiki

通过 DeepWiki 阅读公开 GitHub 仓库的结构化文档与问答，快速建立陌生代码库的地图。

## 包含的能力

- `deepwiki` MCP 服务（`https://mcp.deepwiki.com/mcp`，HTTP / streamable-http，无需凭据）
  - `read_wiki_structure`：列出仓库的 Wiki 主题目录
  - `read_wiki_contents`：读取指定主题的完整文档
  - `ask_wiki_question`：基于该仓库的 Wiki 直接提问
- `deepwiki` Skill：先读结构、再读内容或提问、结论要能对应到具体主题的工作流。

## 典型提问

```text
React 这个仓库的渲染流程是怎么走的？
这个仓库的目录结构和核心模块有哪些？
vite 的插件机制在源码里怎么实现的？
```

预期结果：Agent 先列出 Wiki 主题，再读取或提问，把结论落到具体的架构、模块与文件位置上。

## 数据与网络

- `mcp.deepwiki.com` — DeepWiki MCP 服务端，查询只发送 `owner/repo` 与问题文本；
- 本插件无遥测、无分析、不携带凭据；DeepWiki 只索引公开仓库。

## 许可

Apache-2.0，见 [LICENSE](LICENSE)。
