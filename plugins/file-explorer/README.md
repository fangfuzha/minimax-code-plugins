# 文件浏览器

一个运行在 MiniMax Code 会话右侧栏的只读、实时的项目文件浏览器（Mini App，无 MCP、无 Skill）：以 VS Code / IntelliJ IDEA 的资源管理器为参照，浏览当前会话项目目录的文件树、预览文件内容（Markdown 默认渲染预览），并按文件名或内容搜索。**它只读取文件，不写入、不删除、不执行任何内容。**

## 功能

- **顶部概览**：项目名、只读徽标、实时连接状态徽标与刷新按钮。
- **文件树**：懒加载目录，目录优先并按自然顺序排序；默认隐藏 `.git`、`.DS_Store`、`Thumbs.db`，跳过符号链接；每个目录最多 1000 条，超出显示截断提示。带文件类型图标与完整的键盘树导航。资源管理器标题右侧的按钮会根据当前是否展开了文件夹，在「折叠全部」与「展开全部」之间自动切换：有可见的已展开文件夹时显示「折叠全部」，点击会取消进行中的展开并折叠所有文件夹（焦点移到首行）；全部折叠时显示「展开全部」，点击会逐级懒加载并递归展开所有文件夹（最多同时展开 200 个文件夹，超出时其余保持折叠并提示；树为空、加载中或根目录加载失败时按钮禁用）。窄屏单栏同样可用。目录加载采用有界并发（每批最多 6 个目录）；「展开全部」按固定间隔节流渐进渲染并最终再渲染一次，整树刷新仅在加载完成后渲染，不再每加载若干目录就重建整棵树。取消展开时最多等待当前在途的一批请求完成，之后不再发起请求、渲染、持久化或提示。可见树结构未变化时跳过整树 DOM 重建，保留现有 DOM、焦点与滚动位置。
- **文件预览**：
  - 文本与代码带行号，本地轻量语法高亮（JavaScript/TypeScript、JSON、CSS、HTML、Markdown、Python、Shell、YAML、Rust、Go、Java、C 系语言、SQL 等），可切换软换行、复制相对路径；
  - Markdown 文件（`.md`、`.markdown` 等）从文件树打开时默认以**渲染预览**显示，编辑器头部可在「预览 / 源码」之间切换；偏好保存为 `markdownView`（`preview` 或 `source`，默认 `preview`）；
  - 源码模式保留行号、轻量语法高亮、软换行、复制相对路径与截断提示；预览模式隐藏软换行按钮；
  - Markdown 渲染支持 ATX/Setext 标题、段落、硬换行、水平线、强调、粗体、删除线、行内代码、围栏代码块（按语言复用本地语法高亮，可横向滚动）、缩进代码块、引用（含嵌套）、无序/有序/嵌套列表、任务列表（只读样式标记，无输入控件）、GFM 表格（带对齐与横向滚动容器）、链接与图片、自动链接（`<https://…>` 与裸 URL）、基础引用式链接与标题锚点跳转；
  - Markdown 安全与只读：原始 HTML 全部转义为文本（不执行 `<script>` 等，行内与块级 HTML 均不会被解释）；外链仅允许 `http`/`https`（`target="_blank"`、`rel="noopener noreferrer"`，拒绝带凭据、危险协议与协议相对 URL），无效链接显示为纯文本；项目内相对链接（`./`、`../`、根相对 `/` 与 URL 编码）解析后在工作区内打开对应文件并拒绝越界；`#锚点` 滚动到文档内标题；外部图片不加载（显示为安全外链占位），项目内相对图片经现有 `/api/file` 读取并仅在返回图片类型时显示为 data URL（并发与数量受限，失败或超限显示替代文本）；无编辑、无写入、无外部网络请求；
  - 空文件、二进制与超大文件的状态提示，以及 1 MiB / 前 5000 行的截断与提示沿用文本预览的既有行为；
  - 图片（png/jpg/jpeg/gif/webp/bmp/ico/avif，最大 2 MiB）以 data URL 预览；
  - 二进制、过大、空文件与已删除文件有明确状态提示；
  - 文本预览上限 1 MiB 且最多前 5000 行，超出显示截断提示；
  - 性能：大代码文件在一次遍历中拼接全部行标记后一次性写入（单次 `innerHTML`），打开更快；不使用 `content-visibility: auto` 或离屏跳过，滚动与横向滚动条宽度计算保持准确；
  - 滚动条：Markdown 预览的代码块/表格与代码、文件树滚动容器按需懒注册自定义滚动条（仅在指针悬停、滚轮或滚动命中时创建），几何计算每帧最多一次；不为每个代码块预先初始化；
  - 页面中没有任何编辑控件。
