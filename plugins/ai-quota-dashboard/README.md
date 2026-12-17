# AI 额度看板

一个 Mini App 形式的 AI 额度看板：集中展示 MiniMax、OpenAI、Anthropic、DeepSeek、智谱、Kimi、豆包（火山引擎）、OpenCode 八家 AI 服务商的额度与用量，支持在页面内直接配置各家 API Key。

## 运行方式

本项目为 Mini App 包（`package.json` 中声明 `mcode.miniApp: ./miniapp/miniapp.json`）。

1. 通过 MiniMax Code 的 Mini App 机制加载本包（插件目录 `plugins/ai-quota-dashboard`，即包含 `package.json` 的目录），运行时按 `miniapp.json` 启动 Node 服务（`miniapp/node/server.mjs`），并打开 `/dashboard` 窗口。
2. Node 依赖：Node.js 18+（使用内置 fetch 与 node:http，无需安装任何外部依赖）。

## 填 Key 的位置和步骤

1. 打开看板页面后，点击某张服务商卡片右上角的「⚙️」齿轮图标，弹出该家的密钥设置模态窗口。
2. 在输入框中粘贴 API Key，点击「保存」。
3. 保存成功后页面自动刷新额度数据，模态内会显示「已配置」；点击「清除」可删除已保存的 Key。
4. 模态支持 Esc 键或点击遮罩关闭；每张卡片独立配置，互不影响。

Key 存储在运行时数据目录（`context.dataDir/config.json`），原子写入（临时文件 + rename），不会明文出现在页面接口里（`GET /api/config` 只返回「是否已配置」）。

## 卡片展示

- **紧凑布局**：卡片按自适应网格排列（每列最小约 250px、间距 12px），标题、徽章、三项指标与附注均采用紧凑字号与内边距，同一屏幕可展示更多服务商；每张卡片的「总额度 / 已用 / 剩余」三项指标以三列网格横向并排，进度条高 3px。
- **已配置优先**：卡片按配置状态排序展示——已配置且查询成功的「正常」卡片最前，其次是已配置但请求失败的「错误」卡片，未配置卡片排在最后；同状态内保持服务商原有顺序。排序仅影响展示顺序，不改变汇总栏统计与接口返回顺序。
- **附注单行**：卡片的信息附注（如重置时间与下一窗口重置）保持单行显示，内容超出卡片宽度时以省略号截断，悬停可通过 `title` 查看完整内容；错误提示附注不受单行限制，仍可换行完整展示错误信息。

## 设置

页面右上角「⚙ 设置」按钮打开设置面板（市场风格的分组卡片，弹层宽 440px、内容区可滚动），可配置三项外观 / 语言选项，默认全部「跟随宿主」，**点击即生效**（无保存 / 取消按钮）：

| 设置项 | 界面形式 | 可选值 | 默认 |
| --- | --- | --- | --- |
| 前景色 | 两列色板单选（8 项，含「自定义」） | 跟随宿主 / 系统蓝 `#0a84ff` / 紫色 `#bf5af2` / 粉色 `#ff375f` / 橙色 `#ff9f0a` / 绿色 `#30d158` / 石墨灰 `#8e8e93` / 自定义 `#rrggbb` | 跟随宿主 |
| 背景色 | 分段控件（4 项） | 跟随宿主 / 深色 `#0a0a0c` / 浅色 `#f2f2f7` / 自定义 `#rrggbb`（其他合法 hex 如旧的 `#1c1c1e`、`#ffffff` 也归入自定义） | 跟随宿主 |
| 语言 | 分段控件 | 跟随宿主 / 简体中文 / English | 跟随宿主 |

