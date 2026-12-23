# DSH 我的世界基岩版助手

让 DeepSeek Harness 通过工具进入 Minecraft Bedrock Edition 服务器。正版账号使用**微软官方设备码**授权；机器人默认跑在独立的本地后台进程里，断开后自动退出并释放内存。

> **下载说明：** GitHub 上保存的是轻量源码，不含约 730 MB 的第三方运行依赖，也不含登录缓存、测试文件或便携 ZIP。本机已装配并通过真实工具测试；从源码在另一台电脑重建依赖的步骤与尚未自动化之处见 [`INSTALL.md`](INSTALL.md) 和 [`UPGRADING.md`](UPGRADING.md)。

### 让另一台 DSH 安装

把这个仓库链接和下面这句话一起发给对方 DSH：

> 请帮我安装这个 DSH 插件：`https://github.com/MeditatorLCH/DSH-Bedrock-Bot`。先阅读仓库里的 `README.md`、`INSTALL.md`、`UPGRADING.md` 和 `THIRD_PARTY_NOTICES.md`，按说明准备运行依赖、安装并启用插件，最后验证 8 个 `mcbe_*` 工具。不要接受或索取 Microsoft 密码、验证码或令牌。

注意：仓库是轻量源码，不包含 `node_modules` 和登录缓存。对方 DSH 需要联网重新装配第三方依赖；当前还没有自动安装脚本或可直接运行的便携包，不能声称已经一键安装验证。

## 在 DSH 里使用

安装后，插件会注册 8 个以 `mcbe_` 开头的工具，和已有的 Java 版 `whale_craft` 的 `mc_*` 工具不冲突。

| 工具 | 用途 |
| --- | --- |
| `mcbe_account` | `start` 申请微软设备码；`status` 查询；`logout` 清除本地登录缓存 |
| `mcbe_join` | 进入服务器；地址可写 `主机名` 或 `主机名:端口`，默认端口 19132 |
| `mcbe_leave` | 安全退出，松开移动键，随后后台进程自动回收 |
| `mcbe_status` | 是否在线、游戏名、坐标、朝向、生命/饥饿、快捷栏、玩家与附近实体 |
| `mcbe_chat` | 公屏发言；以 `/` 开头作为命令请求发送 |
| `mcbe_events` | 读聊天、悄悄话、系统消息、进退服、死亡/重生、玩家加入/离开、错误 |
| `mcbe_move` | `walk` 前后左右行走、`jump` 原地或带方向跳跃、`look_at` 转向坐标、`stop`、`dismount` 从矿车/船/生物上下来 |
| `mcbe_act` | 选快捷栏、把背包物品移到快捷栏、使用/松开物品、对方块使用、挖掘、与实体交互、攻击 |

直接对 DSH 说话即可，例如：

> 先看 `mcbe_account` 状态，没登录就启动微软设备码登录。然后帮我进 `例子.域名:19132`，版本 1.26.60。

### 微软正版账号授权

1. 调用 `mcbe_account({ action: "start" })`，插件返回微软官方的 `https://www.microsoft.com/link` 和一次性设备码。
2. 用户在自己的浏览器打开该网址，输入设备码，登录**拥有 Minecraft Bedrock Edition 的 Microsoft 账号**并确认。
3. 调用 `mcbe_account({ action: "status" })`；`status: signed_in` 表示微软与 Xbox 授权成功。进服时还会由 Minecraft 验证游戏授权。

**不要把 Microsoft 密码、双重验证码或令牌发给助手/插件。** 密码不经过本插件。登录页显示 “Minecraft for Nintendo Switch” 是获取基岩版令牌时使用的微软标题标识，不需要 Switch 主机。

没有游戏授权的 Microsoft 账号即使看到灰色字样的登录成功提示，进 `online-mode=true` 的服务器仍会被拒绝。2026-12-22 实测：新注册、未购买游戏的测试账号完成微软登录后，进官方正版验证服务端在 Minecraft 令牌接口返回 `401 Unauthorized`；没有绕过方法。

