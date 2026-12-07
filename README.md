# Trae Use Token

Trae Use Token 是一个非官方、本地优先的 TRAE CN 扩展，用于观察模型调用的 Token、
缓存命中和积分消耗。仪表盘直接显示在 TRAE 内，不需要额外安装 Node.js，也不会把记录上传到云端。

![Trae Use Token 仪表盘（演示模式）](docs/dashboard.png)

> 本仓库是 [firerlAGI/TraeUseToken](https://github.com/firerlAGI/TraeUseToken) 的衍生版本，
> 在上游基础上增加了月度分库、积分价值面板、每日趋势与活跃热力图等增强功能。
> 上游项目由 [firerlAGI](https://github.com/firerlAGI) 开发，感谢原作者的开源工作。

## 功能

- 输入、输出、总 Token 和缓存读取/写入统计；
- 调用记录卡片内滚动、吸顶表头和窄窗口横向溢出保护；
- 按模型聚合、最近调用和缓存命中率；
- 区分 TRAE 返回的实际积分与本地实验估算积分；
- 今日、本周、本月、近 30 天与全部历史记录五种统计范围；本地数据按月拆分为每月一个 SQLite 文件；
- 积分价值面板：消耗积分/产生 Token、按官网直调价计算的 Token 官方价值、每积分价值、按模型价值明细与价值倍率；
- 套餐折算：填月费、每日积分额度和签到奖励即可自动得到每积分成本，无需手填单价；
- 每日 Token / 积分趋势、活跃时段热力图（日期 × 小时）与时段分布；
- 捕获 `get_session_usage` 的 `credits_float` 实际账单值；
- TRAE 内置仪表盘、状态栏摘要和 CSV 导出；
- 安装后自动启用免重启调用监听，Coding Plan 等不扣 TRAE 积分的任务也会计数；
- 可选启用详细 Token 监听，记录逐次 Token、缓存和模型明细；
- 多窗口单实例协调、启动诊断和旧版数据库自动迁移；
- SQLite 本地持久化，不保存提示词和回答正文。

## 兼容性

- 已验证：macOS、TRAE CN 3.3.95（编辑器内核 1.107.1）；
- 扩展要求兼容 VS Code 1.107 API 的 TRAE 版本；
- Windows/Linux 启动命令已提供，但尚未完成同等强度的实机验证。

## 安装

上游版本已发布到 [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=firerl.trae-use-token)
和 [Open VSX](https://open-vsx.org/extension/firerl/trae-use-token)，可在扩展面板搜索
`Trae Use Token` 或 `@id:firerl.trae-use-token` 安装。

本仓库为增强衍生版，暂未上架扩展商店。可从本仓库的
[GitHub Release 页面](https://github.com/qingshuisiyuan/TraeUseToken-Plus/releases/latest) 下载 VSIX，
或按下文「从源码开发」自行打包，再从 TRAE 扩展面板右上角菜单选择“从 VSIX 安装”。
安装完成后打开内置仪表盘，原生调用监听会自动开始，不需要重启 TRAE。

## 首次启动

安装后，扩展会订阅 TRAE 内置的任务完成事件。收到事件时会记录任务，覆盖范围取决于 TRAE 版本和窗口模式。事件中如果包含模型、Token
或缓存计数，也会一并记录；扩展不会读取或保存提示词、回答正文和账号令牌，也不需要重启。
TRAE 自有积分仍会在后台每 30 秒自动对账。Coding Plan 等不扣 TRAE 积分的方案只记录调用及
可用明细，积分显示为“不适用”。

免重启接口不保证提供逐次 Token、缓存和模型明细。如果需要补全这些详细数据，可在仪表盘点击
“启用详细 Token 监听”。扩展会在确认后保存已修改文件、等待 TRAE 完全退出，再以仅绑定
本机的 CDP 端口重新打开当前工作区。这个增强步骤是可选的。

如果系统未找到 TRAE 安装位置，可用命令面板中的 `Trae Use Token: 复制 CDP 启动命令` 作为备用方式。
Windows 自定义安装盘符或目录会自动从 TRAE 的应用根目录识别；若仍无法识别，选择一次安装目录中的
`Trae CN.exe` 即可，扩展会记住该路径。Windows 上点击确认后，隐藏的重启助手会等待当前 TRAE
完全退出并释放单实例锁，再自动启动带 CDP 参数的新实例；无需再次手动启动 TRAE。

> 扩展无法在 TRAE 已启动后动态打开 Electron 调试端口。详细模式的 CDP 只能绑定在本机使用，
> 不要将 9222 端口转发或暴露到局域网/公网。

## 使用

安装后：

- 点击状态栏的 `Trae Use Token` 打开内置仪表盘；
- 需要逐次 Token 明细时，在仪表盘选择“启用详细 Token 监听”；
- 或运行 `Trae Use Token: 打开内置仪表盘`；
- 或打开深链接 `trae-cn://firerl.trae-use-token/dashboard`；
- 若状态一直异常，运行 `Trae Use Token: 显示诊断信息`；
- 运行 `Trae Use Token: 导出 CSV` 保存本地记录。

状态含义：

- `已订阅 TRAE 任务事件` 表示扩展可记录到达的任务事件。诊断信息会显示本次运行收到的事件数，以及其中带 Token 计数的事件数。
- `已连接，正在定位采集点`：详细模式已连接 CDP，正在加载 TRAE 的模型调用脚本；
- `详细监听已就绪`：已能记录 Token、缓存、模型和积分明细。

## 实际积分与估算积分

TRAE CN 查询回复的积分明细时，可发出如下请求。

```text
POST /api/v1/commercial/get_session_usage
```

扩展将响应中的 `credits_float` 标记为“实际积分”。如果该请求尚未发生，扩展会按本机实验校准
公式显示“估算积分”；估算结果不代表 TRAE 官方账单。加载或悬停历史消息后，TRAE 可能重新查询
账单，扩展会用真实值覆盖对应估算记录。

详细监听连接后，扩展会识别当前 TRAE 聊天界面中新出现的回复。回复的上下文用量控件可用时，会触发 TRAE 自带的账单查询，通常无需手动悬停。只有 TRAE 返回了明细时才会记录 Token。

后台历史回填会缓慢补查 TRAE 已加载到聊天界面中的旧回复。它跳过已有账单，优先采集新回复，不自动切换会话或滚动。可通过 `traeUsage.historyBackfill` 关闭回填。

仪表盘按首次采集时间筛选和汇总。查看旧回复时收到的账单可能进入当天的采集记录。记录条数包含任务和积分等记录，覆盖范围以实际收到的数据为准。

## 积分价值

仪表盘的「积分价值」面板回答三个问题：这段时间消耗了多少积分、产生了多少 Token，以及这些 Token 按官网直调价值多少钱。默认选中「近 30 天」，也可切换到今日、本周、本月或全部记录。

- 「Token 官方价值」按各模型官网直调价（元/百万 token）逐笔计算：非缓存输入、缓存命中、输出分别采用对应单价，再按当前缓存结构加权；匿名模型按 glm-5.3-flash 计价。
- 「每积分价值」= Token 官方价值 ÷ 有 Token 明细的实际积分，也就是每花 1 积分换到了多少元官方价的 Token。
- 积分成本不用手填单价：在「套餐与积分成本」里选免费版（100 积分/天）或付费版（200 积分/天），也可以自定义；再填月费与整月签到/活动奖励。每月可用积分 = 每日积分 × 30 + 签到奖励，每积分成本 = 月费 ÷ 每月可用积分。月费为 0 时显示「免费额度」，不做价格结论；填了月费后显示积分成本、净价值与价值倍率（每积分官方价值 ÷ 每积分成本），>1 表示换到的 Token 官方价值高于积分成本。
- 按模型表格分别列出 Token、实际积分、官方价值、每积分价值、直调单价与等效单价，方便比较各模型的性价比。
- 没有逐次 Token 明细的纯积分记录（例如账户积分变化）不会拉低每积分价值，而是单独显示为「未匹配积分」。

面板同时保留原有的性价比口径：每积分 Token、每百万 Token 积分，以及按缓存结构加权的直调参考价对比。

- 「每积分 Token」和「积分 / 百万 Token」只使用 TRAE 返回的实际积分（credits_float）账单样本；实验估算积分不参与。
- 同一模型有至少 4 次实际账单样本时，用无截距三元最小二乘拟合「积分 = a×非缓存输入 + b×缓存输入 + c×输出」，按当前缓存命中结构计算边际费率，避免每次调用的固定费用把小额对话算得过低；样本不足时退化为实际积分均值，并在面板中注明口径。
- 参考价采用与 WorkBuddy 用量看板一致的官方直调价（元 / 百万 token，输入、输出、缓存命中三档）：字节与阿里系模型参考各自官网，DeepSeek、Kimi、MiniMax 等同口径，匿名模型按 glm-5.3-flash 计价。内置表可用 traeUsage.referencePrices 覆盖。
- 面板会计算「TRAE 等效价 ÷ 直调参考价」：≤1 显示「值」，>1 显示「不值」；月费为 0 时显示「免费额度」，不做价格结论。
- 价格仅为参考，会随官网调整；对比按当前记录的缓存命中结构加权，实际账单以 TRAE 为准。

## 每日趋势与活跃热力图

仪表盘新增两组只读可视化，数据来自本机 SQLite 按**本机时区**的日期/小时聚合：

- 「每日 Token 趋势」和「每日积分消耗」为内联 SVG 折线/柱状图，悬停可看具体数值；
- 「活跃时段热力图」按日期 × 24 小时着色，颜色越深表示该时段 Token 越多，并汇总凌晨/上午/下午/晚间的占比；
- 图表跟随顶部时间范围切换，不依赖外部图表库，离线可用。

## 本地数据与隐私

数据库保存在 TRAE 分配给扩展的全局存储目录，**按月拆分为独立文件**：`usage-YYYY-MM.db`（例如 `usage-2026-12.db`）。旧的单个 `usage.db` 会在首次启动时自动迁移到对应月份文件，原文件改名为 `usage.db.legacy-*` 留档。仪表盘底部会显示当前有哪些月份文件，备份或清理时可以直接按月份文件处理。

首次安装商店版时，会自动迁移
`firerl.trae-usage-monitor`、`firerlAGI.trae-usage-monitor`、`local.trae-usage-monitor` 测试版以及旧版 macOS 数据库。

扩展不包含遥测或云端同步，不持久化提示词、回答正文、Cookie、授权头和原始网络响应。
为准确去重，数据库会保存不可读的会话/消息标识；这些标识不会出现在 CSV 中。
完整说明见随扩展分发的 `PRIVACY.md`。

## 命令

- `Trae Use Token: 打开内置仪表盘`
- `Trae Use Token: 启用详细 Token 监听（需重启）`
- `Trae Use Token: 导出 CSV`
- `Trae Use Token: 复制 CDP 启动命令`
- `Trae Use Token: 显示诊断信息`

## 设置

- `traeUsage.cdpPort`：TRAE CDP 端口，默认 `9222`；
- `traeUsage.servicePort`：本机单实例协调端口，默认 `4317`；
- `traeUsage.autoStart`：自动启动监听运行时；
- `traeUsage.nativeEnabled`：启用免重启原生调用监听，默认开启；
- `traeUsage.debuggerEnabled`：启用 Token 调试断点兜底；
- `traeUsage.plan`：套餐 JSON（type / monthlyYuan / dailyCredits / bonusCredits），仪表盘可直接改；每积分成本由月费与每日额度自动折算，默认免费版；
- `traeUsage.creditYuan`：兼容旧版本的每积分单价，默认 0；新版推荐使用 `traeUsage.plan`；
- `traeUsage.referencePrices`：覆盖内置直调参考价的 JSON，形如 `{"glm-5.3":[2,8,0.4]}`。

## 从源码开发

源码 CLI 需要 Node.js 22.5 或更新版本：

```bash
npm test
npm start
```

生成 VSIX：

```bash
npm run package:vsix
```

扩展本体运行在 TRAE 自带的扩展宿主中，最终用户不需要安装 Node.js。

### Windows 辅助脚本

`scripts/windows/` 提供可选的本机便利脚本，会自动探测 TRAE 安装目录和 Node.js（优先 PATH 中的 `node`，其次 TRAE 自带的 `.trae-cn/binaries/node`），不依赖固定用户名。可用 `TRAE_CN_EXE` / `TRAE_CN_CLI` 环境变量覆盖探测到的路径。

- `install-vsix.bat [path\to\*.vsix]`：调用 `trae-cn.cmd --install-extension` 安装 VSIX；省略参数时依次在当前目录、仓库根目录和下载目录查找最新的 `trae-use-token-*.vsix`；
- `start-monitor.vbs [仪表盘端口] [CDP 端口]`：后台启动 `src/cli.mjs` 监听（默认 4317 / 9222），端口已在监听时直接退出；
- `launch-trae.vbs [仪表盘端口] [CDP 端口]`：先确保监听已启动，再以 CDP 端口启动 TRAE；
- `wait-relaunch.sh [CDP 端口]`：在 Git Bash 中等待 TRAE 完全退出后自动带 CDP 端口重启。

## 声明

本项目不是 TRAE 官方产品，与 TRAE 或字节跳动不存在隶属或背书关系。TRAE 客户端升级后，
内部脚本和接口可能变化；扩展会尽量退化为网络监听并在诊断信息中报告状态。

## License

MIT，完整条款见随扩展分发的 `LICENSE`。
