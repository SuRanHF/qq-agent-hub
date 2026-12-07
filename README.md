# QQ Agent Hub

简体中文 | [English](./README.en.md) | [llms.txt](./llms.txt)

一个基于 **Node.js 22+（ESM Monorepo）** 的开源多机器人 **QQ Agent 中枢**，采用 **微内核 + 可选插件化架构**：只装核心即可稳定接入多台大模型引擎与多账号 QQ；五子棋、AI 翻唱、TTS/ASR 语音、离线梗百科、表情包偷图、多机器人社交互动均可按需独立开关，不绑定任何闭源客户端或重量级原生依赖。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Protocol: OneBot v11](https://img.shields.io/badge/Protocol-OneBot%20v11-00A8E8)](./docs/onebot-adapters.md)
[![CI](https://github.com/SuRanHF/qq-agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/SuRanHF/qq-agent-hub/actions/workflows/ci.yml)

---

## 这是什么？

大多数个人魔改的 QQ 机器人会把聊天主流程、各种娱乐玩法、Python 语音环境、C++ 编译依赖和本地路径全揉在一处——换一台机器就跑不起来，也不敢直接开源。

**QQ Agent Hub** 把整套系统拆分为：
1. **轻量级核心（`@qq-agent-hub/core`）**：仅依赖 Node 22+ 内置能力（含 `node:sqlite`）和 `@modelcontextprotocol/sdk`，**零插件静态依赖**、免编译原生模块，开箱就能用标准 OpenAI 兼容接口聊私聊和群聊。
2. **6 个解耦的可选插件包（`packages/plugin-*`）**：全部默认关闭（`enabled: false`），通过插件钩子（`PluginManager`）与事件总线（`EventBus`）与核心解耦。需要哪个开哪个，不需要的不加载、不报错。

---

## 核心能力 vs 6 个可选插件

### 核心（零插件即可运行）

- **多 Bot 统一中枢**：一份 `hub.config.json` 同时管理 1 ~ N 个 QQ 机器人，共享控场（`GroupDirector` 防群内抢答/复读）与记忆（`FamilyMemory`）。
- **拟人化聊天体验**：内置聊天气泡智能分条与书面标点软化（`splitHumanBubbles` / `humanizeBubbleText`，自动避开代码块、URL 与长列表）、5 档持久化心情状态机与时间衰减（`Mood`：`很难受 → 特别好`，支持 `[心情:+N]` 自更新与 `/mood` 指令）、QQ 黄脸与动画大表情渲染（`Expressive`）。
- **每日日记与多层记忆**：内置按天对话流水、每日总结、长期用户画像与 Agent 笔记（`Digest`），配合会话记忆（`/remember` / `/memory`）与多 Bot 共享记忆（`FamilyMemory`）。
- **标准 OneBot v11 传输**：同时支持正向 WebSocket 与 HTTP 上报/调用，内置消息分片、@ 寻址与多媒体准备（图片/视觉转述/链接摘要）。
- **频率护盾（`Shield`）**：防恶意刷屏与群内外部机器人无限循环，支持关键词/频率规则与白名单。
- **本地 Web 控制台（`127.0.0.1:3099`）**：查看连接状态、动态切换群聊模式（`自由聊天 / 仅 @`）、增删共享记忆、查看插件状态（插件页面随启用状态自动出现）。
- **自检与防泄漏 CLI**：提供 `init`、`check`、`plugin` 与发布前敏感信息扫描 `audit`。

### 6 个可选插件（按需开启）

| 插件 ID | 包名 | 功能说明 | 额外依赖与降级策略 |
| --- | --- | --- | --- |
| `gomoku` | `@qq-agent-hub/plugin-gomoku` | 15×15 群聊/私聊五子棋、PNG 棋盘渲染、多档难度与台词扮演 | **内置纯 JS 搜索引擎（开箱可用）**；可选运行脚本下载 Rapfi（GPLv3）提升棋力；局终发送 `gomoku:match_end` 事件 |
| `sing` | `@qq-agent-hub/plugin-sing` | 群/私聊点歌排队（`SingQueue`）、原唱片段剪辑、AI RVC 翻唱 MCP | 原唱剪辑需 `yt-dlp` + `ffmpeg`；AI 翻唱需自备 Python venv、`rvc_cli` 与 `.pth` 模型；唱完发送 `sing:cover_done` 事件 |
| `voice` | `@qq-agent-hub/plugin-voice` | QQ 语音条 TTS 合成（Qwen DashScope / Breeze）+ 离线 SenseVoice 语音识别 | `sherpa-onnx-node` 位于 `optionalDependencies`，缺失或无编译环境时核心与 TTS 不受影响，ASR 自动跳过 |
| `memewiki` | `@qq-agent-hub/plugin-memewiki` | 离线 SQLite 梗百科检索、热梗学习/拉黑管理与 MCP 查询工具 | 使用 Node 内置 `node:sqlite`，可用 `sync-cnmeme.mjs` 增量同步 |
| `stickers` | `@qq-agent-hub/plugin-stickers` | 14 类情绪分类表情包本地图库 + Vision 过滤群聊自动偷图入库 | 未配置 Vision API Key 时退化为本地图库匹配发图 |
| `social` | `@qq-agent-hub/plugin-social` | 多 Bot 真实 QQ 私聊/小群互动、好友与加群审批、主人近况感知、外部 AI 雷达 | **纯标准 OneBot v11 实现**（无任何私有内核 RPC 注入），自动订阅 `gomoku:match_end` / `sing:cover_done` |

---

## 支持的大模型与引擎

每个机器人都可在各自 `config.json` 中独立指定 `engine.kind`：

| `engine.kind` | 说明 | 是否需要额外工具 |
| --- | --- | --- |
| `openai-api`（**默认**） | 零依赖原生 HTTP `fetch`，兼容 OpenAI、DeepSeek、OpenRouter、SiliconFlow、Ollama、vLLM 等任意 `/v1/chat/completions` 接口 | **否**（开箱即用，支持图片 Vision 与本地 JSON 会话记忆） |
| `claude` | 调用本地 Claude Code CLI | 需本机已安装并登录 `claude` CLI |
| `codex` | 调用本地 Codex CLI | 需本机已安装并登录 `codex` CLI |
| `gemini` / `agy` | 调用 Gemini / Antigravity CLI | 需本机已安装对应 CLI |
| `dsh` | 通过本地 HTTP 路由对接 DeepSeek Harness 桌面端 | 需本机运行兼容接口（原生支持 [SuRanHF/dsh-gui-turn](https://github.com/SuRanHF/dsh-gui-turn) v1.1.0 Bearer 鉴权） |

---

## 5 分钟快速上手

### 第 1 步：准备 Node.js 与 OneBot v11 协议端

1. 安装 **Node.js `>= 22.0.0`**（本项目使用了 Node 内置的 `node:sqlite` 与 `node:test`）。
2. 准备一个 **OneBot v11 QQ 协议端**（如 NapCatQQ、LLOneBot、Lagrange.OneBot 等）。
   > **为什么仓库里不内置 QQ 客户端？** QQ 登录协议端更新频繁且各有开源协议约束，本中枢只对接标准 **OneBot v11**（开启正向 WebSocket 或 HTTP 服务端即可，详见 [docs/onebot-adapters.md](./docs/onebot-adapters.md)）。

### 第 2 步：克隆仓库并安装依赖

```bash
git clone https://github.com/SuRanHF/qq-agent-hub.git
cd qq-agent-hub
npm install
```

### 第 3 步：生成配置并填入 5 个关键字段

```bash
node bin/qq-hub.mjs init
```

该命令会从 `templates/` 生成以下 4 个文件（均已加入 `.gitignore`，不会误上传）：
- `hub.config.json` —— 中枢总控配置（端口、机器人清单、启用的插件列表）
- `bots/bot1/config.json` —— 单个机器人的协议端地址、大模型引擎与权限策略
- `bots/bot1/persona.md` —— 机器人人设系统提示词
- `config/family.json` —— 可选熟人/团队白名单与表达风格模板

打开 `bots/bot1/config.json`，先填写最关键的 **5 个字段**：

```jsonc
{
  "onebot": {
    "mode": "ws",
    "wsUrl": "ws://127.0.0.1:3001",        // ① 你的 OneBot 正向 WebSocket 地址
    "accessToken": ""                      // 如果协议端设置了 Token 请填入
  },
  "engine": {
    "kind": "openai-api",
    "baseUrl": "https://api.openai.com/v1",// ② API Base URL（DeepSeek / Ollama 等均可）
    "apiKey": "",                          // ③ API Key（也可不写文件里，改设环境变量 OPENAI_API_KEY）
    "apiKeyEnv": "OPENAI_API_KEY",
    "model": "gpt-4o-mini"                 // ④ 模型名称
  },
  "policy": {
    "owner": "100000001",                  // ⑤ 管理员（你自己）的 QQ 号
    "allowUsers": ["100000001"],           // 私聊白名单；群策略在 allowGroups / 面板控制
    "defaultGroupMode": "at"               // "at"=仅@回复，"free"=群内自由插话
  }
}
```

### 第 4 步：离线自检并启动

```bash
node bin/qq-hub.mjs check   # 校验配置、引擎参数与插件加载（不会发起网络连接）
node bin/qq-hub.mjs audit   # 扫描是否误填明文密钥或待清理文件
npm start                   # 启动中枢，Web 面板地址：http://127.0.0.1:3099
```

### 第 5 步：按需开启可选插件

```bash
node bin/qq-hub.mjs plugin list            # 查看所有插件安装与启用状态
node bin/qq-hub.mjs plugin enable gomoku   # 开启五子棋插件（修改 hub.config.json）
node bin/qq-hub.mjs plugin disable gomoku  # 关闭五子棋插件
```

重启中枢即可生效；若想在 `hub.config.json` 里传入插件参数（例如 `offlineOnly`、`rapfiDir`、`singDir`），直接在对应插件的 `"options": {}` 对象里配置即可。

---

## 常用聊天指令速查

| 类别 | 指令 / 用法 | 说明 |
| --- | --- | --- |
| 基础 | `/help`、`/status`、`/new` | 查看指令、检查引擎/插件状态、重置会话上下文 |
| 记忆与心情 | `/remember <内容>`、`/memory`、`/forget`、`/mood` | 保存/查看/清空当前会话长期记忆，或查看/调整心情状态机 |
| 群管（管理员） | `/group <at\|free\|chime\|status>` | 切换群回复模式或查看当前设置 |
| 控制（管理员） | `/model <模型名>`、`/grant <none\|media\|full>`、`/mute`、`/recall`、`/selftest` | 会话切模型、工具授权、临时闭嘴/撤回、能力自测 |
| 五子棋（`gomoku`） | `/五子棋 开局 [人机\|双人\|黑\|白] [难度]`、`H8`、`/五子棋 认输` | 也可直接说「陪我下五子棋」触发 |
| 点歌（`sing`） | `/sing <歌名> [-o]`、`/唱歌 <歌名>` | 排队剪辑原唱（`-o`）或本地 RVC AI 翻唱语音条 |
| 语音（`voice`） | `/voice <on\|off\|auto>`、`/dialect <zh\|sh>` | 切换语音条回复与方言提示 |
| 梗/图/社交 | `/查梗 <词>`、`/slang`、`/sticker <情绪>`、`/social`、`同意 #id` | 查梗与管理热梗、抽表情包、审批好友/加群请求 |

---

## 目录结构与安全设计

```text
qq-agent-hub/
├── bin/qq-hub.mjs             # 统一 CLI（start / check / init / plugin / audit）
├── packages/
│   ├── core/                  # 必选核心：引擎、OneBot 传输、插件管理器、管线、Web 面板
│   ├── plugin-gomoku/         # 可选：五子棋对战（含纯 JS 搜索 + 可选 Rapfi 下载脚本）
│   ├── plugin-sing/           # 可选：点歌队列、MCP 服务与 Python 音频管线
│   ├── plugin-voice/          # 可选：TTS 语音条 & 离线 SenseVoice ASR
│   ├── plugin-memewiki/       # 可选：SQLite 离线梗百科 & 热梗词库
│   ├── plugin-stickers/       # 可选：表情包本地库 & Vision 过滤偷图
│   └── plugin-social/         # 可选：多 Bot QQ 互动、请求审批、主人近况 & AI 雷达
├── templates/                 # 初始化模板（hub.config / bot.config / persona / family）
├── docs/                      # 架构、插件 SDK、OneBot 适配器详细文档
└── test/                      # 基于 node:test 的单元与集成测试套件
```

**隐私与安全默认值**：
- Web 控制台仅监听 `127.0.0.1`，不对外网暴露端口。
- `.gitignore` 默认排除 `hub.config.json`、`bots/*/config.json`、`bots/*/persona.md`、`config/family.json`、所有 `.db` / 日志 / 语音音频 / 模型权重。
- 非管理员（非 `owner`）默认运行在受限权限层（`chat_only`）和 `GROUP_POLICY` 下，禁止访问本机文件与执行系统工具。
- 运行 `npm run audit` 可一键校验仓库无误传密钥、真实 QQ 号或模型二进制。

---

## 常见问题 (FAQ)

- **Windows PowerShell 提示 `npm.ps1` 被策略禁止运行怎么办？**
  使用 `npm.cmd install` / `npm.cmd test`，或直接使用 `node bin/qq-hub.mjs ...`。
- **只用默认文字聊天需要安装 Python、CUDA 或 C++ 编译环境吗？**
  **不需要**。核心 `@qq-agent-hub/core` 仅依赖纯 JS 与 Node 22+ 原生模块。只有在你主动启用 `sing`（AI 翻唱 mode=ai）或 `voice`（离线 ASR `sherpa-onnx-node`）时才按需准备对应环境。
- **`npm install` 时 `sherpa-onnx-node` 下载慢或构建失败影响使用吗？**
  不影响。它仅声明在 `plugin-voice` 的 `optionalDependencies` 中；即使安装失败，只要未在配置里开启离线 ASR，核心与 TTS 等全部功能依然正常工作。
- **如何接入多个 QQ 机器人协同？**
  在 `hub.config.json` 的 `bots` 数组中添加 `bot2`、`bot3`（各自分配独立的 `onebot.wsUrl` 端口与 `bots/<id>/config.json`），中枢会自动共享记忆、群历史并调度发言顺序。

---

## 开发、测试与扩展阅读

```bash
npm test            # 运行全部单元与集成测试（覆盖 0 插件与 6 插件全开场景）
npm run audit       # 开源安全与隐私合规审计
npm run check       # 离线检查配置与插件状态
```

- [配套插件：dsh-gui-turn（DeepSeek Harness 桌面端回环桥接插件）](https://github.com/SuRanHF/dsh-gui-turn)
- [架构设计](./docs/architecture.md)
- [插件开发指南（Plugin SDK）](./docs/plugin-development.md)
- [OneBot v11 协议端对接指南](./docs/onebot-adapters.md)
- [贡献指南](./CONTRIBUTING.md)

## 开源协议与第三方声明

- 本项目源码基于 **MIT License** 开源（详见 [LICENSE](./LICENSE)）。
- 可选外部组件（例如自行运行脚本获取的 **Rapfi** GPLv3 五子棋引擎、用户本地自备的 Python RVC 模型权重，以及外部 OneBot QQ 协议端）均**未包含**在本仓库中，使用或二次分发时请遵循各自对应的许可协议。
