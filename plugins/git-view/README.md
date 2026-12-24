# git 视图（Git View）

一个运行在 MiniMax Code 会话右侧栏的只读、实时、图形化 Git 查看器（Mini App，无 MCP、无 Skill）：以 VS Code / IntelliJ IDEA 的 Git 面板为参照，用提交图谱、diff 视图、分支标签与储藏列表呈现当前项目仓库的信息。**它只读取 Git 信息，不执行任何 Git 修改操作。**

## 功能

- **顶部概览**：单行头部——仓库名后紧跟「只读」胶囊；右侧依次为 GitHub 图标（有可解析的远程仓库时显示；点击由 Node 服务通过宿主 `context.openExternal` 或系统协议处理器交给**系统默认浏览器**打开规范化后的 https 仓库地址，不在内置浏览器新开标签：支持 https/ssh/git/SCP 形式，剥离用户名/密码/token 并去掉 `.git`）、当前分支（或游离 HEAD / 未出生分支）、与上游的领先/落后、实时连接徽章与刷新按钮；合并/变基/拣选/回退/二分等仓库状态显示在标题区。变更与储藏数量显示在标签页上。
- **变更**：固定分成「暂存」「未暂存」两个分组（有变更时两组都显示，空组给出「没有暂存的更改」/「没有未暂存的更改」提示）；未暂存按冲突（U）→ 已修改（M 等）→ 未跟踪（?）排列，每行保留状态徽标（M 修改、A 新增、D 删除、R 重命名、C 复制、T 类型变更、U 冲突、? 未跟踪）、文件名与目录，重命名保留原路径提示。列表顶部可切换「列表 / 树形」（目录在前、按目录层级缩进并显示后代文件数，可逐目录展开/折叠，树形模式工具条提供「折叠全部 / 展开全部」一键按钮；选中/恢复选中文件时仅自动展开其祖先目录一次，之后可自由折叠，后台实时刷新不会强行回展开；模式与折叠状态持久化）。点击文件按真实来源（暂存 / 未暂存 / 未跟踪）查看 diff；详情头部单行显示文件名，右侧靠齐 git 状态（暂存 / 未暂存 / 未跟踪）与状态徽标，重命名时下方附原路径。未跟踪文件由 Node 合成 diff（不修改 index）；旧版保存的未跟踪/冲突选中项会按路径迁移到「未暂存」。
- **Diff 视图**：工具条的「统一 / 双栏」可随时切换并持久化，已展开的多个文件 diff（提交详情、储藏详情、变更详情）会同步就地重绘并保留滚动位置与焦点。统一视图对配对的删除/新增行做 token 级行内高亮（英文按词、中文按字、标点按符号，超长行回退前缀/后缀标记）；双栏视图左右等分可用宽度、行高对齐、长行在各自栏内自动换行（380px 侧栏下两栏同时可见、无需横向滚动），未配对行以占位格对齐，`\ No newline at end of file` 跨列表注。
- **图谱**：SVG 泳道提交图（分叉、合并、汇合、多根；由 Node 端按确定性泳道算法计算，分页时泳道连续）。支持范围切换（全部 / 当前分支 / 指定分支或标签）、提交信息搜索（忽略大小写的字面量匹配）与「加载更多」。提交详情包含主题、完整 hash（可复制）、作者/提交者、绝对与相对时间、父提交（可点击跳转）、合并徽标、正文、增删统计与文件列表；文件 diff 按需懒加载并缓存。合并提交按第一父提交展示差异。
- **分支**：本地分支（当前标记、上游、领先/落后、上游已删除）、远程分支与标签（轻量 / 注解）；点击任意分支或标签跳到图谱并限定到该引用，可一键清除范围。
- **储藏**：储藏列表（`stash@{n}`、说明、短 hash、相对时间）与详情多文件 diff（包含未跟踪文件；若当前 Git 不支持 `--include-untracked` 会自动降级重试）。
- **实时更新**：Node 端通过 SSE 推送「仓库有变化」通知（只推通知，不推数据）：监听 `.git` 与工作区变化并在无客户端时关闭监听；页面收到通知后去抖 400ms 只重新拉取当前视图与概览，保持已打开的提交/文件详情与已展开的 diff；页面隐藏时只记脏不请求，回到可见后补刷；刷新单飞并在尾部合并连续触发（连点刷新最多「当前一轮 + 尾随一轮」）；断线按 1s → 2s → 5s → 10s 退避重连，也可手动刷新。
- **性能**：Node 端对并发仓库查询做单飞合并（同一次查询只跑一遍、共享结果，结束后立即释放，不缓存权限），`resolveRepo` 成功结果缓存 30 秒（最多 64 条，失败不缓存），`readGitInfo` 用一次 `rev-parse` 合并取得仓库目录 / 裸仓库 / 公共目录，remote 配置路径直接由 gitDir / commonDir 推导（缺失或读取失败才回退命令），显著减少 Git 子进程与重复读取。前端用 `DocumentFragment` 批量挂载、缓存纯计算结果与行内 token 高亮（`WeakMap`，按 hunk 行数组复用），目录树折叠 / 展开与「折叠全部 / 展开全部」直接原地切换行的 `hidden` / 属性而不重建 DOM，离屏长列表使用 `content-visibility: auto` + `contain-intrinsic-size` 降低布局开销。
- **自适应与可达性**：右侧栏默认窄屏（< 740px）为单栏，列表与详情切换并带「返回」按钮；宽屏或弹出窗口（≥ 740px）左右并排列表与详情，**左侧列表栏可拖拽边界手动调宽**（范围 220–640px，详情至少保留 320px；分隔条可聚焦，←/→ 每次 16px、Shift 64px、Home/End 到最小/最大，双击复位 340px）。明暗主题跟随宿主 `prefers-color-scheme`；语义化标题、tablist 方向键 / Home / End、按钮与列表行均可键盘操作，加载 / 空 / 错误状态完整，`prefers-reduced-motion` 下关闭动效；无 emoji、无远程资源。
- **视图状态**：标签页、图谱范围与搜索词、选中项、分组/目录折叠状态、左侧栏宽度（`splitWidth`）、diff 显示方式（`diffLayout`：统一 / 双栏）、变更显示方式（`changesView`：列表 / 树形）保存在浏览器 `localStorage`（键 `git-view:v1`，并兼容读取旧键 `git-insight:v1`），页面隐藏或重载后恢复。

