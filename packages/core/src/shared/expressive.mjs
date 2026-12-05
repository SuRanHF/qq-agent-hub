import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Core expressive message formatting: QQ system faces, animated big-faces, `@mentions`,
 * `[稍等:秒数]` defer tags, `[表情包:...]` tag extraction, and ExpressGate rate-limiting.
 */
const FALLBACK_FACES = {
  微笑: 14, 呲牙: 13, 哈哈: 13, 偷笑: 20, 白眼: 22, 委屈: 106, 流泪: 5, 大哭: 9, 害羞: 6, 得意: 4, 疑问: 32,
  尴尬: 10, 捂脸: 264, 笑哭: 182, 破涕为笑: 182, 哭笑: 182, 吃瓜: 271, 汪汪: 277, 狗头: 277, 摸鱼: 285, 暗中观察: 269, 我酸了: 273,
  比心: 319, 嫌弃: 323, 喵喵: 307, 晚安: 384, 无语: 462, 鼓掌: 99, OK: 124, 耶: 355, 可怜: 111, 难过: 15, 惊讶: 0, 震惊: 180,
  坏笑: 101, 奸笑: 101, 擦汗: 97, 流汗: 27, 睡: 8, 困: 25, 哈欠: 104, 敬礼: 282, 托腮: 212, 头秃: 267, 问号脸: 268, emm: 270,
  呵呵哒: 272, 生气: 326, 拜托: 353, 庆祝: 320, 打call: 311, 哦哟: 266, 辣眼睛: 265, 面无表情: 284, 沧桑: 263, 爱心: 66, 强: 76,
  赞: 76, 胜利: 79, 抱拳: 118, 拥抱: 49, 抱抱: 49, 亲亲: 109, 调皮: 12, 发呆: 3, 撇嘴: 1, 可爱: 21, 傲慢: 23, 惊恐: 26, 憨笑: 28,
  悠闲: 29, 奋斗: 30, 嘘: 33, 晕: 34, 衰: 36, 敲打: 38, 再见: 39, 抠鼻: 98, 鄙视: 105, 快哭了: 107, 阴险: 108, 吓: 110, 咖啡: 60,
  玫瑰: 63, 舔屏: 339,
};

const FALLBACK_SUPER_FACES = {
  流泪: 5, 太阳: 74, 月亮: 75, 戳一戳: 181, 打call: 311, 变形: 312, 仔细分析: 314, 菜汪: 317, 崇拜: 318, 比心: 319, 庆祝: 320,
  吃糖: 324, 惊吓: 325, 花朵脸: 337, 我想开了: 338, 舔屏: 339, 打招呼: 341, 酸Q: 342, 我方了: 343, 大怨种: 344, 红包多多: 345,
  你真棒棒: 346, 坚强: 349, 贴贴: 350, 敲敲: 351, 骰子: 358, 摇骰子: 358, 包剪锤: 359, 石头剪刀布: 359, 猜拳: 359,
  亲亲: 360, 狗狗笑哭: 361, 好兄弟: 362, 狗狗可怜: 363, 超级赞: 364, 狗狗生气: 365, 芒狗: 366, 狗狗疑问: 367, 奥特笑哭: 368,
  彩虹: 369, 祝贺: 370, 冒泡: 371, 气呼呼: 372, 忙: 373, 波波流泪: 374, 超级鼓掌: 375, 跺脚: 376, 嗨: 377, 企鹅笑哭: 378,
  企鹅流泪: 379, 真棒: 380, 路过: 381, emo: 382, 企鹅爱心: 383, 太赞了: 389, 狼狗: 396, 抛媚眼: 397, 超级ok: 398, tui: 399,
  快乐: 400, 超级转圈: 401, 闪亮登场: 404, 好运来: 405, 姐是女王: 406, 我听听: 407, 臭美: 408, 送你花花: 409, 么么哒: 410,
  一起嗨: 411, 开心: 412, 摇起来: 413, 撇嘴: 450, 我吗: 458, 优雅: 459, 硬撑: 460, 宕机: 461, 无语: 462, 马上到: 464,
  羞羞哒: 466, 摇花手: 467, 心动: 472, 给你一拳: 474, 干饭: 475, 不是吧: 476, 你懂的: 477, 对的对的: 478, 不对不对: 479,
  秋秋赏月: 500, 秋秋之约: 501, 秋秋泛舟: 502, 王者再战: 515,
};

