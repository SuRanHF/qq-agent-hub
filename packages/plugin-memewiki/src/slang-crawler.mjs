/**
 * 梗的联网来源（模块 A · 路 4）。
 *
 * 两个能力：
 *   ① searchOne(word)  搜生词释义（DuckDuckGo html 版，实测可直连、无验证码）
 *   ② hotTopics()      拉 B站热搜 + 贴吧热议榜，交给 flash 洗榜
 *
 * 都只用 behavior.vision 里已配好的 flash 模型（deepseek-v4.1-flash-1017）做提炼，
 * 不额外引入 key。
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

async function getText(url, { timeoutMs = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9" } });
    if (!res.ok) throw new Error("http " + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function stripHtml(html) {
  return String(html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** 从搜索结果里挑出含这个词的短句，作为「别人的解释」喂给 flash。 */
export function extractSnippets(html, word, limit = 6) {
  // 先把块级标签变成换行，别让整页挤成一句
  const blocked = String(html ?? "")
    .replace(/<\/?(p|div|br|li|h[1-6]|tr|td|section|article)[^>]*>/gi, "\n");
  const text = stripHtml(blocked);
  const out = [];
  const seen = new Set();
  for (const seg of text.split(/[。！？；\n]/)) {
    const s = seg.trim();
    if (!s.includes(word)) continue;
    if (s.length < 8 || s.length > 140) continue;
    if (/验证码|登录|注册|广告|下载APP/.test(s)) continue;
    const k = s.slice(0, 16);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/** 纯文本调 flash（复用 vision 的 baseUrl/apiKey/model）。 */
async function askFlash(prompt, { baseUrl, apiKey, model, timeoutMs = 30000, maxTokens = 800 } = {}) {
  if (!baseUrl || !apiKey) throw new Error("没配 flash 模型");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(String(baseUrl).replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: maxTokens,   // flash 先输出 reasoning，给少了 content 会是空
      }),
    });
    if (!res.ok) throw new Error("flash http " + res.status);
    const j = await res.json();
    return String(j?.choices?.[0]?.message?.content ?? "").trim();
  } finally {
    clearTimeout(timer);
  }
}

