# @qq-agent-hub/plugin-voice

QQ 语音条合成（TTS）与离线语音转文字（ASR）可选插件。

## 支持能力

- **TTS 语音条回复**：
  - `qwen`：阿里百炼 DashScope Qwen-Audio-TTS（支持自然语言指令、方言与音色）
  - `cloud` / `local`：Breeze TTS Cloud / 本地流式服务
  - 支持 `/voice <on|off|auto>` 与 `/dialect <zh|sh>` 切换方言与触发策略
- **ASR 离线语音识别（可选依赖 `sherpa-onnx-node`）**：
  - `sherpa-onnx-node` 列在 `optionalDependencies` 中，无 C++ 编译环境或跳过可选依赖安装时核心完全不受影响。
  - 将 SenseVoice ONNX 模型目录放入 `SENSEVOICE_MODEL_DIR`（默认 `~/.qq-agent-hub/models/sensevoice-onnx`）。