const RESERVED_TAGS = new Set([
  "pass", "语音", "文字", "唱歌", "哼歌", "拍一拍", "点赞", "疑似ai",
  "大表情", "超级表情", "bigface", "稍等", "等", "贴表情",
  "终止五子棋", "停止五子棋", "结束五子棋",
]);

let faceMap = null;
let superFaceMap = null;
let superFaceIds = null;

function loadCatalogData() {
  if (faceMap && superFaceMap && superFaceIds) return { faceMap, superFaceMap, superFaceIds };
  faceMap = { ...FALLBACK_FACES };
  superFaceMap = { ...FALLBACK_SUPER_FACES };
  superFaceIds = new Set(Object.values(FALLBACK_SUPER_FACES).map(String));
  const catalogPath = process.env.QQ_FACE_CATALOG_FILE
    || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "SnowLuma", "data", "sys-face-catalog.json") : "");
  try {
    if (catalogPath && existsSync(catalogPath)) {
      const j = JSON.parse(readFileSync(catalogPath, "utf8"));
      for (const p of j.packs ?? []) {
        const packName = String(p.packName ?? "");
        const inFacePack = /黄脸|超级表情|汪汪|喜花妮|企鹅|噗噗星人|MagicFace/.test(packName);
        for (const e of p.emojis ?? []) {
          const sid = String(e.qSid ?? "").trim();
          if (!/^\d+$/.test(sid)) continue;
          const idNum = Number(sid);
          const name = String(e.qDes ?? "").replace(/^\//, "").trim();
          const aliases = Array.isArray(e.emojiNameAlias) ? e.emojiNameAlias.map((a) => String(a ?? "").trim()).filter(Boolean) : [];
          const isSuper = e.aniStickerType != null && Number(e.aniStickerType) > 0;
          if (inFacePack) {
            if (name && faceMap[name] === undefined) faceMap[name] = idNum;
            for (const a of aliases) if (faceMap[a] === undefined) faceMap[a] = idNum;
          }
          if (isSuper) {
            superFaceIds.add(sid);
            if (name && superFaceMap[name] === undefined) superFaceMap[name] = idNum;
            for (const a of aliases) if (superFaceMap[a] === undefined) superFaceMap[a] = idNum;
          }
        }
      }
    }
  } catch {}
  return { faceMap, superFaceMap, superFaceIds };
}

export function faces() { return loadCatalogData().faceMap; }
export function superFaces() { return loadCatalogData().superFaceMap; }
export function isSuperFaceId(id) { const s = String(id ?? "").trim(); return Boolean(s && loadCatalogData().superFaceIds.has(s)); }