- **搜索**：
  - 文件名模式：对相对路径做字面量匹配，默认忽略大小写；
  - 内容模式：在未忽略的文本文件中逐行字面量搜索，给出带行号的片段，点击跳到匹配行；从内容搜索结果点击 Markdown 文件的匹配行时，会以**源码模式**打开该文件并定位、高亮该行，但不覆盖已保存的预览偏好（直接重新打开文件时才使用保存的偏好）；可切换区分大小写；
  - 搜索跳过 `.git`、`node_modules`、`.next`、`dist`、`build`、`target`、`.venv`、`venv`、`__pycache__`、`.cache`、`.turbo`、`.parcel-cache`、`coverage`、`.DS_Store`、`Thumbs.db`、符号链接、二进制文件与大于 1 MiB 的文件；
  - 数量上限见「上限与降级」，超出显示截断提示；
  - 性能：服务端内容搜索采用有界并发文件读取（最多 6 个并发，遍历顺序、数量上限与截断规则不变）；文件名模式仅对名称匹配的条目读取元数据；输入去抖约 150ms；
  - 快捷键 Ctrl/Cmd+P（文件名搜索）与 Ctrl/Cmd+Shift+F（内容搜索）。
- **实时更新**：Node 端通过 SSE（`/api/events`）只推送 `ready` 与 `workspace-changed` 通知，不推送文件内容或绝对路径；`ready` 行为不变，`workspace-changed` 除时间戳外可携带可选的 `paths`（变更的相对路径，统一 `/` 分隔、去重后最多 64 个且每个不超过 512 字符）；轮询回退、路径不可知或超出上限时服务端省略 `paths`。页面约 180ms 去抖后，仅刷新受影响且已加载/已展开的父目录，同时（并发）刷新当前文件与当前搜索；`paths` 缺失、非法或溢出时自动全量刷新。Windows 上只读目录枚举可能因 NTFS 访问时间更新触发目录 `change` 事件，服务端会过滤这类目录变更事件以避免自触发刷新循环。若刷新进行中又有新变更，会合并并调度一次后续刷新（不丢弃）；重连与手动刷新执行全量刷新。刷新保留展开的目录、滚动位置与焦点（Markdown 的预览/源码模式、命中行高亮与滚动位置也保持不变）；递归监听忽略 `.git`、`node_modules`、`.next`、`.cache`、`.turbo`，递归监听不可用时退化为 4 秒轮询；断线按 1s → 2s → 5s → 10s 退避重连。
- **自适应与可达性**：≥760px 为双栏（左侧文件树、右侧编辑器）；<760px（右侧栏默认宽度）为单栏并带「返回」按钮。
  - **可调侧栏宽度**：≥760px 时资源管理器与编辑区之间有可拖动分隔条（`role="separator"`、`aria-orientation="vertical"`、`aria-controls="explorer-pane"`、`aria-valuemin`/`aria-valuemax`/`aria-valuenow`/`aria-valuetext`，可聚焦）；支持鼠标与触控指针拖动实时调整，悬停、聚焦或拖动时高亮强调线，拖动时保持编辑区最小宽度并避免文本选中；
  - 宽度范围：资源管理器最小 200px、偏好最大 600px，编辑区最小 360px，分隔条 6px；有效宽度按 `clamp(desired, 200, max(200, min(600, 主区域宽度 - 6 - 360)))` 夹取；没有保存宽度时默认为 `clamp(230px, 32%, 300px)`；
  - 键盘与恢复默认：方向键每次调整 16px（Shift 为 48px），Home 到最小、End 到最大，Enter/Space 或双击分隔条恢复默认宽度；窄屏（<760px）隐藏分隔条并采用单栏布局，但保留偏好；窗口缩放或断点变化时按当前宽度重新夹取，回到宽屏后恢复保存宽度并夹取；
  - Markdown 预览排版随宽度自适应，表格与代码块在各自的横向滚动容器内滚动；明暗主题跟随宿主，缺失时回退 `prefers-color-scheme`；中英文跟随宿主语言，回退浏览器语言；按需懒注册的自定义覆盖式滚动条；尊重 `prefers-reduced-motion`；提供 ARIA 语义与键盘操作。
