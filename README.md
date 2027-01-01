# 我的收藏仓库 / Repo favorites

一个可独立移除的 DeepSeek Harness 界面插件：在插件页的 **收藏仓库** 标签页中管理 GitHub 仓库收藏并追踪最新 Release。

- 包名：`dsh-hui-sck`
- 仓库：https://github.com/huiruojieyu-source/dsh-hui-sck

## 功能

- 通过 GitHub 搜索收藏仓库：搜索结果默认每页只显示 6 个仓库（卡片为缩小版），通过「上一页 / 下一页」翻页；超出已加载部分时自动按每批 30 条向 GitHub 追加去重，直到展示完 GitHub 单次搜索上限 1000 条，并显示“已显示 / 总数”；点搜索结果的“收藏”弹出分组选择（只列出已有分组，不提供“未分组”），并可选填备注；不再提供“新增仓库”按钮。
- GitHub 账号登录与星标同步：在设置气泡框填写 GitHub Token 后点“使用 Token 登录”（调用 `/user` 验证身份，显示头像与 `@用户名`）。登录后本机收藏与 GitHub 星标保持一致：登录、打开页面、手动刷新或点“同步到 GitHub 星标”时先完整分页读取 `/user/starred`，把本机有地址但 GitHub 未星标的仓库全部 `PUT` 为 Star（失败进入本机持久队列并记录错误，下次自动重试；本机收藏绝不因同步失败/远端取消 Star 而丢失），再把 GitHub 上有而本机没有的星标补入选定分组；已有仓库的分组、备注与 Release 记录保持不变。本机显式删除或改地址会排队取消旧仓库 Star，取消完成后才移除待办；在 GitHub 网页上取消的 Star 会在下次同步时按本机收藏重新 Star。Token 与账号信息仅保存在本机浏览器，导出文件不含 Token。
- 编辑、删除仓库；点击卡片第三行的版本框弹出锚定气泡框，可改名称、地址与分组，地址显示完整 GitHub 链接且不显示说明文字；没有 GitHub 地址的仓库版本号默认为空，版本框仍可点击进入编辑。备注仍在收藏与批量编辑中维护。删除在编辑气泡框里，需要二次确认。修改仓库地址会重置该仓库已保存的 Release 记录。
- 插件内所有浮层（编辑、分组管理、删除确认、收藏到分组、设置）均使用锚定气泡框，无全屏遮罩；优先在触发按钮右侧展开，右侧放不下再翻到左侧，点击外部或按 Esc 关闭。
- 分组管理：新建、重命名、删除分组。删除分组后，其中的仓库回到「未分组」。
- 紧凑卡片网格（较窄列宽、超长文字省略隐藏），蓝色强调色；「全部」视图按分组以卡片区块展示，可折叠。每张卡片固定三行：仓库名（只有仓库名是链接）/ 更新时间 + 备注（单行省略）/ 版本框（显示最新 Release 标签或留空，点击进入编辑；有新版本时显示蓝点）；卡片上没有编辑图标。
- 顶栏保留：搜索框（默认搜全网 GitHub，不再实时过滤收藏）、分组管理、批量编辑、导出、手动刷新（同时触发 Release 刷新与已登录时的 GitHub 星标同步），以及设置（Token / 刷新间隔 / 同步 / 恢复备份）图标。支持导出收藏为 JSON（含备注）。
- 恢复备份：设置气泡框内提供“恢复备份”，选择恢复脚本或导出的 JSON 后与当前收藏合并（不删除已有收藏、分组按名称合并）；没有分组时同步 GitHub 星标会自动创建“GitHub 星标”分组，便于新 origin 从远端恢复。
- 批量编辑（主页面内操作，不弹框）：点顶栏“批量编辑”进入批量模式，卡片出现勾选框，页面上方出现批量操作条，可全选后统一移动分组、批量设置/追加备注、批量删除（需二次确认）；再点“退出批量”返回。
- GitHub 搜索结果同样以卡片展示，可直接用默认浏览器打开，或收藏到已有分组（只列出已有分组，不提供「未分组」）。
- 卡片中只允许点击仓库名跳转：点击仓库名用默认浏览器打开仓库并清除新版本蓝点；点击卡片其他区域或版本框不会跳转（版本框进入编辑）。没有 GitHub 地址的仓库显示为纯文本，版本号默认为空，版本框仍可点击进入编辑。
- 支持按「更新时间」或「添加时间」排序（每组内生效）。
- 只监控 Release：默认每 6 小时检查一次（设置里可选预设或自定义 1–1440 分钟）；打开页面不会立即刷新，按上次刷新时间 + 间隔到点才检查，也可在设置里手动刷新。记录最新 Release 版本与发布时间；遇到 GitHub 频率限制时横幅提示，可在设置里填写 GitHub Token（仅存本机浏览器，只发往 api.github.com）把额度从 60 次/小时提升到 5000 次/小时。
- 收藏、分组、折叠状态、排序方式、刷新间隔与 Release 记录都保存在当前浏览器的 `localStorage`；Token 单独保存在另一个本地存储键中，不包含在导出文件里。
- 恢复脚本：`ghrm-src/recover-favorites.mjs` 只读扫描 DSH Electron 的 Local Storage LevelDB（临时副本 + 旧 SSTable 版本），输出 `recovered-favorites.json` 与报告；Token/账号键不会写入结果，也不会修改原始存储。

## 使用位置

- 入口：打开插件页 → 标签栏 **收藏仓库**（`plugins.tab` 槽位，order 3，排在版本管理之后）
- 页面标题：**我的收藏仓库**

## 数据与限制

- 数据保存在当前浏览器，不会同步到其他浏览器或设备；清除浏览器站点数据会丢失收藏。
- 定时刷新仅在页面打开时运行，不会在后台常驻；页面关闭后由下一次打开时的自动刷新补查。
- 仅使用 GitHub 公共 API（Releases 列表与用户主动发起的仓库搜索）；匿名限额 60 次/小时，可选填写 GitHub Token（只保存在本机浏览器）提升额度。条件请求（ETag）可减少 Release 刷新对限额的消耗。
- 需要能够访问 `api.github.com` 与 `github.com`。

## English summary

A removable interface plugin that adds a **Repo favorites** entry to the left sidebar. It stores repositories and release history in the current browser, supports groups, sorting, export, card-based GitHub search, an optional GitHub Token with local-first GitHub star sync, and manual or scheduled Release checks (default 360 minutes / 6 hours) while the page is open. Only the repository name links out to GitHub; clicking the version box opens the edit popover even when no release tag is recorded.
