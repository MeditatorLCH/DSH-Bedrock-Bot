# 维护与升级说明

当前版本 **0.1.0，2026-12-22**，包名 `@local/dsh-minecraft-bedrock`，DSH 行 id `minecraft-bedrock-bot`。GitHub 发布的是源码仓库，不是可直接运行的便携 ZIP。

## 1. 三种版本

| 类型 | 当前值 | 说明 |
| --- | --- | --- |
| 插件版本 | `0.1.0` | `package.json.version`；改功能或依赖时递增 |
| DSH 版本 | 实测 `0.3.0-rc.4` | `engines.dsh` 当前 `^0.3.0-rc.4`；升级 DSH 后重新实测 |
| 基岩版协议族 | 默认 `1.26.70`；`1.26.71` 同族 | 协议号 `2259` |

基岩版 `1.26.71.1` 服务器不能靠 `1.26.60` 连。升级前先查官方 BDS 的版本/协议号，以及上游库是否支持。

## 2. 保护数据与本机依赖

- `data/msa/` 是 Microsoft/Xbox 登录缓存，**不是发布文件**；已被 `.gitignore` 排除。升级一般不用退出登录，若移动插件先备份；若通过官方卸载流程删了目录，则需重新设备码登录。
- `vendor/bedboo/node_modules/` 是约 730 MB 的本机运行依赖，也被忽略。克隆源码后不会自动拥有它。
- 提交前运行 `git status --ignored` 或 `git ls-files`，确认暂存区没有 `data/`、`node_modules/`、`dist/`、`.pnpm-*`、日志、测试服务端或登录信息。

## 3. 更新已安装的插件

1. 若机器人在线，先调用 `mcbe_leave`。
2. 在本机插件目录更新源码并同步依赖；不要在用户正在用的目录里试验破坏性升级。
3. 让 DSH 重新启用 `include:minecraft-bedrock-bot` 以重载；需要换目录时使用插件管理器的官方移除/添加流程，别直接改 DSH profile 文件。
4. 保留本机 `data/msa/`；调用 `mcbe_account(status)` 与 `mcbe_status()`，确认 `workerRunning` 为假、没有旧 worker 残留后再进服。
5. 按第 5 节回归测试。日常 Git 提交只含源码，不提交运行凭据或依赖。

## 4. 维护者升级协议支持

上游 `LiteLDev/bedboo` 主线基线为 `1d8d2ae4e7b5c062f71a6373b7aede65d6810bb9`（2026-11-17，官方只声明支持到 `1.26.60`）。本插件的 `1.26.71` 支持是**本地兼容升级**，不是上游已发布版本。已执行的改动：

1. `vendor/bedboo/node_modules/bedrock-protocol`：`3.61.0 → 3.62.0`，在 3.62.0 上应用 `vendor/bedboo/patches/bedrock-protocol@3.61.0.patch`（`git apply --ignore-whitespace` 干净通过）。若上游以后不再兼容该补丁，应随新版更新补丁，不能忽略失败。
2. `vendor/bedboo/node_modules/minecraft-data`：`3.119.0 → 3.120.0`，带 `data/bedrock/1.26.70` 的上游 blocks/items/protocol 数据。
3. `vendor/bedboo/packages/bedboo/lib/bedrock/versions.js`：加 `{version:'1.26.70', protocol:2259, bds:['1.26.71.1']}`，并把 `1.26.71` 设为同协议族别名。
4. `vendor/bedboo/packages/bedboo/lib/bedrock/constants.js`：默认 `VERSION='1.26.70'`、`BDS_VERSION='1.26.71.1'`。
5. `vendor/bedboo/packages/bedrock-data/data/1.26.70/features.js`：沿用 `1.26.60` 的协议特性开关（action hand、stack request craft_reserved）。没有为新族复制旧 JSON overlay；`1.26.70/1.26.71` 直接使用 minecraft-data 3.120 上游数据。已验证进服、出生、跳跃、发言、状态和正版在线进服；未逐项回归全部物品、合成、战斗语义。
6. `lib/bedbot-worker.cjs`：默认 `1.26.70`；`1.26.70/1.26.71` 未显式指定 transport 时自动 `nethernet`，旧版本用 `raknet`。工具 schema 与本地化同步列出支持版本。
7. `lib/manager.js`：DSH 桌面宿主是 Electron，隔离 worker 不能沿用 Electron 参数。现在从 DSH 运行时目录寻找自带 Node 24，显式 `execArgv: []`；找不到可用 `DSH_BEDROCK_NODE_EXE`。升级 DSH 后首先回归此处。

### 已知未闭环：自动恢复运行依赖

仓库里的 `vendor/bedboo/pnpm-lock.yaml`、`package.json` 与 `pnpm-workspace.yaml` 基本保留上游状态，仍声明 `bedrock-protocol 3.61.0`、`minecraft-data 3.119.0`。本次运行依赖是在本机已安装目录中手工替换并验证的。因此：

- 源码、补丁和运行环境修改可审阅，但尚未提供一键复现依赖的安装脚本。
- 若要发布可安装版本，先在干净目录把 lockfile、overrides、补丁和新版依赖对齐，跑完整回归后再更新本节和 `CHANGELOG.md`。不要声称现有 lockfile 能直接复现本机升级。
- 更一般的新版本：优先整体换用上游新提交与其 lockfile；若上游未支持，再改版本表、默认版本、协议特性与 transport，并确认 minecraft-data 有对应族数据。

## 5. 回归清单

- `node --check index.js lib/manager.js lib/bedbot-worker.cjs`；检查 JSON 和工具 schema。
- 无 worker 时 `mcbe_account(status)`：正版缓存显示 `signed_in, fromCache:true`，`mcbe_status().workerRunning === false`。
- 官方 BDS `online-mode=false`：进服 → `mcbe_status` → `jump`（约升 1.25 格并落地）→ `walk` → `chat` → `leave` → 约 30 秒后确认 worker 自动退出。临时服务端不提交。
- `online-mode=true`：已授权正版账号应能出生；无游戏授权的账号应被拒，401 不能当作网络问题，也不绕过。
- `1.26.60.6` 回归 RakNet，`1.26.71.1` 回归 NetherNet；默认 transport 错通常会连接超时。
- 提交前核对 `git ls-files` 和远端页面：没有 `data/`、`node_modules/`、令牌、测试日志或个人账号信息；保留 bedboo 的 LGPL 许可证、源码和修改说明。
