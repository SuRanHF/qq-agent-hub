# @qq-agent-hub/plugin-sing

QQ 群聊与私聊点歌、原唱剪辑与 AI RVC 翻唱队列插件（含 MCP Server 与本地 Python 后处理管线）。

## 功能

- **排队调度与缓存（`SingQueue`）**：护显卡单并发队列、防刷冷却与 SHA-1 结果缓存秒发。
- **自然语言点歌 + 指令 + MCP 工具**：支持 `/sing <歌名>`、`/唱歌 <歌名>`、`给我唱首……`、`[唱歌:歌名]` 暗标，以及 MCP `sing_request` / `sing_probe` / `sing_search` / `sing_cover`。
- **原唱模式无需 GPU / 模型**：只要系统安装 `yt-dlp` 与 `ffmpeg`，`mode: "original"` 即可直接剪辑发送原唱片段。

## 可选本地 AI 翻唱（RVC）环境配置

本仓库仅包含 MIT 协议的胶水与音频后处理脚本，**不包含** `venv/`、PyTorch、RVC 模型权重（`.pth`/`.index`/`.ckpt`）或分离权重。

如需启用 `mode: "ai"`：

1. 在 `packages/plugin-sing/python/` 下建立虚拟环境并安装依赖：
   ```bash
   python -m venv packages/plugin-sing/python/venv
   # Windows: packages/plugin-sing/python/venv/Scripts/pip install -r packages/plugin-sing/python/requirements.txt
   # Linux/macOS: packages/plugin-sing/python/venv/bin/pip install -r packages/plugin-sing/python/requirements.txt
   ```
2. 自行准备开源 RVC 推理代码放入 `python/rvc_cli/`，并将你自己的音色模型放入 `python/model/<name>.pth`（参考 `python/voice-config.example.json` 配置 `voice-config.json` 或环境变量 `SING_VOICE_MODEL`）。
3. 音色管理面板：`python packages/plugin-sing/python/panel/server.py`（默认端口 `7799`）。