### 认证方式与服务器

- **正版服务器**：`mcbe_join({ address, version })`，默认走 Microsoft 登录；服务器和账号须允许基岩版多人游戏，白名单/封禁由服务器决定。
- **离线测试服务器**：仅当服务器明确设置 `online-mode=false` 时，显式传 `offline: true` 和 `username`。插件不会在正版失败时偷偷降级为离线。
- 支持基岩版协议系列：`1.26.40`、`1.26.45`、`1.26.51`、`1.26.60`、`1.26.70`、`1.26.71`，默认 `1.26.70`（`1.26.71` 是同一协议族的热修，协议号均为 2259）。本工作区在官方 BDS `1.26.60.6` 和 `1.26.71.1` 上实测。
- `transport` 可选 `raknet` 或 `nethernet`。未指定时，`1.26.70/1.26.71` 自动用 `nethernet`，较旧版本自动用 `raknet`。`1.26.60.6` 实测了 `raknet`，`1.26.71.1` 实测了 `nethernet`（该版本官方服只支持 NetherNet）。
- 为支持 `1.26.71`，本机运行依赖中的 `bedrock-protocol` 已从 `3.61.0` 升到 `3.62.0`（应用了 bedboo 的兼容补丁），`minecraft-data` 从 `3.119.0` 升到 `3.120.0`，并为 `1.26.70` 加入协议族与上游数据启用。`1.26.70/1.26.71` 使用 minecraft-data 的官方新数据；旧四个系列保留 bedboo overlay。更后面的未来版本仍需再升级。
- 不同公共服务器的反作弊、模组、资源包行为未实测；不支持基岩版 Realms 参数。

## 动作范围

- `mcbe_move walk` 是相对当前朝向的有界输入，`seconds` 0.05–10 秒，默认 1 秒。`jump: true` 可在行走时起跳。`jump` 会等到落地；`look_at` 转向给定坐标。没有自动寻路、没有传送。
- `mcbe_act attack` 每次调用攻击一次（约 5 格内）；可用 `mcbe_status.nearbyEntities` 的 `entityId` 或 `name` 指定目标，缺省选最近的玩家/生物。返回是否观察到目标受伤。持续战斗请多次调用。
- `mcbe_act use_item` 发送使用当前主/副手物品；消耗类物品建议等待后 `release_item`，是否成功由服务端决定。`use_block` 支持 `x,y,z` 与 `face`，可打开箱子等交互方块。`use_entity` 与附近的玩家/生物/实体交互。
- 动作发送成功不等于服务端一定接受。返回里包含坐标变化、视野结果、目标受伤确认或库存变化；遇到拒绝/超时/被踢会给出错误。
- 不包含：背包界面自动整理、合成、自动挖矿、自动寻路、自动重连。

## 资源占用与后台进程

- 看状态、读已有事件不启动机器人；离线时由 DSH 主进程直接回答，几乎不增加常驻内存。
- 第一次登录、进服或发动作时，才用 `child_process.fork` 启动 `lib/bedbot-worker.cjs`。它加载 bedboo 的后台 Node 进程，DSH 主进程不加载笨重的机器人物体/物理库。
- 断开后保留约 30 秒供查询状态和事件，之后后台进程自动退出。`mcbe_account logout` 或卸载插件也会停止它。
- 本机官方 BDS 1.26.60.6、Windows x64 实测：在线但空闲时后台进程 RSS 约 170 MB，单进程 CPU 约 5% 一个核心（4 秒采样，含协议 tick/物理模拟），远低于启动一个 Minecraft 图形客户端；具体数值随服务器视距、实体数量和网络包量变化。
- `raknet-native` 自带 x64 预编译二进制；非 x64 Windows 可能需要改用 `nethernet` 或更新构建。

## 登录缓存与安全

