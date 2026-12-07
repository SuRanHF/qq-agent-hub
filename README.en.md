# QQ Agent Hub

[简体中文](./README.md) | English | [llms.txt](./llms.txt)

An open-source, modular multi-bot **QQ Agent Hub** built on **Node.js 22+ (ESM Monorepo)** with a **micro-kernel + optional plugin architecture**. Run the lightweight core on its own for multi-bot QQ chat via standard OneBot v11 and OpenAI-compatible APIs, then toggle Gomoku, AI Singing (RVC), TTS/ASR Voice, offline MemeWiki, Sticker stealing, and multi-bot Social plugins independently on demand — zero mandatory closed-source clients or native C++ build toolchains.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Protocol: OneBot v11](https://img.shields.io/badge/Protocol-OneBot%20v11-00A8E8)](./docs/onebot-adapters.md)
[![CI](https://github.com/SuRanHF/qq-agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/SuRanHF/qq-agent-hub/actions/workflows/ci.yml)

---

## Core Capabilities vs. 6 Optional Plugins

### Core (`@qq-agent-hub/core` — runs standalone with 0 plugins)

- **Multi-bot unified hub**: Manage `1..N` QQ bots from one `hub.config.json` with shared group floor coordination (`GroupDirector`, preventing reply collisions and echo loops) and shared memories (`FamilyMemory`).
- **Built-in human-like chat experience**: Smart chat bubble splitting and punctuation softening (`splitHumanBubbles` / `humanizeBubbleText`, automatically skipping code blocks, URLs, and structured lists), 5-tier persistent mood state machine with half-life decay (`Mood`: supports inline `[心情:+N]` self-updates and `/mood`), and QQ system faces / animated super faces (`Expressive`).
- **Daily diary & multi-layer memory**: Built-in daily JSONL conversation logs, daily summaries, long-term user profiles, and agent notes (`Digest`), paired with session memory (`/remember` / `/memory`) and cross-bot `FamilyMemory`.
- **Standard OneBot v11 transport**: Supports forward WebSocket and HTTP reporting/actions, chunking, `@` resolution, and multimodal input/output preparation.
- **Rate-limit shield (`Shield`)**: Keyword/rate protection and anti-loop guards against external group bots.
- **Local Web Dashboard (`127.0.0.1:3099`)**: View live bot status, toggle group modes (`free` / `at`), manage shared memories, and inspect active plugins.
- **CLI & security audit**: Built-in `init`, `check`, `plugin`, and pre-publish secret/path scanner `audit`.

### 6 Optional Plugins (disabled by default)

| Plugin ID | Package | Features | Optional Dependencies & Fallback |
| --- | --- | --- | --- |
| `gomoku` | `@qq-agent-hub/plugin-gomoku` | 15x15 group/private Gomoku, PNG board rendering, difficulty levels, persona banter | **Pure JS search built in (works out of the box)**; optional Rapfi (GPLv3) download script; emits `gomoku:match_end` |
| `sing` | `@qq-agent-hub/plugin-sing` | Song request queue (`SingQueue`), original clip cutting, AI RVC cover MCP | Original cuts require `yt-dlp` + `ffmpeg`; AI covers require user-supplied Python venv, `rvc_cli`, and `.pth` models; emits `sing:cover_done` |
| `voice` | `@qq-agent-hub/plugin-voice` | QQ voice-message TTS (Qwen DashScope / Breeze) + offline SenseVoice ASR | `sherpa-onnx-node` is in `optionalDependencies`; missing native builds do not break core or TTS (ASR gracefully degrades) |
| `memewiki` | `@qq-agent-hub/plugin-memewiki` | Offline SQLite slang dictionary, hot-slang learning/banlist, MCP query tool | Uses built-in `node:sqlite`; incremental sync via `sync-cnmeme.mjs` |
| `stickers` | `@qq-agent-hub/plugin-stickers` | 14 mood-categorized local sticker packs + Vision-filtered group sticker stealing | Falls back to local sticker library when no Vision API key is set |
| `social` | `@qq-agent-hub/plugin-social` | Multi-bot real QQ DM/group interaction, friend/group request approvals, owner presence, AI radar | **Pure OneBot v11 implementation**; subscribes to `gomoku:match_end` and `sing:cover_done` |

---

## Supported LLM Engines

Each bot can independently choose its `engine.kind` in `config.json`:

| `engine.kind` | Description | Extra Tools Needed |
| --- | --- | --- |
| `openai-api` (**default**) | Zero-dependency native `fetch` adapter for OpenAI, DeepSeek, OpenRouter, SiliconFlow, Ollama, vLLM, or any `/v1/chat/completions` endpoint | **None** (ready out of the box; supports Vision & local JSON session history) |
| `claude` | Invokes local Claude Code CLI | Requires installed & authenticated `claude` CLI |
| `codex` | Invokes local Codex CLI | Requires installed & authenticated `codex` CLI |
| `gemini` / `agy` | Invokes Gemini / Antigravity CLI | Requires installed CLI |
| `dsh` | Connects to DeepSeek Harness desktop via loopback HTTP route | Companion plugin **[SuRanHF/dsh-gui-turn](https://github.com/SuRanHF/dsh-gui-turn)** (auto-reads `gui-turn.endpoint.json` with v1.1.0 Bearer token) |

---

## 5-Minute Quickstart

1. **Prerequisites**: **Node.js `>= 22.0.0`** and a **OneBot v11** QQ adapter (NapCatQQ, LLOneBot, Lagrange.OneBot, etc.; see [docs/onebot-adapters.md](./docs/onebot-adapters.md)).
2. **Clone & install**:
   ```bash
   git clone https://github.com/SuRanHF/qq-agent-hub.git
   cd qq-agent-hub
   npm install
   ```
3. **Initialize config templates** (all generated secret/runtime paths are in `.gitignore`):
   ```bash
   node bin/qq-hub.mjs init
   ```
   Edit the 5 key fields in `bots/bot1/config.json`: `onebot.wsUrl` (`ws://127.0.0.1:3001`), `onebot.accessToken`, `engine.baseUrl`, `engine.apiKey` (or env `OPENAI_API_KEY`) + `engine.model`, and `policy.owner` (admin QQ number, e.g. `100000001`).
4. **Verify offline & start**:
   ```bash
   node bin/qq-hub.mjs check
   node bin/qq-hub.mjs audit
   npm start
   ```
5. **Enable optional plugins on demand**:
   ```bash
   node bin/qq-hub.mjs plugin list
   node bin/qq-hub.mjs plugin enable gomoku
   ```

---

## Chat Commands Cheat Sheet

| Category | Command | Purpose |
| --- | --- | --- |
| General | `/help`, `/status`, `/new` | Show help, check engine/plugin status, reset session |
| Memory & Mood | `/remember <text>`, `/memory`, `/forget`, `/mood` | Save/view/clear session memories, inspect or adjust mood tier |
| Group Admin | `/group <at\|free\|chime\|status>` | Switch group reply mode or inspect group state |
| Owner Control | `/model <name>`, `/grant <none\|media\|full>`, `/mute`, `/recall`, `/selftest` | Per-session model switch, tool grant, mute/recall, self-test |
| Gomoku (`gomoku`) | `/五子棋 开局`, `H8`, `/五子棋 认输` | Start match, play move, or resign |
| Singing (`sing`) | `/sing <title> [-o]`, `/唱歌 <title>` | Queue original clip (`-o`) or local RVC AI cover |
| Voice (`voice`) | `/voice <on\|off\|auto>`, `/dialect <zh\|sh>` | Toggle voice replies and dialect hints |
| Meme / Sticker / Social | `/查梗 <word>`, `/slang`, `/sticker <mood>`, `/social`, `同意 #id` | Lookup slang, pick stickers, handle friend/group approvals |

---

## Directory Structure & Security

```text
qq-agent-hub/
├── bin/qq-hub.mjs             # CLI (start / check / init / plugin / audit)
├── packages/
│   ├── core/                  # Mandatory core: engines, OneBot v11 transport, PluginManager, Web Dashboard
│   ├── plugin-gomoku/         # Optional: 15x15 Gomoku + pure JS search + optional Rapfi downloader
│   ├── plugin-sing/           # Optional: SingQueue, MCP server & Python RVC pipeline
│   ├── plugin-voice/          # Optional: TTS + optional offline SenseVoice ASR
│   ├── plugin-memewiki/       # Optional: SQLite offline slang wiki
│   ├── plugin-stickers/       # Optional: 14-mood sticker library & Vision stealer
│   └── plugin-social/         # Optional: Multi-bot QQ social, approvals, owner presence, AI radar
├── templates/                 # Config & persona templates
├── docs/                      # Architecture, Plugin SDK, OneBot adapters
└── test/                      # node:test suite
```

- Web Dashboard binds strictly to `127.0.0.1`.
- Non-owner users run under `chat_only` and `GROUP_POLICY` without host shell or file tools.

---

## Development & Links

```bash
npm test       # Run all unit & integration tests (0-plugin and 6-plugin modes)
npm run audit  # Security & leak scan
npm run check  # Offline config & plugin check
```

- Companion DSH plugin: [SuRanHF/dsh-gui-turn](https://github.com/SuRanHF/dsh-gui-turn)
- [Architecture (docs/architecture.md)](./docs/architecture.md)
- [Plugin SDK (docs/plugin-development.md)](./docs/plugin-development.md)
- [OneBot v11 Adapters (docs/onebot-adapters.md)](./docs/onebot-adapters.md)

## License

- Source code is licensed under the **MIT License** ([LICENSE](./LICENSE)).
- Optional third-party binaries or model weights (such as GPLv3 Rapfi, user-supplied Python RVC `.pth` checkpoints, and external OneBot adapters) are **not** bundled in this repository and remain subject to their respective licenses.