- **跟随宿主**：前景色取宿主页面 `prefers-color-scheme` 对应的 `--label`（强调色取 `--accent`），背景色与表面色取系统主题默认 `--bg` / `--surface` 等 token，语言按宿主 `navigator.language`（`zh` 开头用简体中文，否则 English）。
- **背景色作用范围**：选择非「跟随宿主」的背景色后，页面底色（`--bg`）以及卡片、汇总栏、设置卡片、弹层 / toast 等表面色（`--surface` / `--surface-2` / `--modal-bg` / `--toast-bg` / `--card-sheen` / `--hairline` / `--separator` / `--fill`）由该背景色派生，并按背景亮度自动走深色 / 浅色分支（同步设置该明暗下的默认文字色、分隔线与卡片高光，避免浅背景配白字）；前景色仍优先于背景色派生的默认文字色。「跟随宿主」时移除全部内联覆盖，恢复系统主题默认外观。
- **前景色作用范围**：选择前景色后，所有普通文字（标题、按钮、汇总与卡片指标、设置面板、模态、toast 等）统一使用该颜色，强调元素（进度条、主按钮、汇总 accent 数值、设置选中态与聚焦环）同步跟随；选择「跟随宿主」时移除内联覆盖，恢复默认配色。
- **自定义颜色**：前景色色板末尾与背景色分段控件末尾的「自定义」选项即取色入口：点击该选项不会立即改值，而是打开页面内自绘的圆角取色浮层（饱和度-明度方块 + 色相条 + `#rrggbb` 输入框，不依赖浏览器原生取色窗口）；浮层打开时以当前有效颜色（自定义值，或跟随宿主 / 预设对应的实际颜色）初始化，拖动实时预览，松手（`pointerup`）或提交十六进制输入时落盘为自定义 hex 并选中「自定义」；输入非法 hex 时标红且不应用，回车 / 失焦 / 关闭时回退到最近合法值。前景色「自定义」选项的圆形色块在选中自定义 hex 时显示该颜色，否则显示彩虹占位渐变。
- **即时保存**：选择色板 / 分段控件后立即应用并调用 `PUT /api/settings` 持久化；连续快速点击会串行合并保存，最后一次选择一定落盘；保存失败时回滚到最近一次服务端确认的设置并弹出错误 toast。
- **键盘与关闭**：每个单选组（前景色色板、背景色分段控件、语言分段控件）支持方向键与 Home/End 切换（roving tabindex），焦点落到颜色组的「自定义」时打开取色浮层，离开「自定义」到其他选项时关闭浮层并应用该选项；取色浮层内 SV 方块与色相条支持方向键微调（Shift+方向键步进更大），`Esc` 在浮层打开时只关闭浮层并把焦点还给对应的「自定义」选项；点击右上角关闭按钮、按 Esc（浮层未打开时）或点击遮罩关闭设置面板，关闭后焦点回到「⚙ 设置」按钮。

设置保存在运行时数据目录（`context.dataDir/settings.json`），只存外观与语言偏好，不包含任何 API Key（密钥仍在 `config.json`）。修改后立即生效，无需重启。

## 各家用的是哪个接口

| 服务商 | 接口 | 鉴权方式 | 返回内容 |
| --- | --- | --- | --- |
| MiniMax | GET `https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains` | Bearer Token | Coding Plan 剩余配额（注意 `current_interval_usage_count` 是**剩余**配额，已用 = 总额 - 剩余）、窗口起止时间 |
| OpenAI | GET `https://api.openai.com/v1/organization/costs` | 组织级 Bearer Key | 组织用量成本（`costs[]`：line_item / amount / currency） |
| Anthropic | GET `https://api.anthropic.com/v1/organizations/analytics/usage` | 组织级 Bearer Key | token 用量分析（total_tokens / output_tokens） |
| DeepSeek | GET `https://api.deepseek.com/user/balance` | Bearer Token | 账户余额（balance_infos：currency / total_balance / granted_balance / topped_up_balance） |
| 智谱 | GET `https://open.bigmodel.cn/api/monitor/usage/quota/limit` | **裸 apiKey**（不加 Bearer） | 配额限制（limits[]：CREDIT_LIMIT，含 number/currentValue/remaining/percentage/nextResetTime，按重置时间升序，前条目为 5 小时窗口） |
| Kimi | GET `https://api.moonshot.cn/v1/users/me/balance` | Bearer Token | 可用余额（code=0 成功，data.available_balance） |
| 豆包 | POST `https://ark.cn-beijing.volcengineapi.com/?Action=GetInferenceUsage&Version=2024-01-01` | Bearer Token（本实现采用火山引擎 API Key 方式；AccessKeyId+SecretAccessKey 签名方式需额外密钥，未支持） | token 消耗与请求数 |
| OpenCode | GET `https://opencode.ai/inference/go/v1/usage` | Bearer Token | Go 计划用量百分比（usage.rolling / weekly / monthly：status、percent、resetsAt），按月份窗口作为主展示，全部窗口随卡片附注展示 |