## 只读保证

- 所有 Git 读取接口都只注册 **GET** 路由；唯一的非 GET 动作是 `POST /api/open-remote`：仅按已校验会话对应的仓库 remote 推导出规范化的 https 地址并交给系统默认浏览器打开，**不接受任何客户端 URL 或请求体字段**，不执行 Git 写操作、不写仓库、不落盘。其他路径的非 GET 方法一律返回 `405 method_not_allowed`（`GET /api/open-remote` 同样 405，`Allow: POST`）。
- 所有 Git 调用都经过唯一包装器（`miniapp/node/lib/git.mjs`）：
  - 子命令白名单：`rev-parse`、`status`、`log`、`show`、`diff`、`diff-tree`、`for-each-ref`、`rev-list`、`cat-file`、`check-ref-format`，`stash` 仅允许 `list` 与 `show`；写操作（`commit`、`checkout`、`add`、`reset`、`gc`、`config`、`stash push/drop` 等）在代码层面无法执行；
  - 禁用危险选项（`--output`、`--ext-diff`、`--textconv`、`--no-index` 等）；
  - 固定全局参数：`--no-pager --no-optional-locks --literal-pathspecs -c core.quotepath=false -c core.fsmonitor=false -c log.showSignature=false -c color.ui=false`；
  - 子进程环境清除 `GIT_DIR`、`GIT_WORK_TREE`、`GIT_INDEX_FILE` 等变量，并设 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`，因此 `git status` 不会刷新或改写 index；
  - 无 shell（`shell: false`）；每条命令 15s 超时、输出有字节上限、并发最多 6 个；patch 类命令统一带 `--no-color --no-ext-diff --no-textconv --no-show-signature`。
- 插件不写仓库，也不写运行时数据目录；唯一的持久化是浏览器端 `localStorage` 中的视图偏好。
- 文件路径、提交 hash、引用名都经过校验；路径请求使用 `--` 分隔与字面量 pathspec（含 `[`、`*` 等字符的文件名不会被当成通配符）；读取未跟踪文件前用 realpath 确认位于仓库内。

## 权限与数据流

- 清单声明 `permissions.session: ["read"]`（会话读取），首次使用时宿主会询问是否允许，可在插件详情中逐项开启或关闭。
- 页面调用 `window.miniapp.session.get()` 获取当前会话的 `sessionId`；Node 端对**每个** `/api/*` 请求都用 `context.session.get(sessionId)` 重新校验，并从返回的 `workspaceDir` 解析 Git 顶层目录（`rev-parse --show-toplevel`，工作区是仓库子目录时会定位到所在仓库）。Node 端不接受客户端直接传入的目录路径。
- 不请求任何外部网络服务、没有第三方依赖、不保存用户名 / Token / 远程凭据；远程地址仅原样显示自 `.git/config`。
- 拒绝或无权限时，页面给出整页说明与「重试」；工作区不是 Git 仓库、会话无工作区、找不到 Git 时同样有明确提示。
- 要求 MiniMax Code **3.1.20 及以上**（`miniapp.json` 的 `engines.mcode`）。

## 安装与打开

- **从插件仓库导入**：在插件市场「创建 → 插件 → 从 Git 仓库导入」粘贴 `https://github.com/fangfuzha/minimax-code-plugins/tree/main/plugins/git-view`，或从本仓库 Release 下载 `git-view-<版本>.zip`。
- **手动安装**：把目录（含隐藏的 `.minimax-plugin`）复制到 `~/.minimax/plugins/git-view` 后重启 MiniMax Code。
- **打开**：在会话右侧面板的 `+` 入口或输入框 `@` 引用中打开「git 视图」。页面自动使用当前会话的项目目录。

## 上限与降级

| 项 | 上限 / 行为 |
| --- | --- |
| 工作区变更条目 | 最多解析 5,000 条，超出显示截断提示 |
| 提交图窗口 | 每页默认 120、可选 1–300；单次会话窗口 4,000 个提交 |
| 提交文件列表 | 最多 500 个文件（超出截断提示） |
| 提交 / 工作区 / 储藏 diff | 2MB 或 6,000 行（先到者截断并提示） |
| 未跟踪文件合成 diff | 512KB 或 4,000 行；二进制仅提示类型 |
| 二进制文件 | 不显示文本差异，只显示「二进制」徽标 |
| Git 命令 | 15s 超时（返回「Git 操作超时」），并发 6，失败带简短错误说明 |

## 本地验证

```bash
node scripts/validate.mjs
node --test plugins/git-view/tests/*.test.mjs
node scripts/release.mjs pack git-view   # 本地预打包（产物在 dist/，不入库）
```

- `tests/*.test.mjs` 共 **57 项**：后端 42 项（临时真实 Git 仓库 + 注入的 opener / spawn：各接口字段、泳道布局（线性/分叉合并/多根/汇合/分页一致）、`POST /api/open-remote`（成功返回规范化 URL 且剥离凭据、忽略客户端传入 URL、无远程 422、打开失败 502、方法 405）、`openExternal` 平台命令与 `ELECTRON_RUN_AS_NODE` 剔除、远程 URL 规范化 16 例、只读（除 open-remote 外的非 GET 405、白名单拒绝写命令、完整流程前后 `.git/index` 与 `HEAD` 字节不变且无 `index.lock`）、路径/hash/ref/会话校验、SSE `ready` 与工作区变化后的 `repo-changed`、`dispose()` 2 秒内完成且端口可重新绑定、空仓库与静态路由越界防护）；前端纯逻辑 15 项（行内 token diff 的配对、中文按字、超长行回退与拼接不变；目录树构建/排序/计数/折叠与祖先展开；`diffLayout`/`changesView` 持久化与非法值回退；`setCollapsed` 写入/清除折叠键并仅在变化时保存）。新增 13 项后端测试：`singleFlight` 共享 / 清理 / 同步抛错与 `identityKey`（6 项）；并发 overview+changes 单飞且 overview 仅 5 次 spawn、refs/stashes/stash/graph/commit/diff 单飞、`resolveRepo` 成功缓存 / 失败不缓存、`getRemotes` 已知 gitDir 零 spawn 与回退、`readGitInfo` 合并失败回退、真实 `git worktree add` 链接工作树正确性、HTTP 并发时每请求重新校验 session（7 项）。
- 页面已在无头 Edge 中按 380px/360px（右侧栏）与 1180px（宽屏 / 弹出窗口）、浅色与深色通过 23 项验收：单行头部与只读 / GitHub / 分支 / 同步 / 实时 / 刷新顺序、远程地址规范化与凭据剥离、暂存 / 未暂存两组（含同一文件同时暂存与未暂存、未跟踪、重命名、旧选中迁移）、宽屏左侧栏拖拽 / 键盘 / 夹紧 / 持久化、四个视图与提交文件 diff 懒加载、实时刷新保持展开 diff、权限被拒整页状态；另以真实点击通过 7 项：GitHub 图标只触发 `POST /api/open-remote`（200）、打开器收到规范化且无凭据的 URL、不新增内置浏览器标签页、页面留在 `/dashboard`、成功提示正常、控制台无报错与失败请求；后续 16 项通过：变更详情头部返回 / 文件名 / 未暂存 / M 同一行且徽标靠右无溢出、统一视图行内高亮（部分标记与配色）、双栏两列等分同时可见 / 行高对齐 / 无横向与页面溢出 / 切换持久化与重载恢复、提交详情两个文件 diff 同步切换双栏与切回、列表 / 树形切换（目录优先 / 嵌套 / 计数 / 缩进 / 折叠 / 选中祖先强制展开 / 重载持久化）、夹具暂存 diff 行内仅标 ` staged`、暗色双栏配色与无溢出；后续 11 项通过：树形工具条「折叠全部 / 展开全部」（380px 单行不溢出）、单目录折叠/展开（子树隐藏/恢复、箭头旋转、折叠键落盘）、折叠全部与重载保持、展开全部（含分组头）、选中嵌套文件后仍可折叠其祖先目录、后台实时刷新保持手动折叠状态、重载恢复选中时祖先自动展开一次且之后仍可折叠；本轮新增 17 项性能与功能回归（真实夹具仓库，380px 浅色，控制台报错与失败请求均为空）：大夹具 491 行加载与 `99+` 计数、74 目录 / 491 文件树形生成、单目录原地折叠（aria / hidden / 焦点 / DOM 节点身份 / 折叠键）、嵌套折叠保持、选中嵌套文件后可折叠祖先且详情与选中保留、详情头部单行靠右无溢出、重载恢复选中展开并高亮、恢复后仍可手动折叠、展开全部（491 文件可见）、折叠全部（仅根可见）、重载保持树形与全折叠、2004 行大 diff 行内高亮、双栏两列等分同时可见且无溢出、可见时 SSE 新增/删除自动刷新、隐藏页不发 overview/changes 请求、回到可见后补刷、连点刷新 3 次合并为 2 轮且同轮并发 2 条路径。
- 同一夹具仓库（503 条 status 记录、491 行变更列表、565 行树形行、2004 行 big.txt diff）上对比优化前安装副本与优化后版本的中位数：API `overview` 550.6→352ms、`changes` 409.3→164.7ms、`refs` 310.8→229.6ms、`graph` 377.1→259.2ms、并发 `overview+changes` 567.7→360.7ms、`overview+refs` 550.6→367.8ms、`overview+graph` 572.2→373.8ms；页面加载 1211→777ms、树形渲染 37.4→10.8ms、单目录折叠 17→0.1ms、展开 22.7→0.2ms、折叠全部 4→0.7ms、展开全部 26.5→0.4ms、打开 2004 行 big.txt diff 347→264ms、切换双栏 355.7→291.4ms、切回统一 129.7→64.2ms（绝对数值仅用于同机对比）。

## 目录结构

```text
plugins/git-view/
  .minimax-plugin/plugin.json   # 插件清单
  package.json                  # mcode.miniApp 声明
  miniapp/miniapp.json          # Mini App 清单（权限、engines、surface）
  miniapp/node/
    server.mjs                  # Node 入口：GET 路由、open-remote 动作、session 校验、静态资源、SSE
    lib/                        # git 包装器、单飞合并、仓库查询与缓存、提交/图谱、diff、泳道布局、SSE 中心、远程 URL 规范化与系统打开器
  miniapp/client/
    index.html
    styles.css                  # --mcode-* 语义变量、明暗主题、响应式与可达性
    js/                         # api / state / inline-diff / tree / format / icons / dom / graph / diff / ui / app
    js/views/                   # changes / graph / branches / stashes
  tests/                        # server / coalesce / perf / open-external / remote-url / client-logic 测试
  icon.png, icon-dark.png, README.md, LICENSE
```

## 许可

MIT，见 [LICENSE](LICENSE)。
