# AI 翻唱音色面板

本地轻量音色管理与试听面板（仅依赖 Python 标准库），用于导入、备注、切换和试听 RVC 模型（`.pth` + 可选 `.index`）。

## 启动方式

```bash
python packages/plugin-sing/python/panel/server.py
```

启动后访问 `http://127.0.0.1:7799`（可通过环境变量 `SING_PANEL_PORT` 修改端口）。

## 主要功能

| 操作 | 说明 |
| --- | --- |
| 导入模型 | 选择 `.pth`（可同时附带同名 `.index`）导入至 `python/model/` |
| 切换当前音色 | 一键更新 `voice-config.json`，下次点歌翻唱即时生效，无需重启 |
| 试听与变调 | 上传/选择测试音频片段，调整半音移调并对比试听效果 |
| 生产设置 | 开关自动变调与混音母带链（`voice` QQ 语音条优化 / `hifi` 立体声） |
