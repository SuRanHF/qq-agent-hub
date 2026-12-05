# @qq-agent-hub/plugin-memewiki

离线梗百科检索与共享热梗词库插件（基于 `node:sqlite` + 可选外部公开梗百科同步 + MCP 工具）。

## 指令与工具

- `/查梗 <关键词>`、`/梗百科 <关键词>`、`/memewiki <关键词>` — 毫秒离线检索梗条目与用法
- `/slang <list|learn|block|stats>`、`/学梗 <词> <释义>` — 管理群聊黑话/热梗词条与拉黑清单
- MCP Server `memewiki`：`memewiki_lookup`、`memewiki_search`
- 增量同步公开梗百科：`node packages/plugin-memewiki/scripts/sync-cnmeme.mjs`（或在 Web 面板点击「增量同步」）
