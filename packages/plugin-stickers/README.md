# @qq-agent-hub/plugin-stickers

情绪表情包本地图库检索、Web 搜索兜底与视觉智能偷图插件。

## 功能

- **14 类情绪分类与别名归一**（开心、笑哭、点赞、抱抱、加油、惊讶、无语、委屈、生气、害羞、摸鱼、震惊、比心、再见）。
- **智能偷图与质检（`HubStickerStealer`）**：基于 Hub Vision 模型自动过滤截图/二维码/广告，仅收集真正的表情包与梗图并自动生成关键词索引（`_stolen/index.json`）。
- **按标签精准出图**：核心发消息模块在回复出现 `[表情包:情绪词]` 时，通过 `provideStickerPicker` 挑图发出。
- **Web 面板集成**：提供 `/api/stickers` 与 `/api/stickers/file` 预览最近入库表情包。