- 令牌只保存在本插件工作区的 `data/msa/`（可通过环境变量 `DSH_BEDROCK_DATA_DIR` 覆盖）。该目录含可刷新登录令牌，等同于账号凭据：**不要复制、提交、压缩分享或发给别人**。
- 工具返回值只含状态与过期时间，不返回访问令牌；错误文本和日志会剔除 JWT 形状的内容。
- 设备码仅用于微软官方授权页。任何要求直接把密码、验证码或令牌发到聊天里的“登录”都不要照做。
- `mcbe_account logout` 是插件自己的退出登录流程，会停止轮询并删除本插件的缓存文件。
- 若本机以后不再使用：在 DSH 的插件管理里禁用/移除本插件，并可选择在移除前调用 `logout` 清掉令牌缓存。测试用临时目录与测试服务端不属于插件运行所需文件。

## 已验证范围（2026-12-22）

- 对官方 BDS 1.26.60.6 的离线（`online-mode=false`）端到端测试 29 项通过：进服出生、状态、打开箱子、选快捷栏、吃金苹果后数量 2→1、攻击猪后观察到受伤、看向、向前走约 4 格、原地跳起约 1.25 格并落地、行走同时起跳、聊天、事件序号、断开及后台进程自动退出。
- 对同一官方 BDS 开启 `online-mode=true`：测试账号微软登录成功但进服被 401 拒绝；用户授权的正版账号登录成功，机器人以账号的游戏名完成出生并成功断开。未接触或保存用户 Microsoft 密码。
- 已作为 `@local/dsh-minecraft-bedrock` 安装并启用进当前 DSH profile。安装后的真实工具调用再次用正版账号进入 `online-mode=true` 的官方 BDS 1.26.60.6，`mcbe_status` 返回在线，`mcbe_move jump` 记录上升约 1.25 格并落地，`mcbe_events` 收到 login/playerJoined/spawn，`mcbe_leave` 后约 30 秒后台进程退出，`mcbe_status` 回到轻量离线状态。修复了 DSH 宿主为 Electron 时直接复用 Electron 启子进程导致的不稳定，现优先使用 DSH 自带的 Node 运行时（可用环境变量 `DSH_BEDROCK_NODE_EXE` 指定）。
- 官方 BDS `1.26.71.1`：离线模式用 NetherNet 成功出生、跳跃约 1.25 格并落地、发言；随后切到 `online-mode=true`，用授权正版账号（不显式传 transport，由版本自动选择）成功出生、跳跃、发言、状态查询。这是对真实 `26.71` 服务端的协议、传输和正版登录实测。
- 资源数据测量于本机，测试时可见距离设为 4。不同机器和服务器负载会变化。
- 未实测：公共第三方服务器、1.26.70/71 上的全部物品/战斗细节、其他旧协议系列、非 Windows 主机、连续在线 24 小时稳定性。未做 DSH 页面的可视截图核对；安装、启用和工具调用通过运行态检查。用于测试的本机临时官方服务端已移除，不属于插件运行所需文件。

## 仓库文件

- `index.js` — DSH Host 插件入口与 8 个工具定义
- `lib/manager.js` — DSH 主进程一侧的懒启动、RPC、事件环形缓冲、清理
- `lib/bedbot-worker.cjs` — 隔离子进程：设备码授权、bedboo 机器人、动作实现、凭据清除
- `vendor/bedboo/` — 修改过的 bedboo 源码、补丁和许可证（LGPL-3.0-only，详见 `THIRD_PARTY_NOTICES.md`）；`node_modules` 只是被忽略的本机依赖，不随仓库发布
- `locale/zh.json`, `locale/en.json`, `icon.svg` — 插件管理器显示信息
- `data/msa/` — 被忽略的本机登录缓存，不在仓库或任何发布文件中
- `INSTALL.md` / `UPGRADING.md` — 安装现状、许可证、升级步骤与回归清单

本插件是原生 DSH Host 插件，不是网页装饰或独立服务器；工具由 DSH 会话里的助手调用。

## 贡献者

<img src="icon.svg" alt="DeepSeek 头像" width="72" align="left" hspace="14">

**DeepSeek** — 插件实现、协议适配、测试、文档和发布整理。

<br clear="left">
