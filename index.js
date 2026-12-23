import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BedrockManager } from './lib/manager.js'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))

export const name = 'minecraft-bedrock-bot'
export const inject = ['tools']

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function objectSchema (properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

export function apply (ctx) {
  const manager = new BedrockManager({ pluginDir: PLUGIN_DIR })
  const tools = [
    {
      name: 'mcbe_account',
      description: '管理我的世界基岩版插件的 Microsoft 账号登录。只使用微软官方设备码流程；不要把密码、验证码或令牌填进工具参数。action=start 返回官方网址和一次性设备码（若已有有效缓存会直接显示已登录）；用户在浏览器授权后，用 action=status 查询结果；action=logout 删除插件在本机保存的登录缓存，需先离开服务器。',
      parameters: objectSchema({
        action: {
          type: 'string',
          enum: ['start', 'status', 'logout'],
          description: 'start 开始登录；status 查看状态；logout 退出并清除本插件的本地缓存。'
        }
      }, ['action']),
      output: OUTPUT,
      timeoutMs: 40000,
      async execute (args) {
        return await manager.account(String(args.action || 'status'))
      }
    },
    {
      name: 'mcbe_join',
      description: '以正版 Microsoft 账号进入我的世界基岩版服务器。账号须拥有基岩版；进服后游戏名是账号的 Xbox gamertag。支持官方 BDS 1.26.40、1.26.45、1.26.51、1.26.60、1.26.70、1.26.71 协议系列（默认 1.26.70）；不支持的版本会明确报错。若尚未登录会返回微软设备码而不会阻塞等待；授权后再调用一次即可。offline 仅用于明确测试 online-mode=false 的离线服务器，绝不要对正版服务器启用。',
      parameters: objectSchema({
        address: { type: 'string', description: '服务器地址：主机名、主机名:端口，或 [IPv6]:端口；默认端口 19132。不要带 http://。' },
        port: { type: 'integer', minimum: 1, maximum: 65535, description: '可选端口，覆盖 address 里的端口。' },
        version: { type: 'string', description: '基岩版协议系列，默认 1.26.70；可用 1.26.40、1.26.45、1.26.51、1.26.60、1.26.70、1.26.71。也可填对应的官方 BDS 构建号。' },
        transport: { type: 'string', enum: ['raknet', 'nethernet'], description: '传输方式。默认：1.26.70/1.26.71 用 nethernet，较旧版本用 raknet。' },
        username: { type: 'string', description: '仅在 offline=true 时作为离线游戏名；微软在线模式忽略此字段，游戏名来自账号。' },
        offline: { type: 'boolean', description: '仅测试 online-mode=false 的离线服务器时设为 true。默认 false，使用 Microsoft 正版登录。' }
      }, ['address']),
      output: OUTPUT,
      timeoutMs: 85000,
      async execute (args) {
        return await manager.join(args)
      }
    },
    {
      name: 'mcbe_leave',
      description: '安全退出当前基岩版服务器并松开所有移动按键。断开后后台机器人进程会在短暂保留事件后自动结束以释放内存。',
      parameters: objectSchema({}),
      output: OUTPUT,
      timeoutMs: 15000,
      async execute () {
        return await manager.leave()
      }
    },
    {
      name: 'mcbe_status',
      description: '查看基岩版机器人状态：是否在线、服务器、游戏名、版本、坐标、朝向、生命/饥饿、手持物、快捷栏、玩家列表和 24 格内实体。离线调用很轻，不会启动机器人。',
      parameters: objectSchema({}),
      output: OUTPUT,
      timeoutMs: 15000,
      async execute () {
        return await manager.status()
      }
    },
    {
      name: 'mcbe_chat',
      description: '从机器人在基岩版服务器里发送一条公屏消息；以 / 开头会作为命令请求发送（需要服务器允许作弊/相应权限）。消息对所有玩家可见，发送前确认内容合适。',
      parameters: objectSchema({
        message: { type: 'string', description: '要发送的单条消息或 /命令，1–500 字符。' }
      }, ['message']),
      output: OUTPUT,
      timeoutMs: 12000,
      async execute (args) {
        return await manager.chat(args.message)
      }
    },
    {
      name: 'mcbe_events',
      description: '读取机器人收到的近期事件：聊天、悄悄话、系统消息、进服/离服、死亡/重生、玩家加入/离开、被踢、错误。事件只在 DSH 本次运行期间保存在内存，最多 600 条。用返回的 next 作为下一次的 since 逐页读取；不传 since 返回最近 limit 条。',
      parameters: objectSchema({
        since: { type: 'integer', minimum: 0, description: '可选：上次返回的 next；只返回序号大于它的新事件。' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '最多返回多少条，默认 20，上限 100。' }
      }),
      output: OUTPUT,
      timeoutMs: 5000,
      async execute (args) {
        return manager.eventsPage({ since: args.since, limit: args.limit })
      }
    },
    {
      name: 'mcbe_move',
      description: '控制机器人在基岩版服务器中移动。action=walk 朝当前朝向的相对方向走 0.05–10 秒（默认 1 秒，可 jump=true 同时起跳）；action=jump 原地起跳，可带 direction 向前/后/左/右跳跃；action=look_at 把视角转向指定坐标；action=stop 立即松开所有移动键；action=dismount 从当前骑乘的矿车、船或生物上下来。walk/jump 会等待完成并返回坐标变化。这里是有界输入，不会寻路或瞬移。',
      parameters: objectSchema({
        action: { type: 'string', enum: ['walk', 'jump', 'look_at', 'stop', 'dismount'], description: '移动动作。' },
        direction: { type: 'string', enum: ['forward', 'back', 'left', 'right'], description: 'walk 必填；jump 可选；相对当前朝向。' },
        seconds: { type: 'number', minimum: 0.05, maximum: 10, description: 'walk 持续时间（秒），默认 1，上限 10。' },
        jump: { type: 'boolean', description: 'walk 时是否同时起跳，默认 false。' },
        x: { type: 'number', description: 'look_at 的目标 X 坐标。' },
        y: { type: 'number', description: 'look_at 的目标 Y 坐标。' },
        z: { type: 'number', description: 'look_at 的目标 Z 坐标。' }
      }, ['action']),
      output: OUTPUT,
      timeoutMs: 30000,
      async execute (args) {
        return await manager.move(args)
      }
    },
    {
      name: 'mcbe_act',
      description: '让机器人在基岩版服务器里使用物品、交互、挖掘或攻击。select_slot 选快捷栏 0–8；move_to_hotbar 把 mcbe_status.inventory 里指定 inventorySlot 的物品换到 hotbarSlot（默认当前快捷栏）；use_item 使用主手/副手物品（弓等可持续使用，用 release_item 松开）；release_item 结束使用；use_block 对方块使用/放置（x,y,z 为整数方块坐标）；dig 用当前手持工具挖掘坐标 x,y,z 的方块并等待服务器确认消失；use_entity 与附近实体交互；attack 攻击一次附近实体。attack/use_entity 可按 nearbyEntities 的 entityId、名称 name，缺省选 5 格内最近的生物/玩家。attack 会回报是否观察到目标受伤。',
      parameters: objectSchema({
        action: { type: 'string', enum: ['select_slot', 'move_to_hotbar', 'use_item', 'release_item', 'use_block', 'dig', 'use_entity', 'attack'], description: '要执行的操作。' },
        slot: { type: 'integer', minimum: 0, maximum: 8, description: 'select_slot 的快捷栏索引 0–8。' },
        inventorySlot: { type: 'integer', minimum: 0, maximum: 100, description: 'move_to_hotbar 要移动的物品所在槽位，取自 mcbe_status.inventory 的 slot。' },
        hotbarSlot: { type: 'integer', minimum: 0, maximum: 8, description: 'move_to_hotbar 的目标快捷栏索引 0–8，默认当前快捷栏。' },
        offhand: { type: 'boolean', description: 'use_item 时是否使用副手，默认 false。' },
        x: { type: 'integer', description: 'use_block/dig 的方块 X 坐标。' },
        y: { type: 'integer', description: 'use_block/dig 的方块 Y 坐标。' },
        z: { type: 'integer', description: 'use_block/dig 的方块 Z 坐标。' },
        face: { type: 'string', enum: ['up', 'down', 'north', 'south', 'east', 'west'], description: 'use_block 点击的方块面，默认 up（顶面）。' },
        entityId: { type: 'string', description: 'attack/use_entity 的目标实体 id（来自 mcbe_status 的 nearbyEntities）。' },
        name: { type: 'string', description: 'attack/use_entity 可选：按实体名称或玩家名子串选择最近的匹配目标。' }
      }, ['action']),
      output: OUTPUT,
      timeoutMs: 35000,
      async execute (args) {
        return await manager.act(args)
      }
    }
  ]

  ctx.effect(() => {
    const disposers = tools.map(tool => ctx.tools.register(tool))
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch {}
      }
      manager.dispose()
    }
  })
}
