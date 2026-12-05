# @qq-agent-hub/plugin-gomoku

15×15 QQ 群聊与私聊五子棋对战插件（支持人机、双人对战、机器人互弈、PNG 棋盘渲染、多档难度与台词扮演）。

## 特性

- **零额外原生依赖即可开箱运行**：内置纯 JavaScript 五子棋棋盘引擎、VCF 算杀与 Negamax 搜索（多档难度：`rookie` 菜鸟 / `easy` 入门 / `normal` 普通 / `master` 大师 / `hell` 地狱）以及纯 Node PNG 棋盘渲染。
- **支持自然语言与斜杠指令**：`/gomoku`、`/五子棋`、`开局`、`H8` 坐标落子、`难度 <档位>`、`棋盘`、`认输`、`暂停`、`继续`、`终止`、`仅主人`、`允许群友`。
- **事件联动**：对局结束时向 Hub `EventBus` 发送 `gomoku:match_end` 事件，供其它可选插件（如 `plugin-social`）订阅战绩讨论。

## 可选外部引擎：Rapfi（GPLv3）

默认已内置纯 JS 搜索引擎。若追求最高棋力（`hell` 档），可自行安装开源 **Rapfi** 引擎（遵守 GPLv3 协议，本 MIT 仓库**不随包捆绑**预编译二进制或权重）：

```bash
node packages/plugin-gomoku/scripts/download-rapfi.mjs
```

或设置环境变量指定可执行文件路径：

```bash
export RAPFI_EXE=/path/to/rapfi
```