> **OpenCode 限制说明**：OpenCode 额度接口返回的是 **Go 套餐**的用量百分比（rolling / weekly / monthly 三个窗口的 status、percent、resetsAt），**不是 Zen/Console 账户余额**；官方目前没有公开的账户余额查询 API（DeepWiki/官方文档均确认；余额只能在 Console 的 Billing 页面人工查看）。因此本看板对 OpenCode 展示的是「已用百分比 / 剩余百分比」，不能当作账户余额解读。未订阅 Go 或 Key 无效时接口返回 401，卡片显示「错误」。

## OAuth 支持情况（查证结论）

对八家的官方文档逐一查证后，结论如下：

| 服务商 | 额度/用量接口是否支持 OAuth | 说明 |
| --- | --- | --- |
| MiniMax | 否 | 开放平台 API 使用 API Key（Bearer Token）鉴权，无公开 OAuth 授权流程 |
| OpenAI | 否（额度接口） | 组织级用量接口使用组织 API Key 鉴权；OAuth 仅面向 ChatGPT 登录类应用，且官方已弃用 implicit 流程，与额度查询无关 |
| Anthropic | 否（额度接口） | Claude Console 组织分析接口使用 Admin API Key（Bearer）鉴权；Anthropic 的 OAuth 仅用于 Claude 订阅的 CLI/IDE 场景，不开放给第三方用量查询 |
| DeepSeek | 否 | API Key（Bearer Token）鉴权，无 OAuth |
| 智谱 | 否 | 平台 API Key（部分接口裸 Key）鉴权，无 OAuth |
| Kimi（Moonshot） | 否 | API Key（Bearer Token）鉴权，无 OAuth |
| 豆包（火山引擎） | 否 | API Key 或 AK/SK 签名鉴权，无 OAuth |
| OpenCode | 否（额度接口） | Go 用量接口使用 API Key（Bearer）鉴权，无 OAuth 授权流程 |

因此本看板第一版全部走 API Key 配置（与「密钥只存运行时数据目录 config.json，不入库」的约定一致）。若后续某家开放了 OAuth（例如 OAuth 换 token 后仍以 Bearer 调用 API），可在 Node 侧新增 `/api/oauth/:provider` 回调路由：state 校验 + PKCE（如适用）→ code 换 token → token 原子写入 config.json，页面只触发跳转、不接触 token。

### 无密钥验证（mock）

1. 不配置任何 Key 启动看板：8 张卡片全部显示「未配置」，汇总栏显示 0/8，页面不报错。
2. 点击「刷新」：请求 `GET /api/quota`，每家的返回为 `{ provider, status: "unconfigured" }`。
3. 用 curl 验证接口（端口以实际运行时为准）：
   - `curl http://127.0.0.1:<port>/api/quota` → 返回 8 条 unconfigured。
   - `curl http://127.0.0.1:<port>/api/config` → 返回 providers 列表且全部 configured:false。
   - `curl -X POST http://127.0.0.1:<port>/api/config -H "content-type: application/json" -d '{"provider":"minimax","apiKey":"test-key"}'` → saved:true。
   - `curl http://127.0.0.1:<port>/api/config` → minimax 变为 configured:true。
   - `curl -X DELETE http://127.0.0.1:<port>/api/config/minimax` → deleted:true，回到未配置。
   - `curl -X POST ... -d '{"provider":"unknown","apiKey":"x"}'` → 400 unknown_provider。
   - `curl -X POST ... -d '{"provider":"minimax"}'` → 400 apiKey_required。
4. 配置后删除：确认 `config.json` 中对应条目被删除（原子写入，无残留 tmp 文件）。

### 设置接口验证

