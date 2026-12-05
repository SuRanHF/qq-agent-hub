import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { askVision, fetchImage, mediaType } from "@qq-agent-hub/core/image-caption";
import { searchWebImages } from "@qq-agent-hub/core/image-search";

export const TAG_ALIASES = {
  开心: ["开心", "高兴", "快乐", "大笑", "欢呼", "happy", "joy", "耶", "好耶", "乐"],
  笑哭: ["笑哭", "破防", "哈哈", "草", "抽象", "绷不住", "爆笑", "滑稽", "lol", "haha"],
  点赞: ["点赞", "赞", "强", "厉害", "牛", "666", "respect", "棒", "ok", "收到"],
  比心: ["比心", "爱你", "么么", "贴贴", "喜欢", "heart", "love", "笔芯"],
  抱抱: ["抱抱", "摸摸", "安慰", "乖", "hug", "pat", "心疼"],
  加油: ["加油", "冲", "奥利给", "打气", "fighting", "期待", "冲鸭"],
  惊讶: ["惊讶", "惊", "啊这", "离谱", "吓", "shock", "omg", "震撼", "问号", "迷惑"],
  震惊: ["震惊", "瞳孔地震", "大受震撼", "卧槽", "呆", "石化"],
  无语: ["无语", "流汗", "地铁老人", "尴尬", "麻了", "摊手", "speechless", "沉默"],
  委屈: ["委屈", "哭哭", "泪目", "难受", "呜呜", "sad", "emo", "可怜"],
  生气: ["生气", "怒", "打你", "拳头", "烦死了", "angry", "暴躁"],
  害羞: ["害羞", "脸红", "社死", "不好意思", "shy", "捂脸"],
  摸鱼: ["摸鱼", "困", "躺平", "摆烂", "下班", "睡觉", "tired", "困倦"],
  再见: ["再见", "拜拜", "晚安", "早安", "溜了", "bye"],
};

export const MOOD_FALLBACK = {
  happy: "开心",
  angry: "生气",
  sad: "委屈",
  shy: "害羞",
  tired: "摸鱼",
  shocked: "震惊",
};

const TAG_LOOKUP = new Map();
for (const [std, aliases] of Object.entries(TAG_ALIASES)) {
  TAG_LOOKUP.set(std.toLowerCase(), std);
  for (const a of aliases) TAG_LOOKUP.set(String(a).toLowerCase(), std);
}

export function normalizeTag(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  if (TAG_LOOKUP.has(s)) return TAG_LOOKUP.get(s);
  for (const [alias, std] of TAG_LOOKUP.entries()) {
    if (alias.length >= 2 && s.includes(alias)) return std;
  }
  return "";
}

function walkImages(dir, tagName = "", out = []) {
  if (!dir || !existsSync(dir)) return out;
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.startsWith(".")) continue;
        walkImages(p, tagName || ent.name, out);
      } else if (/\.(gif|png|jpe?g|webp)$/i.test(ent.name)) {
        out.push({ file: p, name: ent.name, tag: tagName || "misc", mtimeMs: statSync(p).mtimeMs });
      }
    }
  } catch {}
  return out;
}

export function listRecentStickers(stickersRoot, limit = 24) {
  const root = stickersRoot ? resolve(stickersRoot) : "";
  if (!root || !existsSync(root)) return [];
  const rows = [];
  try {
    for (const botDir of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const imgs = walkImages(join(root, botDir.name));
      for (const img of imgs) rows.push({ bot: botDir.name, tag: img.tag, file: img.file, mtimeMs: img.mtimeMs });
    }
  } catch {}
  return rows.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Math.max(1, Number(limit) || 24));
}

export async function searchBaidu(tag, count = 8) {
  const q = `${tag || "搞笑"} 表情包`;
  return searchWebImages(q, count);
}

export async function verifySticker(url, { vision = {} } = {}) {
  const buf = await fetchImage(url, { timeoutMs: 10_000 });
  if (!buf || buf.length < 4096 || buf.length > 2 * 1024 * 1024) return null;
  const mime = mediaType(buf);
  if (!mime) return null;
  if (!vision?.apiKey) return { buf, ext: mime.split("/")[1].replace("jpeg", "jpg") };
  const verdict = await askVision(
    buf,
    "这张图是不是适合做聊天表情包/梗图？只回答 YES 或 NO。",
    { vision, timeoutMs: 15_000 }
  ).catch(() => "YES");
  if (/^NO\b/i.test(String(verdict ?? "").trim())) return null;
  return { buf, ext: mime.split("/")[1].replace("jpeg", "jpg") };
}

export class StickerLibrary {
  constructor({ dir, log } = {}) {
    this.dir = resolve(dir || "./stickers");
    this.log = log;
    this._stolenIdx = null;
    this._banCache = null;
  }

  blacklist() {
    if (this._banCache) return this._banCache;
    const f = join(this.dir, "blacklist.json");
    try {
      const arr = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [];
      this._banCache = new Set(Array.isArray(arr) ? arr.map(String) : []);
    } catch {
      this._banCache = new Set();
    }
    return this._banCache;
  }

  ban(hashOrFile) {
    const h = String(hashOrFile ?? "").replace(/^stolen-/, "").replace(/\.[^.]+$/, "").trim();
    if (!h) return false;
    const set = this.blacklist();
    set.add(h);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, "blacklist.json"), JSON.stringify([...set], null, 2) + "\n", "utf8");
    return true;
  }

  #readStolenIndex() {
    if (this._stolenIdx) return this._stolenIdx;
    const idxFile = join(this.dir, "_stolen", "index.json");
    try {
      const j = existsSync(idxFile) ? JSON.parse(readFileSync(idxFile, "utf8")) : {};
      this._stolenIdx = Array.isArray(j?.items) ? j.items : (Array.isArray(j) ? j : []);
    } catch {
      this._stolenIdx = [];
    }
    return this._stolenIdx;
  }

  pick({ tag = "", mood = null, q = "" } = {}) {
    const rawTag = String(tag || q || "").trim();
    const std = normalizeTag(rawTag)
      || (mood?.label && MOOD_FALLBACK[mood.label])
      || rawTag;

    const candidates = [];
    const banSet = this.blacklist();

    // 1. Check stolen index metadata first if keyword/caption match exists
    const idxItems = this.#readStolenIndex();
    for (const item of idxItems) {
      if (!item?.file) continue;
      const hash = item.file.replace(/^stolen-/, "").replace(extname(item.file), "");
      if (banSet.has(hash)) continue;
      const itemTag = normalizeTag(item.tag) || item.tag;
      const textMatch = rawTag && (
        String(item.caption || "").includes(rawTag)
        || (Array.isArray(item.words) && item.words.some((w) => w.includes(rawTag) || rawTag.includes(w)))
      );
      if (textMatch || (std && itemTag === std)) {
        const p = join(this.dir, "_stolen", item.tag || std || "misc", item.file);
        if (existsSync(p)) candidates.push({ file: p, tag: item.tag || std, source: "stolen" });
      }
    }

    // 2. Own tag folder + _stolen/<std>
    if (std) {
      for (const dir of [join(this.dir, std), join(this.dir, "_stolen", std)]) {
        for (const img of walkImages(dir, std)) candidates.push({ file: img.file, tag: std, source: "local" });
      }
    }

    // 3. Fallback to any image inside library
    if (!candidates.length) {
      for (const img of walkImages(this.dir)) {
        candidates.push({ file: img.file, tag: img.tag, source: "any" });
      }
    }

    if (!candidates.length) return null;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
}