export function resolveSuperFace(name) {
  const raw = String(name ?? "").replace(/^[/#]+/, "").trim();
  if (!raw) return null;
  const map = superFaces();
  if (map[raw] !== undefined) return map[raw];
  const low = raw.toLowerCase();
  const entries = Object.entries(map);
  const exactCi = entries.find(([k]) => k.toLowerCase() === low);
  if (exactCi) return exactCi[1];
  const fuzzy = entries
    .filter(([k]) => k.toLowerCase().includes(low) || low.includes(k.toLowerCase()))
    .sort((a, b) => Math.abs(a[0].length - raw.length) - Math.abs(b[0].length - raw.length));
  return fuzzy.length ? fuzzy[0][1] : null;
}

export const DEFAULT_STYLE = { stickerEvery: 6, faceEvery: 5, quote: "normal", atEvery: 6, taste: "" };

export function styleOf(floor, selfId, fallbackName = "default") {
  const m = floor?.member?.(selfId);
  return { ...DEFAULT_STYLE, ...(m?.style ?? {}), name: m?.name ?? fallbackName };
}

export function expressHint(style, { group, optional = false, hasStickers = true }) {
  const often = (n) => (n <= 3 ? "常带" : n <= 6 ? "偶尔带" : "很少带");
  const face = optional ? "看心情" : often(style.faceEvery);
  const sticker = optional ? "看心情" : often(style.stickerEvery);
  const parts = [];
  if (hasStickers) parts.push(`表情包写 [表情包:情绪词]（${sticker}，可单独发图）`);
  parts.push(`文字里可带 [表情:捂脸]（${face}，纯语音少带）`);
  parts.push("单独发 QQ 自带动画大表情写 [大表情:摇花手|给你一拳|比心|贴贴|庆祝|宕机|骰子]（偶尔用，会单独成条发大动画）");
  if (group) parts.push("群里点人写 @名字（别每句都 @）");
  return `【表达】${parts.join("；")}。顺手才带，别硬凑。`;
}

const MARK_FACE = /\[(?:表情|face)\s*[:：]\s*([^\]\n]{1,12})\]/gi;
const MARK_BIG_FACE = /\[(?:大表情|超级表情|bigface)\s*[:：]\s*([^\]\n]{1,16})\]/gi;
const MARK_DEFER = /\[(?:稍等|等)\s*[:：]\s*(\d{1,3})\s*(?:秒|s)?\]/gi;
const MARK_BARE_TAG = /\[([^\]\n:：\s]{1,8})\]/g;
const MARK_STICKER = /\[(?:表情包|sticker)\s*[:：]\s*([^\]\n]{1,16})\]/gi;

export function hasFaceMark(text) {
  const s = String(text ?? "");
  if (MARK_FACE.test(s)) { MARK_FACE.lastIndex = 0; return true; }
  MARK_FACE.lastIndex = 0;
  const map = faces();
  for (const m of s.matchAll(MARK_BARE_TAG)) {
    const tag = m[1].trim();
    if (!RESERVED_TAGS.has(tag.toLowerCase()) && map[tag] !== undefined) return true;
  }
  return false;
}

export function takeStickers(text) {
  const tags = [];
  const rest = String(text ?? "").replace(MARK_STICKER, (_, t) => { tags.push(t.trim()); return ""; }).replace(/[ \t]{2,}/g, " ").trim();
  return { text: rest, tags };
}

