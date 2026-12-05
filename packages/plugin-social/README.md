# @qq-agent-hub/plugin-social

多机器人社交联动扩展插件（严格基于标准 OneBot v11 协议实现，不含任何私有客户端 RPC 或封包注入）。

## 包含模块

- **BotSalon（多机器人真实 QQ 互动）**：支持互为 QQ 好友的机器人限轮次私聊，以及在授权小群内按话题自然互动；订阅 `gomoku:match_end` 与 `sing:cover_done` 事件。
- **SocialManager（好友申请与加群审批）**：自动或交由管理员通过 `同意 #id` / `拒绝 #id` 或 Web 面板审批标准 `friend` / `group` 请求，并支持发送推荐好友名片卡（`contact` 消息段）。
- **OwnerPresence（主人在线/休息近况感知）**：识别主人私聊/群聊表达的「去睡觉 / 在忙 / 勿扰」状态并在提问时得体代答，绝不泄露私聊原文。
- **AiRadar（外部 AI 识别雷达与乒乓熔断）**：识别群内高频自动回复或 Markdown 机器人账号，避免无限对话循环；支持在面板标定为「朋友家 AI」友好共聊。
