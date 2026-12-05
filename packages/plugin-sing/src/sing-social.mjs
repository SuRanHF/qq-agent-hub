import { singCover } from "./sing-client.mjs";

const NEG_SING_RE = /(?:别唱|不要唱|不用唱|算了|停唱|别哼|不要哼|不用哼)/;
const SING_ASK_RE = /(?:^|\s)(?:唱首歌|唱一首|唱首|来首歌|来一首|给我唱|帮我唱|替我唱|唱一下|唱个|点歌|开个嗓|哼两句|哼一首)/;
const SING_LISTEN_RE = /唱.{1,20}(?:给我听|听听|吧|呗|吗)|给我唱《/;

export function isSingAsk(text) {
  const s = String(text ?? "").replace(/(?:^|\s)@[^\s]+/g, " ").trim();
  if (!s || s.length > 60 || s.startsWith("/")) return false;
  if (NEG_SING_RE.test(s)) return false;
  return SING_ASK_RE.test(s) || SING_LISTEN_RE.test(s);
}

export function extractRequestedSong(text) {
  const s = String(text ?? "").replace(/(?:^|\s)@[^\s]+/g, " ").trim();
  const quoted = s.match(/《\s*([^》]{1,40})\s*》/);
  if (quoted) return quoted[1].trim();
  const m = s.match(/(?:唱首|唱一首|来首|来一首|点首|点一首|唱个)\s*([^，。！？~\s]{2,30})/);
  if (m) {
    const cand = m[1].replace(/(?:吧|呀|啊|呗|吗|给我听|听听|好吗)+$/g, "").trim();
    if (cand && !/^(?:歌|歌曲|歌儿|歌来听|歌听听|好听的歌|中文歌|英文歌|情歌|快歌|慢歌)$/.test(cand)) return cand;
  }
  return "";
}

export function buildSingPromptBlock({ botName = "", text = "" } = {}) {
  const req = extractRequestedSong(text);
  return [
    `【点歌】对方正在叫你（${botName || "你"}）唱歌。`,
    req
      ? `· 对方明确点了《${req}》。如果你想唱，优先调用 sing 工具 sing_request(song="${req}")（如未挂载工具可回复 [唱歌:${req}]），然后自然回对方一句。`
      : "· 对方没指定歌名。如果你想唱，挑选一首真实存在的歌调用 sing 工具 sing_request(song=歌名)（无工具时可用 [唱歌:歌名]），并自然回对方一句。",
  ].join("\n");
}

export function takeSingCoverMark(raw) {
  const src = String(raw ?? "");
  const re = /\[(?:唱歌|翻唱)\s*[:：]\s*([^\]\r\n]{1,60})\]/i;
  const m = src.match(re);
  if (!m) return { text: src, song: "" };
  return {
    text: src.replace(re, "").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim(),
    song: m[1].trim(),
  };
}

export async function deliverSingCover({ bot, target, kind, song, userText = "", singQueue = null, singDir = "", cacheDir = "", sendOpts = {} } = {}) {
  const asked = extractRequestedSong(userText);
  const finalSong = asked && !song.includes(asked) && !asked.includes(song) ? asked : song;
  if (!finalSong || !bot?.sender) return { ok: false, reason: "缺少歌名" };
  const singCfg = bot.config?.voice?.sing ?? {};
  const seconds = Math.min(90, Math.max(15, Number(singCfg.seconds) || 30));
  if (singQueue) {
    const scope = kind === "group" ? `g:${target.group_id}` : `p:${target.user_id}`;
    return singQueue.enqueue({
      botId: bot.id,
      scope,
      song: finalSong,
      seconds,
      mode: singCfg.mode ?? "ai",
      ownerly: true,
      replyToId: sendOpts?.replyToId ?? null,
      source: "tag",
    });
  }
  const res = await singCover({
    song: finalSong,
    seconds,
    mode: singCfg.mode ?? "ai",
    dshQqRoot: bot.config?.paths?.dshQqRoot,
    homeDir: bot.config?.paths?.homeDir,
    singDir,
    cacheDir,
    log: bot.log,
  });
  if (!res.ok) {
    bot.log?.warn?.("sing cover failed:", String(res.reason ?? "").slice(0, 140));
    await bot.sender.sendText(target, kind, `《${finalSong}》没唱出来：${res.reason}`, sendOpts);
    return res;
  }
  await bot.sender.sendVoice(target, kind, res.path, sendOpts);
  bot.bus?.emit?.("sing:cover_done", {
    botId: bot.id,
    botName: bot.displayName,
    song: finalSong,
    title: res.title || finalSong,
    ...(kind === "group" && target?.group_id ? { gid: String(target.group_id) } : {}),
  });
  return res;
}