export function takeBigFaces(text) {
  const bigFaces = [];
  const rest = String(text ?? "").replace(MARK_BIG_FACE, (_, t) => {
    const name = t.trim();
    if (name) bigFaces.push(name);
    return "";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return { text: rest, bigFaces };
}

export function takeDeferMark(text) {
  let deferSec = 0;
  const rest = String(text ?? "").replace(MARK_DEFER, (_, num) => {
    const n = Number(num);
    if (Number.isFinite(n) && n > 0) deferSec = Math.max(3, Math.min(60, Math.round(n)));
    return "";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return { text: rest, deferSec };
}

export function speakable(text) {
  const map = faces();
  return String(text ?? "")
    .replace(MARK_FACE, "")
    .replace(MARK_BIG_FACE, "")
    .replace(MARK_DEFER, "")
    .replace(MARK_BARE_TAG, (full, inner) => {
      const t = inner.trim();
      return !RESERVED_TAGS.has(t.toLowerCase()) && map[t] !== undefined ? "" : full;
    })
    .replace(MARK_STICKER, "")
    .replace(/@(?=\S)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function lookupFaceId(name, map) {
  const key = String(name ?? "").trim();
  if (!key) return undefined;
  if (map[key] !== undefined) return map[key];
  const low = key.toLowerCase();
  const ci = Object.entries(map).find(([k]) => k.toLowerCase() === low);
  if (ci) return ci[1];
  return resolveSuperFace(key) ?? undefined;
}

export function toSegments(text, { resolveAt, allowFace = true, inlineSmall = false } = {}) {
  const segs = [];
  const map = faces();
  const pushText = (t) => { if (t) segs.push({ type: "text", data: { text: t } }); };
  const pushFace = (id) => {
    const data = { id: String(id) };
    if (inlineSmall && isSuperFaceId(id)) data.large = false;
    segs.push({ type: "face", data });
  };
  const re = /\[(?:表情|face)\s*[:：]\s*([^\]\n]{1,12})\]|\[([^\]\n:：\s]{1,8})\]|@([^\s@，,。！!？?：:、]{1,16})/gi;
  let last = 0;
  let m;
  const s = String(text ?? "").replace(MARK_BIG_FACE, "").replace(MARK_DEFER, "");
  while ((m = re.exec(s))) {
    pushText(s.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      const id = lookupFaceId(m[1], map);
      if (allowFace && id !== undefined) pushFace(id);
      continue;
    }
    if (m[2] !== undefined) {
      const tag = m[2].trim();
      const id = !RESERVED_TAGS.has(tag.toLowerCase()) ? (map[tag] ?? lookupFaceId(tag, map)) : undefined;
      if (id !== undefined) {
        if (allowFace) pushFace(id);
      } else {
        pushText(m[0]);
      }
      continue;
    }
    const uin = resolveAt?.(m[3]);
    if (uin) segs.push({ type: "at", data: { qq: String(uin) } });
    else pushText(m[0]);
  }
  pushText(s.slice(last));
  const out = [];
  for (const g of segs) {
    const prev = out[out.length - 1];
    if (g.type === "text" && prev?.type === "at") out.push({ type: "text", data: { text: " " + g.data.text.replace(/^\s+/, "") } });
    else if (g.type === "text" && prev?.type === "text") prev.data.text += g.data.text;
    else out.push(g);
  }
  if (out[0]?.type === "text") out[0].data.text = out[0].data.text.replace(/^\s+/, "");
  const end = out[out.length - 1];
  if (end?.type === "text") end.data.text = end.data.text.replace(/\s+$/, "");
  return out.filter((g) => g.type !== "text" || g.data.text);
}

export class ExpressGate {
  constructor({ jitter = 0 } = {}) {
    this.state = new Map();
    this.jitter = Number(jitter) || 0;
  }
  s(key) {
    if (!this.state.has(key)) this.state.set(key, { face: 99, bigFace: 99, sticker: 99, at: 99 });
    return this.state.get(key);
  }
  allow(key, style, wants) {
    const st = this.s(key);
    if (st.bigFace === undefined) st.bigFace = 99;
    const stickerEvery = wants.incomingSticker
      ? Math.max(1, Math.ceil((style.stickerEvery ?? 3) / 2))
      : style.stickerEvery;
    const bigEvery = Math.max(2, Number(style.bigFaceEvery ?? style.faceEvery ?? 4));
    const ok = {
      face: wants.face && st.face >= style.faceEvery - 1,
      bigFace: Boolean(wants.bigFace) && st.bigFace >= bigEvery - 1,
      sticker: wants.sticker && st.sticker >= stickerEvery - 1,
      at: Boolean(wants.at),
    };
    if (wants.forceSticker) ok.sticker = true;
    if (wants.forceBigFace) ok.bigFace = true;
    if (this.jitter > 0 && ok.sticker && !wants.forceSticker) {
      if (Math.random() < this.jitter) ok.sticker = false;
    }
    st.face = ok.face ? 0 : st.face + 1;
    st.bigFace = ok.bigFace ? 0 : st.bigFace + 1;
    st.sticker = ok.sticker ? 0 : st.sticker + 1;
    st.at = ok.at ? 0 : st.at + 1;
    return ok;
  }
}

export function stickerSegment(file) {
  return { type: "image", data: { file: "file:///" + file.replace(/\\/g, "/").replace(/^\//, ""), sub_type: 1, summary: "[动画表情]" } };
}

export function existsFile(f) {
  try { return existsSync(f) && statSync(f).size > 0; } catch { return false; }
}
