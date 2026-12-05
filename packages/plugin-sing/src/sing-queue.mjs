import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { singCover } from "./sing-client.mjs";

function cleanSongName(raw) {
  return String(raw ?? "").replace(/^《+|》+$/g, "").trim();
}

function readJsonSafe(file) {
  try {
    if (!file || !existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function firstModelIn(modelDir) {
  try {
    if (!existsSync(modelDir)) return "";
    const pth = readdirSync(modelDir).find((f) => f.toLowerCase().endsWith(".pth"));
    return pth ? pth.slice(0, -4) : "";
  } catch {
    return "";
  }
}

export function findCachedSingFile({ song, mode = "ai", seconds = 30, dshQqRoot = "", homeDir = "", singDir = "", cacheDir = "" } = {}) {
  const root = dshQqRoot ? resolve(dshQqRoot) : "";
  const resolvedSingDir = singDir ? resolve(singDir) : (root ? join(root, "sing") : "");
  const resolvedCacheDir = cacheDir ? resolve(cacheDir) : (root ? join(root, "data", "sing-cache") : "");
  if (!resolvedCacheDir || !existsSync(resolvedCacheDir)) return null;

  const wantAi = mode !== "original";
  let voice = "";
  if (wantAi && resolvedSingDir) {
    const ownCfg = homeDir ? readJsonSafe(join(resolve(homeDir), "sing-voice.json")) : null;
    const sharedCfg = readJsonSafe(join(resolvedSingDir, "voice-config.json"));
    const want = process.env.SING_VOICE_MODEL || ownCfg?.voiceModel || sharedCfg?.voiceModel || "default";
    voice = existsSync(join(resolvedSingDir, "model", `${want}.pth`))
      ? want
      : (firstModelIn(join(resolvedSingDir, "model")) || want);
  }
  const panel = resolvedSingDir ? (readJsonSafe(join(resolvedSingDir, "panel", "settings.json")) ?? {}) : {};
  const mix = wantAi ? (panel.mixStyle === "hifi" ? "hifi" : "voice") : "";

  const keyObj = {
    song: String(song ?? "").trim().toLowerCase(),
    url: "",
    title: "",
    mode: wantAi ? "ai" : "original",
    seconds: Number(seconds) || 30,
    start: "auto",
    pitch: null,
    voice: wantAi ? voice : "",
    plan: null,
    mix,
    engine: "v4",
  };
  const key = createHash("sha1").update(JSON.stringify(keyObj)).digest("hex").slice(0, 16);
  const meta = readJsonSafe(join(resolvedCacheDir, `${key}.json`));
  if (!meta?.file || !existsSync(meta.file)) return null;
  const ttlMs = Number(process.env.SING_CACHE_TTL_HOURS || 168) * 3600_000;
  if (Date.now() - Number(meta.at || 0) > ttlMs) return null;
  return { path: meta.file, title: meta.title || song, mode: wantAi ? "ai" : "original" };
}

/**
 * Hub-wide singing request queue: GPU-safe single concurrency, cache instant-hit, and cooldown guard.
 */
export class SingQueue {
  constructor({
    bots = [],
    singDir = "",
    cacheDir = "",
    groupCooldownMs = 5 * 60_000,
    dedupeMs = 90_000,
    singCoverFn = singCover,
    checkCacheFn = findCachedSingFile,
    bus = null,
    now = Date.now,
    log = null,
  } = {}) {
    this.bots = bots;
    this.singDir = singDir;
    this.cacheDir = cacheDir;
    this.groupCooldownMs = Number(groupCooldownMs ?? 5 * 60_000);
    this.dedupeMs = Number(dedupeMs ?? 90_000);
    this.singCoverFn = singCoverFn;
    this.checkCacheFn = checkCacheFn;
    this.bus = bus;
    this.now = now;
    this.log = log;
    this.queue = [];
    this.running = false;
    this.drainPromise = null;
    this.groupCooldowns = new Map();
    this.recentRequests = new Map();
  }

  #parseScope(scope) {
    const s = String(scope ?? "").trim();
    if (/^g:\d+$/.test(s)) return { kind: "group", gid: s.slice(2), target: { group_id: Number(s.slice(2)) } };
    if (/^p:\d+$/.test(s)) return { kind: "private", uin: s.slice(2), target: { user_id: Number(s.slice(2)) } };
    return null;
  }

  async #deliverVoiceSuccess(bot, parsedScope, scope, song, res, sendOpts = {}) {
    if (bot.store?.isMuted?.(scope) || !bot.transport?.connected) return;
    await bot.sender.sendVoice(parsedScope.target, parsedScope.kind, res.path, sendOpts);
    if (parsedScope.kind === "group") {
      bot.groupHistory?.record?.({
        gid: parsedScope.gid,
        uin: bot.selfId,
        name: bot.displayName,
        text: `[语音] 唱了《${song}》`,
        isBot: true,
      });
    }
    this.bus?.emit?.("sing:cover_done", {
      botId: bot.id,
      botName: bot.displayName,
      song,
      title: res.title || song,
      ...(parsedScope.kind === "group" ? { gid: parsedScope.gid } : {}),
    });
  }

  async enqueue({ botId = "", scope = "", song = "", seconds, mode, ownerly = false, replyToId = null, source = "tool" } = {}) {
    const bot = this.bots.find((b) => b.id === String(botId ?? "").trim());
    if (!bot || !bot.transport?.connected || !bot.sender) {
      return { ok: false, message: "当前没有连线就绪，暂时唱不了" };
    }
    const cleanScope = String(scope ?? "").trim();
    const parsedScope = this.#parseScope(cleanScope);
    if (!parsedScope) return { ok: false, message: "当前聊天框不支持发送语音唱歌" };
    if (bot.store?.isMuted?.(cleanScope)) return { ok: false, muted: true, message: "当前处于静音状态，暂不发语音" };

    const songNorm = cleanSongName(song);
    if (!songNorm) return { ok: false, message: "需要指定一首歌名才行" };

    const t = this.now();
    const dedupeKey = `${bot.id}:${cleanScope}:${songNorm.toLowerCase()}`;
    const prevAt = this.recentRequests.get(dedupeKey) ?? 0;
    if (t - prevAt < this.dedupeMs) {
      return { ok: true, duplicate: true, song: songNorm, message: `《${songNorm}》已经在准备或刚唱过啦，不用重复点` };
    }

    if (!ownerly && parsedScope.kind === "group" && this.groupCooldownMs > 0) {
      const lastGroupAt = this.groupCooldowns.get(cleanScope) ?? 0;
      const elapsed = t - lastGroupAt;
      if (lastGroupAt > 0 && elapsed < this.groupCooldownMs) {
        const waitSec = Math.max(1, Math.ceil((this.groupCooldownMs - elapsed) / 1000));
        return { ok: false, cooldown: true, waitSec, song: songNorm, message: `刚唱过没多久，歇会儿再唱（还需约 ${waitSec} 秒）` };
      }
    }

    this.recentRequests.set(dedupeKey, t);
    if (!ownerly && parsedScope.kind === "group") this.groupCooldowns.set(cleanScope, t);

    const singCfg = bot.config?.voice?.sing ?? {};
    const effMode = mode === "original" || mode === "ai" ? mode : (singCfg.mode ?? "ai");
    const effSeconds = Math.min(90, Math.max(15, Number(seconds ?? singCfg.seconds) || 30));
    const sendOpts = replyToId != null ? { replyToId } : {};

    const cached = typeof this.checkCacheFn === "function"
      ? await Promise.resolve(this.checkCacheFn({
          song: songNorm,
          mode: effMode,
          seconds: effSeconds,
          dshQqRoot: bot.config?.paths?.dshQqRoot,
          homeDir: bot.config?.paths?.homeDir,
          singDir: this.singDir,
          cacheDir: this.cacheDir,
        })).catch(() => null)
      : null;

    if (cached?.path && existsSync(cached.path)) {
      await this.#deliverVoiceSuccess(bot, parsedScope, cleanScope, songNorm, cached, sendOpts);
      return {
        ok: true,
        sentImmediately: true,
        cached: true,
        song: songNorm,
        title: cached.title || songNorm,
        message: `找到之前唱过的《${songNorm}》，已直接发成 QQ 语音条了`,
      };
    }

    const job = { bot, scope: cleanScope, parsedScope, song: songNorm, seconds: effSeconds, mode: effMode, sendOpts, source };
    this.queue.push(job);
    const position = this.queue.length + (this.running ? 1 : 0);
    if (!this.drainPromise) this.drainPromise = this.#drain();

    return {
      ok: true,
      queued: true,
      position,
      song: songNorm,
      message: `已接单开始在后台翻唱《${songNorm}》（队列第 ${position} 位），唱完后会自动发出语音条`,
    };
  }

  async #drain() {
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        const { bot, scope, parsedScope, song, seconds, mode, sendOpts } = job;
        if (bot.store?.isMuted?.(scope) || !bot.transport?.connected) continue;
        try {
          const res = await this.singCoverFn({
            song,
            seconds,
            mode,
            dshQqRoot: bot.config?.paths?.dshQqRoot,
            homeDir: bot.config?.paths?.homeDir,
            singDir: this.singDir,
            cacheDir: this.cacheDir,
            log: bot.log,
          });
          if (res?.ok && res?.path && existsSync(res.path)) {
            await this.#deliverVoiceSuccess(bot, parsedScope, scope, song, res, sendOpts);
          } else {
            this.log?.warn?.("sing queue job failed:", String(res?.reason ?? "unknown").slice(0, 140));
            if (!bot.store?.isMuted?.(scope) && bot.transport?.connected) {
              await bot.sender.sendText(parsedScope.target, parsedScope.kind, `《${song}》这次伴奏没找好，下回换一首唱吧`, sendOpts).catch(() => {});
            }
          }
        } catch (err) {
          this.log?.warn?.("sing queue error:", String(err?.message ?? err).slice(0, 140));
        }
      }
    } finally {
      this.running = false;
      this.drainPromise = null;
    }
  }

  status() {
    return {
      running: this.running,
      queued: this.queue.length,
      items: this.queue.map((j) => ({ botId: j.bot?.id, song: j.song, mode: j.mode, seconds: j.seconds })),
    };
  }

  async idle() {
    if (this.drainPromise) await this.drainPromise;
  }
}