- **视图状态**：视图偏好保存在浏览器 `localStorage`（键 `file-explorer.view.v1`），包括搜索词 `query`、搜索模式 `searchMode`、区分大小写 `caseSensitive`、软换行 `wrap`、Markdown 显示偏好 `markdownView`（`preview` | `source`，默认 `preview`）、侧栏宽度 `paneWidth`（数字或 `null`，`null` 表示默认宽度），以及展开的目录 `expanded` 与当前文件 `activePath`。

## 只读保证

- 插件只注册 **GET** 路由：`/api/workspace`、`/api/tree`、`/api/file`、`/api/search`、`/api/events`；其他方法一律返回 `405 method_not_allowed`。
- 不写文件系统、不执行 Shell 命令、不访问外部网络、没有第三方依赖、没有服务端持久化；唯一的持久化是浏览器端 `localStorage` 中的视图偏好。
- Markdown 渲染完全在浏览器端进行且只读：原始 HTML 一律转义为文本、不执行脚本；外部图片不加载；外链仅允许 `http`/`https`；页面无编辑、无写入、无任何外部网络请求。
- SSE（`/api/events`）仅推送 `ready` / `workspace-changed` 通知与可选的变更相对路径提示（最多 64 个、每个 ≤512 字符，不含文件内容或绝对路径），不提供写入或命令通道。
- 工作区路径只来自当前会话上下文，Node 端不接受客户端传入的工作区路径（见下一节）。
- 页面由 Node 端静态提供：`/` 或 `/dashboard` 带严格 CSP（不含 `unsafe-inline`），`/assets/**` 限定在 client 根目录内。

## 权限与数据流

- 清单声明 `permissions.session: ["read"]`（会话读取），首次使用时宿主会询问是否允许，可在插件详情中开启或关闭。
- 页面调用 `window.miniapp.session.get()` 获取当前会话的 `sessionId`；Node 端对**每个**请求都用 `context.session.get(sessionId)` 重新校验，并使用该会话的项目目录。Node 端从不接受客户端提供的工作区路径。
- 会话没有项目（默认工作区）时返回 `no_project`，没有工作区时返回 `no_workspace`，页面给出明确提示。
- 不请求任何外部网络服务，不保存凭据或用户数据；性能优化未新增权限或网络访问。
- 要求 MiniMax Code **3.1.20 及以上**（`miniapp.json` 的 `engines.mcode`）。

## 安装与打开

- **从插件仓库导入**：在插件市场「创建 → 插件 → 从 Git 仓库导入」粘贴 `https://github.com/fangfuzha/minimax-code-plugins/tree/main/plugins/file-explorer`。
- **手动安装**：把目录（含隐藏的 `.minimax-plugin`）复制到 `~/.minimax/plugins/file-explorer` 后重启 MiniMax Code。
- **打开**：在会话右侧面板的 `+` 入口或输入框 `@` 引用中打开「文件浏览器」。页面自动使用当前会话的项目目录。

## 上限与降级