export function createSlangCrawler({ vision = {}, log } = {}) {
  const cfg = {
    baseUrl: vision.baseUrl,
    apiKey: vision.apiKey,
    model: vision.visionModel ?? vision.model ?? "gpt-4o-mini",
  };
  const logx = log ?? { info() {}, warn() {} };

  /** 搜一个词：返回 { ok, word, meaning, example, vibe } */
  async function searchOne(word) {
    const w = String(word ?? "").trim();
    if (!w) return { ok: false, word: w };
    try {
      // DDG 结果偶尔会空，360 兜底（实测两个都能直连、无验证码）
      const q = encodeURIComponent(w + " 网络用语 意思 出处");
      let snips = [];
      for (const src of ["https://html.duckduckgo.com/html/?q=", "https://www.so.com/s?q="]) {
        try {
          const html = await getText(src + q);
          snips = extractSnippets(html, w);
        } catch { snips = []; }
        if (snips.length >= 2) break;
      }
      if (!snips.length) return { ok: false, word: w, why: "搜不到相关摘要" };
      const prompt = [
        `下面是网上对「${w}」的说明。如果它是真实存在的网络用语/梗，按格式提炼；如果只是人名、公司、广告或普通词，只输出 NO。`,
        "1) 一句大白话释义（20 字内，像跟朋友解释那样）",
        "2) 一句自然怎么用的例句（15 字内，口语）",
        "3) 适用氛围：自嘲/吐槽/附和/整活 里选一个",
        "如果这些摘要说的只是人名、公司、广告、或根本不是网络用语，第一行只输出 NO。",
        "",
        "格式：",
        "释义：...",
        "例句：...",
        "氛围：...",
        "",
        "摘要：",
        snips.map((s, i) => `${i + 1}. ${s}`).join("\n"),
      ].join("\n");
      const raw = await askFlash(prompt, cfg);
      if (process.env.SLANG_DEBUG) console.log("[raw]", JSON.stringify(raw.slice(0, 200)));
      if (/^NO\b/.test(raw) || raw.length < 6) return { ok: false, word: w, why: "flash 判定不是梗：" + raw.slice(0, 40) };
      const meaning = (raw.match(/释义[:：]\s*(.+)/) ?? [])[1]?.trim();
      const example = (raw.match(/例句[:：]\s*(.+)/) ?? [])[1]?.trim();
      const vibe = (raw.match(/氛围[:：]\s*(.+)/) ?? [])[1]?.trim();
      if (!meaning) return { ok: false, word: w, why: "提炼失败" };
      return { ok: true, word: w, meaning: meaning.slice(0, 40), example: (example ?? "").slice(0, 40), vibe: (vibe ?? "").slice(0, 10) };
    } catch (err) {
      logx.warn?.("slang search failed", String(err?.message ?? err).slice(0, 100));
      return { ok: false, word: w, why: String(err?.message ?? err).slice(0, 60) };
    }
  }

  /** 拉热榜：B站热搜 + 贴吧热议榜，交给 flash 洗榜挑 0~2 条。 */
  async function hotTopics() {
    const items = [];
    try {
      const bili = JSON.parse(await getText("https://api.bilibili.com/x/web-interface/search/square?limit=20"));
      for (const it of bili?.data?.trending?.list ?? []) {
        const k = String(it.keyword ?? it.show_name ?? "").trim();
        if (k) items.push({ from: "bili", title: k });
      }
    } catch (err) { logx.warn?.("bili hot failed", String(err?.message ?? err).slice(0, 80)); }

    // P1-3：抖音热榜（大众热梗兜底）；接口不稳就跳过，不挡另外两个榜
    try {
      const dy = await getText("https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/");
      const j = JSON.parse(dy);
      for (const it of j?.word_list ?? []) {
        const k = String(it.word ?? "").trim();
        if (k) items.push({ from: "douyin", title: k, desc: String(it.sentence_tag ?? "").slice(0, 60) });
      }
    } catch (err) { logx.warn?.("douyin hot failed", String(err?.message ?? err).slice(0, 80)); }
    try {
      const tieba = JSON.parse(await getText("https://tieba.baidu.com/hottopic/browse/topicList"));
      const list = tieba?.data?.bang_topic?.topic_list ?? [];
      for (const it of list) {
        const k = String(it.topic_name ?? "").trim();
        const d = String(it.topic_desc ?? "").trim();
        if (k) items.push({ from: "tieba", title: k, desc: d.slice(0, 200) });
      }
    } catch (err) { logx.warn?.("tieba hot failed", String(err?.message ?? err).slice(0, 80)); }
    if (!items.length) return [];

    // 本地粗筛：时政/灾害/体育/明星控评这类先踢掉，减轻 flash 负担（它 reasoning 很吃 token）
    const BAD = /会议|主席|总统|外交|政策|发布|通报|事故|遇难|死亡|地震|火灾|台风|暴雨|预警|公告|案件|警方|法院|判决|股价|涨停|财报|球队|比分|联赛|夺冠|季后赛|票房|恋情|官宣|结婚|离婚|塌房|爆料|回应|致歉|道歉|声明|辟谣|招聘|公务员|考试|高考/;
    const GOOD = /梗|表情包|整活|笑死|破防|上分|下饭|离谱|抽象|丑|可爱|游戏|动画|二次元|cos|鬼畜|二创|段子|沙雕|离谱|离谱|摸鱼|打工|老板|班味|发疯/;
    const rough = items.filter((x) => !BAD.test(x.title) && GOOD.test(x.title + " " + (x.desc ?? "")));
    const pool = (rough.length >= 3 ? rough : items.filter((x) => !BAD.test(x.title))).slice(0, 15);
    if (!pool.length) return [];

    try {
      const prompt = [
        "下面是今天的中文热榜标题。请只挑 0~2 条适合朋友群里吐槽接话的：",
        "· 优先：新造词、游戏/二次元/整活热门事件、日常共鸣的整活",
        "· 坚决剔除：时政、社会新闻、灾害事故、体育比分、明星八卦控评、严肃议题",
        "· 宁缺毋滥，一条都不合适就只输出 NONE",
        "",
        "输出格式（每条一行）：",
        "SLANG|词|一句大白话释义|一句例句",
        "TOPIC|事件名|一句话说明（20字内）",
        "",
        "热榜：",
        pool.map((x, i) => `${i + 1}. [${x.from}] ${x.title}${x.desc ? " —— " + x.desc : ""}`).join("\n"),
      ].join("\n");
      const raw = await askFlash(prompt, { ...cfg, timeoutMs: 60000, maxTokens: 2500 });
      if (process.env.SLANG_DEBUG) console.log("[hot raw]", JSON.stringify(raw.slice(0, 300)));
      if (/^NONE\b/i.test(raw.trim())) return [];
      const out = [];
      for (const line of raw.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        const m1 = t.match(/^SLANG\|([^|]{1,20})\|([^|]{1,40})\|?([^|]{0,40})?/);
        if (m1) { out.push({ kind: "slang", word: m1[1].trim(), meaning: m1[2].trim(), example: (m1[3] ?? "").trim() }); continue; }
        const m2 = t.match(/^TOPIC\|([^|]{1,30})\|([^|]{1,60})/);
        if (m2) { out.push({ kind: "topic", word: m2[1].trim(), meaning: m2[2].trim() }); continue; }
        // flash 有时不写 TOPIC，直接 "序号|名称|说明"
        const m3 = t.match(/^\d+\|([^|]{2,30})\|([^|]{2,60})/);
        if (m3) out.push({ kind: "topic", word: m3[1].trim(), meaning: m3[2].trim() });
      }
      return out.slice(0, 2);
    } catch (err) {
      logx.warn?.("hot filter failed", String(err?.message ?? err).slice(0, 100));
      return [];
    }
  }


  /** 路 2：从当天群聊片段里挑 0~N 个新梗（上下文能看懂的直接给释义，看不懂的标待查）。 */
  async function extractFromChat(transcript, limit = 3) {
    const text = String(transcript ?? "").trim();
    if (text.length < 40) return [];
    try {
      const prompt = [
        "下面是一天的群聊记录。请挑出 0~" + limit + " 个「像新梗/黑话」的词或短句（不是普通名词、不是人名、不是错别字）。",
        "能从上下文看出意思的，按格式给出；看不出意思的把释义留空。",
        "没有合适的就只输出 NONE。",
        "",
        "格式（每条一行）：",
        "SLANG|词|释义|例句",
        "SLANG|词||",
        "",
        "群聊：",
        text.slice(0, 2000),
      ].join("\n");
      const raw = await askFlash(prompt, { ...cfg, timeoutMs: 90000, maxTokens: 3000 });
      if (process.env.SLANG_DEBUG) console.log("[chat raw]", JSON.stringify(raw.slice(0, 300)));
      if (!raw || /^NONE\b/i.test(raw.trim())) return [];
      const out = [];
      for (const line of raw.split("\n")) {
        const m = line.trim().match(/^SLANG\|([^|]{1,20})\|([^|]{0,40})\|?([^|]{0,40})?/);
        if (!m) continue;
        const word = m[1].trim();
        if (!word) continue;
        const meaning = (m[2] ?? "").trim();
        if (meaning) out.push({ word, meaning, example: (m[3] ?? "").trim(), needsLookup: false });
        else out.push({ word, needsLookup: true });
      }
      return out.slice(0, limit);
    } catch (err) {
      logx.warn?.("extractFromChat failed", String(err?.message ?? err).slice(0, 100));
      return [];
    }
  }

  return { searchOne, hotTopics, extractFromChat };
}