- `curl http://127.0.0.1:<port>/api/settings` → `{"settings":{"themeColor":"auto","backgroundColor":"auto","language":"auto"}}`（首次启动的默认值）。
- `curl -X PUT http://127.0.0.1:<port>/api/settings -H "content-type: application/json" -d '{"themeColor":"#0a84ff","language":"en"}'` → 200，返回合并后的完整设置（部分更新，未传的字段保持不变）。
- `curl -X PUT ... -d '{"language":"fr"}'` → 400 `{"error":"invalid_language"}`；`-d '{"themeColor":"red"}'` → 400 `{"error":"invalid_themeColor"}`；`-d '{"backgroundColor":"#fff"}'` → 400 `{"error":"invalid_backgroundColor"}`；`-d 'not-json'` → 400 `{"error":"invalid_json"}`。
- 再次 `GET /api/settings`（或重启服务后 GET）仍返回之前的设置 → 已持久化到 `settings.json`。

### 有密钥验证（真实调用）

1. 在密钥面板填入真实 Key 并保存。
2. 点击「刷新」，对应卡片状态变为「正常」并展示 总额度/已用/剩余 与重置时间。
3. 填入错误 Key：卡片显示「错误」并展示接口返回的错误信息（如 401）。
4. 智谱注意：接口要求 `Authorization: <apiKey>`（不加 Bearer 前缀），适配器已按此实现。
5. OpenAI / Anthropic 需要**组织级** Key，普通项目级 Key 会返回 401。

## 目录结构

```
plugins/ai-quota-dashboard/
├── package.json                  # mcode 包声明
├── README.md
├── icon.png, icon-dark.png
├── .minimax-plugin/plugin.json   # Mini App 元数据
├── .gitignore                    # 放行策略：默认忽略一切，只显式放行入库文件
└── miniapp/
    ├── miniapp.json              # 运行时与窗口配置
    ├── client/
    │   ├── index.html            # 页面结构（引用外部样式与 ES modules）
    │   ├── styles/               # tokens / base / components / modals / settings
    │   ├── js/                   # icons / i18n / format / state / api / render / key-modal / settings-modal / ui / app
    │   └── icons/*.svg           # 8 家官方图标，构建时内联进 icons.js
    └── node/
        ├── server.mjs            # Node 服务入口：start(context) + 路由分发
        ├── lib/                  # http（sendJson / readJsonBody / 静态资源）、store、validate
        ├── routes/               # dashboard / quota / config / settings
        └── adapters/             # index + shared + 8 家适配器
```

## 卡片图标来源

8 个官方单色图标 SVG 存放在 `miniapp/client/icons/`，构建时直接内联进页面（`miniapp/client/js/icons.js` 的 `PROVIDER_ICONS`），`fill="currentColor"` 跟随前景色，不请求任何外部域名：

| 文件 | provider 键 | 来源 | 说明 |
| --- | --- | --- | --- |
| `minimax.svg` | minimax | Simple Icons（CC0 1.0） | viewBox `0 0 24 24`，单色 path |
| `openai.svg` | openai | openai.com 官方 `favicon.svg` | 180×180 画布，只取花环字形 path，viewBox 裁到字形 |
| `anthropic.svg` | anthropic | Simple Icons | viewBox `0 0 24 24` |
| `deepseek.svg` | deepseek | Simple Icons | viewBox `0 0 24 24` |
| `zhipu.svg` | zhipu | Simple Icons | viewBox `0 0 24 24` |
| `kimi.svg` | kimi | Simple Icons | viewBox `0 0 24 24` |
| `doubao.svg` | volcengine | Simple Icons | viewBox `0 0 24 24`（豆包 / 火山引擎） |
| `opencode.svg` | opencode | Simple Icons | viewBox `0 0 24 24` |

图标仅用于标识服务来源，各商标归其所有者。

## 主题

默认跟随系统配色（`prefers-color-scheme`）：暗色 / 亮色两套 token（`:root` 为暗色默认，`@media (prefers-color-scheme: light)` 覆盖为亮色）；也可在设置面板中手动指定前景色（所有文字及强调元素统一使用该颜色，跟随宿主时恢复默认）/ 背景色（见「设置」章节）。卡片、滚动条、模态 / toast、徽章与图标颜色均由 CSS 变量驱动；图标 `fill="currentColor"` 跟随 `.card-title .icon` 的前景色。

## 许可

MIT，见 [LICENSE](LICENSE)。
