# AGENTS.md

本仓库是 MiniMax Code 的插件包集合：`plugins/context7`、`plugins/deepwiki`、`plugins/ai-quota-dashboard`，根目录的 `minimax-plugin-bazaar.json` 是插件源索引。

## 发布规范（必须遵守）

- 每个插件的版本号来源是 `plugins/<plugin>/.minimax-plugin/plugin.json` 的 `version`（SemVer）。
- 修改插件后如需发布：先提升该插件的 `version`，提交并推送 `main`。
- **提升版本号时，务必创建并推送对应的 Git 标签 `<plugin>-v<version>`**（annotated tag，指向包含该版本改动的 main 提交）。推送该标签会触发 `.github/workflows/release-plugin.yml` 自动完成打包与索引发布：
  1. 校验 `plugin.json` 的 name/version 与标签一致，并运行 `node scripts/validate.mjs`；
  2. 用 `scripts/release.mjs pack` 生成确定性 ZIP（`dist/<plugin>-<version>.zip`）；
  3. 创建 GitHub Release 并上传 ZIP 资产；
  4. 用 `scripts/release.mjs index` 更新 `minimax-plugin-bazaar.json` 的 `releases["<version>"]`（`download_url`、`sha256`、`size`、`updated_at`），并自动提交、推送回 `main`。
- 标签示例：`context7-v1.1.0`、`deepwiki-v1.0.1`、`ai-quota-dashboard-v1.0.1`。标签版本必须与 `plugin.json` 的 `version` 完全一致；不要移动、删除或复用已发布的标签。
- 已发布的 `releases` 条目不可修改；有新改动必须提升版本号并新增 `releases` 记录。
- 推送标签前可本地预检：`node scripts/validate.mjs`；本地打包可用 `node scripts/release.mjs pack <plugin>`（产物在 `dist/`，不入库）。
- 根与各插件的 `.gitignore` 均为 allowlist（默认忽略一切，只显式放行）：新增文件必须补对应放行规则，否则 git 看不到。
- 保持文件既有换行风格：根 README、插件 README、`minimax-plugin-bazaar.json` 为 CRLF，JS/CSS 为 LF。