| 项 | 上限 / 行为 |
| --- | --- |
| 目录条目 | 每个目录最多 1,000 条，超出显示截断提示 |
| 文本预览 | 1 MiB 或前 5,000 行（先到者截断并提示） |
| Markdown 渲染 | 沿用文本预览限制：1 MiB 或前 5,000 行（先到者截断并提示）；空文件、超大文件/二进制沿用既有状态提示 |
| Markdown 图片 | 项目内相对图片经 `/api/file` 读取并仅在返回图片类型时显示为 data URL（并发与数量受限）；外部图片不加载，显示为安全外链占位；失败或超限显示替代文本 |
| 图片预览 | 2 MiB（png/jpg/jpeg/gif/webp/bmp/ico/avif） |
| 侧栏宽度 | 资源管理器 200–600px、编辑区最小 360px、分隔条 6px；有效宽度受主区域宽度夹取；<760px 隐藏分隔条并采用单栏（保留偏好） |
| 内容搜索 | 最多 5,000 个文件 / 16 MiB / 4 秒；最多 100 个文件有结果、每文件 20 行、共 200 条匹配 |
| 搜索跳过 | 依赖目录与缓存目录（见「功能」）、`.DS_Store`、`Thumbs.db`、符号链接、二进制文件、大于 1 MiB 的文件 |
| 文件树默认隐藏 | `.git`、`.DS_Store`、`Thumbs.db`；符号链接不显示 |
| 展开全部 | 最多同时展开 200 个文件夹（与已展开目录共享上限）；超出时其余保持折叠并提示；空项目/加载失败时按钮禁用 |
| 实时更新 | SSE 不可用时 4 秒轮询；断线重连退避 1s → 2s → 5s → 10s；客户端约 180ms 去抖，刷新进行中到达的变更合并为一次后续刷新 |
| SSE 变更提示 | `paths` 可选，最多 64 个唯一相对路径（每个 ≤512 字符、`/` 分隔、非空且不含 `.`/`..`/控制字符）；缺失、非法、溢出或轮询回退时省略并触发全量刷新；不包含绝对路径或文件内容 |
| 目录并发加载 | 每批最多 6 个目录；展开全部仍最多 200 个文件夹；取消时最多在途一批完成，之后不再发起请求、渲染、持久化或提示 |
| 树渲染与滚动条 | 可见结构未变化时跳过整树 DOM 重建；代码行一次性写入（单次 `innerHTML`），不使用 `content-visibility: auto` 或离屏跳过，滚动与横向滚动条宽度计算保持准确；自定义滚动条按需（悬停/滚轮/滚动）懒注册，几何计算每帧最多一次 |
| 搜索并发 | 服务端内容搜索最多 6 个并发读取文件（遍历顺序、上限与截断规则不变）；文件名模式仅对名称匹配项读取元数据；输入去抖约 150ms |

## 本地验证

```bash
node scripts/validate.mjs
node --test plugins/file-explorer/tests/server.test.mjs
node --test plugins/file-explorer/tests/client.test.mjs
node scripts/release.mjs pack file-explorer   # 本地预打包（产物在 dist/，不入库）
```

## 目录结构

```text
plugins/file-explorer/
  .minimax-plugin/plugin.json   # 插件清单
  package.json                  # mcode.miniApp 声明
  miniapp/miniapp.json          # Mini App 清单（权限、engines、surface）
  miniapp/node/
    server.mjs                  # Node 入口：GET 路由、session 校验、静态资源、SSE
    lib/
      errors.mjs                # 错误码与统一错误响应
      paths.mjs                 # 工作区路径校验与相对路径解析
      files.mjs                 # 目录树、文件读取与图片类型
      search.mjs                # 文件名 / 内容搜索与忽略规则
      events.mjs                # SSE 中心与文件监听
  miniapp/client/
    index.html
    css/                        # tokens / base / layout / components / views
    js/                         # app / api / state / dom / format / highlight / markdown / refresh / splitter / i18n / icons / scrollbar
    js/refresh.js               # 纯函数：有界并发限制、SSE 变更路径解析/父目录计算
    js/views/                   # explorer / search / editor
  tests/server.test.mjs
  tests/client.test.mjs
  icon.png, icon-dark.png, README.md, LICENSE
```

## 许可

MIT，见 [LICENSE](LICENSE)。
