# 安装与源码说明

## 这是一个轻量源码仓库

GitHub 上只保存能审阅、维护的源码与补丁，**不包含**以下本机文件：

- `data/`：微软/Xbox 登录缓存，含可刷新令牌，绝不提交或分享。
- `vendor/bedboo/node_modules/`：约 730 MB 的第三方运行依赖；由本机安装，不进入 Git。
- `dist/`、日志、测试服务端和临时文件。

所以不要把仓库直接当成已经装配好的插件目录。**当前没有可下载的便携 ZIP**；以前文档中的 740 MB 单文件 ZIP 方案已废弃。本仓库在 Windows x64、DSH 桌面版 `0.3.0-rc.4`、DSH 自带 Node `24.22.3` 上开发并实测。

## 这台电脑上

插件目录已经装好，DSH profile 通过目录链接加载它；`vendor/bedboo/node_modules/` 和 `data/msa/` 保留在本机并被 Git 忽略。不要移动或删除这两个目录，否则本机插件会失效或需要重新登录。

修改源码后，让 DSH 重新启用插件行 `include:minecraft-bedrock-bot` 即可重载。登录请使用 `mcbe_account({ action: "start" })` 的微软官方设备码流程；不要把密码、验证码或令牌发到聊天里。

## 从源码复现环境

1. 安装 64 位 Node.js 24 和 pnpm；克隆仓库后进入 `vendor/bedboo/`。
2. 以上游 bedboo 提交 `1d8d2ae4e7b5c062f71a6373b7aede65d6810bb9` 为基础，按 `UPGRADING.md` 第 4 节将 `bedrock-protocol` 升到 `3.62.0`、`minecraft-data` 升到 `3.120.0`，并应用补丁和 `1.26.70` 协议族改动。
3. 在本机完成依赖安装并确认 `require('./vendor/bedboo/packages/bedboo')` 与 bedboo 自带测试能通过。上游 lockfile 仍记录旧版本；本次本地升级是直接替换已安装依赖完成的，**尚未把自动重装脚本或更新后的 lockfile 回归成一条命令**。
4. 让 DSH 加载本目录（桌面端插件管理选择目录，或由助手用插件管理器安装），确认 8 个 `mcbe_*` 工具注册后，按 `UPGRADING.md` 的清单测试。

## 兼容范围

- 插件声明 `engines.dsh: ^0.3.0-rc.4`、`node: >=24`；其他 DSH 主版本先不要硬装。
- 本项目在 Windows x64 上实测。RakNet 的预编译文件只带 Windows x64；新协议族的 NetherNet 是纯 JS，但其他系统未实测。
- 如果 DSH 找不到自带 Node，可把 `DSH_BEDROCK_NODE_EXE` 设为一份 64 位 Node 24 的 `node.exe` 绝对路径。
- 这是 DSH 本地插件，不发布到公开 npm。第三方 bedboo 采用 LGPL-3.0-only；再分发时遵循 `THIRD_PARTY_NOTICES.md` 与 `UPGRADING.md` 的许可证说明。
