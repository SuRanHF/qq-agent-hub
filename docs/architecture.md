# 架构设计 (Architecture)

QQ Agent Hub 采用 **微内核（Core） + 洋葱模型消息管线（Middleware Pipeline） + 事件总线（EventBus） + 插件 SDK（PluginManager）** 架构。

## 目录结构

```text
packages/
  core/               # 必选核心：配置加载、OneBot v11 传输、大模型引擎、基础管线、Web 面板
  plugin-gomoku/      # 可选：五子棋对战（通过 bus 发送 gomoku:match_end）
  plugin-sing/        # 可选：点歌排队与 RVC 后处理管线（通过 bus 发送 sing:cover_done）
  plugin-voice/       # 可选：TTS 语音合成与 SenseVoice 离线 ASR
  plugin-memewiki/    # 可选：离线梗百科与热梗追踪
  plugin-stickers/    # 可选：表情包本地库与智能偷图
  plugin-social/      # 可选：多 Bot QQ 互动、请求审批、AI 识别雷达与主人近况
bin/
  qq-hub.mjs          # 统一 CLI（start / check / init / plugin / audit）
templates/            # 干净的示例配置与人设模板
```

## 消息处理管线（Pipeline）

每条来自 OneBot v11 的消息会按 `order` 从小到大经过异步洋葱中间件：

1. `10` (`shield`) — 黑名单拦截、频率护盾与触发观察（可被插件 `checkShieldBypass` 放行，如对局中或友好 AI 共聊）
2. `20`（插件自定义，例如 `gomoku`）— 高优先级交互截流（落子坐标、认输等），命中直接处理并不再调用 LLM
3. `25` (`selftest`) — 管理员私聊自测
4. `30` (`group-floor`) — 群聊上下文入库、@ 寻址判定、`仅@ / 自由` 策略、`GroupDirector` 多 Bot 控场防抢答
5. `40` (`commands`) — 核心斜杠指令 + 插件 `commands` 映射 + 自然语言快捷语
6. `∞` (`#runModelTurn`) — 组装多模态输入、`PromptComposer`（合并插件 `collectPromptContributions` 与 `beforePrompt`）、调用引擎（`OpenAiApiEngine` / `ClaudeEngine` / `CodexEngine` / `GeminiEngine` / `DshGuiEngine`）、插件 `afterReply` 剥离暗标、文字气泡分段 / TTS / 表情包发送。

## 跨插件解耦

所有插件之间**互不导入源码**，统一通过：
- **服务提供者（Service Providers）**：`provideTts()`、`provideAsr()`、`provideStickerPicker()`、`getMcpServers()`
- **EventBus 事件**：`gomoku:match_end`、`sing:cover_done`、`slang.settled`
- **Web Dashboard 动态注入**：`dashboardNavs` + `handleDashboardRoute`
